import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathAllowedByRoots, resolveAuthorizedRoots, slash, within } from './catalog.mjs';
import { t } from './public/i18n.mjs';
import {
  TICKET_IN_PROGRESS,
  TICKET_NOTE_MAX_LENGTH,
  resolveWorkState,
  ticketPathKey,
} from './ticket-overlay.mjs';

/**
 * Declarative, presentation-agnostic ticket overlay protocol.
 *
 * Keeps the workbench's overlay surface thin and predictable: built-in sources
 * (local work states and companion `assessment.json` files) and user/AI
 * declarative JSON overlays (`<feature>/overlays/*.json` and workbench-local
 * `<dataDir>/overlays/<projectId>/*.json`) project into one closed set of
 * plain-text slots and semantic tones. The protocol never emits HTML, links,
 * scripts or inline styles, and never leaks host file paths.
 */

export const OVERLAY_LAYER_IN_PROGRESS = 'in-progress';
export const OVERLAY_LAYER_ASSESSMENT = 'assessment';
export const OVERLAY_CARD_MAX_BADGES = 3;
export const OVERLAY_MAX_TOOLTIP_LINES = 6;
export const OVERLAY_TONES = Object.freeze(['neutral', 'info', 'warn', 'danger', 'accent']);
export const OVERLAY_LAYER_KINDS = Object.freeze(['local-interactive', 'companion-readonly', 'custom']);
export const OVERLAY_LAYER_SOURCES = Object.freeze(['builtin', 'project', 'local', 'both']);
export const OVERLAY_DOCK_INTERACTIVE_KINDS = Object.freeze(['in-progress']);
export const CUSTOM_OVERLAY_SCHEMA_VERSION = 1;
export const CUSTOM_OVERLAY_MAX_BYTES = 256 * 1024;
export const CUSTOM_OVERLAY_MAX_FILES = 20;

const RESERVED_CUSTOM_LAYER_IDS = new Set([OVERLAY_LAYER_IN_PROGRESS, OVERLAY_LAYER_ASSESSMENT, '__proto__', 'constructor', 'prototype']);
const ASSESSMENT_DIMENSIONS = Object.freeze(['scope', 'logic', 'uncertainty', 'compatibility', 'verification']);
const ASSESSMENT_DIAGNOSTIC_REASONS = new Set(['format', 'version', 'source', 'coverage', 'spec', 'read']);
const ASSESSMENT_RISK_TONES = Object.freeze({
  low: 'neutral',
  medium: 'warn',
  high: 'danger',
  critical: 'danger',
});

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Normalize untrusted free text into safe plain text: strip control
 * characters, collapse line breaks unless `multiline` is requested, and cap
 * length by Unicode code points without splitting surrogate pairs.
 */
export function sanitizeOverlayText(raw, { maxLength = 320, multiline = false } = {}) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n|\r|\u2028|\u2029/g, '\n');
  text = multiline
    ? text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, '').replace(/\t+/g, ' ')
    : text.replace(/[\x00-\x1F\x7F]+/g, ' ').replace(/\s+/g, ' ');
  text = text.trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > maxLength ? chars.slice(0, maxLength).join('').trimEnd() : text;
}

export function sanitizeOverlayTone(raw, fallback = 'neutral') {
  return typeof raw === 'string' && OVERLAY_TONES.includes(raw) ? raw : fallback;
}

export function sanitizeOverlayLayer(raw) {
  if (!isRecord(raw)) return null;
  const id = sanitizeOverlayText(raw.id, { maxLength: 64 });
  const label = sanitizeOverlayText(raw.label, { maxLength: 80 });
  if (!id || !label) return null;
  const kind = typeof raw.kind === 'string' && OVERLAY_LAYER_KINDS.includes(raw.kind) ? raw.kind : 'custom';
  const source = typeof raw.source === 'string' && OVERLAY_LAYER_SOURCES.includes(raw.source) ? raw.source : null;
  return {
    id,
    label,
    defaultEnabled: Boolean(raw.defaultEnabled),
    kind,
    ...(source ? { source } : {}),
  };
}

export function sanitizeOverlayDiagnostic(raw) {
  if (!isRecord(raw)) return null;
  const layerId = sanitizeOverlayText(raw.layerId, { maxLength: 64 });
  const text = sanitizeOverlayText(raw.text, { maxLength: 240 });
  if (!layerId || !text) return null;
  return {
    layerId,
    tone: sanitizeOverlayTone(raw.tone, 'warn'),
    text,
  };
}

function sanitizeDockSection(raw) {
  if (!isRecord(raw)) return null;
  const title = sanitizeOverlayText(raw.title, { maxLength: 100 });
  if (!title) return null;
  const section = { title };
  if (isRecord(raw.notice)) {
    const text = sanitizeOverlayText(raw.notice.text, { maxLength: 280 });
    if (text) section.notice = { text, tone: sanitizeOverlayTone(raw.notice.tone, 'neutral') };
  } else if (typeof raw.notice === 'string') {
    const text = sanitizeOverlayText(raw.notice, { maxLength: 280 });
    if (text) section.notice = { text, tone: 'neutral' };
  }
  if (Array.isArray(raw.kv)) {
    const kv = [];
    for (const item of raw.kv) {
      if (!isRecord(item)) continue;
      const label = sanitizeOverlayText(item.label, { maxLength: 80 });
      const rawVal = typeof item.value === 'number' || typeof item.value === 'boolean'
        ? String(item.value)
        : item.value;
      const value = sanitizeOverlayText(rawVal, { maxLength: 400 });
      if (!label || !value) continue;
      const row = { label, value };
      if (typeof item.tone === 'string' && OVERLAY_TONES.includes(item.tone)) row.tone = item.tone;
      kv.push(row);
    }
    if (kv.length) section.kv = kv;
  }
  if (Array.isArray(raw.list)) {
    const list = [];
    for (const item of raw.list) {
      const text = sanitizeOverlayText(typeof item === 'number' ? String(item) : item, { maxLength: 320 });
      if (text) list.push(text);
    }
    if (list.length) {
      section.list = list;
      if (raw.ordered === true) section.ordered = true;
    }
  }
  const footnote = sanitizeOverlayText(raw.footnote, { maxLength: 240 });
  if (footnote) section.footnote = footnote;
  if (!section.notice && !section.kv && !section.list && !section.footnote) return null;
  return section;
}

function sanitizeDockInteractive(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.kind !== 'string' || !OVERLAY_DOCK_INTERACTIVE_KINDS.includes(raw.kind)) return null;
  const label = sanitizeOverlayText(raw.label, { maxLength: 80 });
  if (!label) return null;
  const maxLength = Number.isInteger(raw.maxLength) && raw.maxLength > 0
    ? Math.min(raw.maxLength, TICKET_NOTE_MAX_LENGTH)
    : TICKET_NOTE_MAX_LENGTH;
  const stateId = sanitizeOverlayText(raw.stateId ?? '', { maxLength: 64 });
  return {
    kind: raw.kind,
    active: Boolean(raw.active),
    ...(stateId ? { stateId } : {}),
    ...(raw.deleted === true ? { deleted: true } : {}),
    label,
    tone: sanitizeOverlayTone(raw.tone, 'accent'),
    note: sanitizeOverlayText(raw.note ?? '', { maxLength }),
    updatedAt: sanitizeOverlayText(raw.updatedAt ?? '', { maxLength: 64 }),
    maxLength,
  };
}

/**
 * Sanitize one ticket's overlay slot record for a single layer. Returns null
 * when none of the declarative slots carry usable content.
 */
export function sanitizeOverlayEntry(raw) {
  if (!isRecord(raw)) return null;
  const entry = {};
  if (typeof raw.active === 'string') {
    const label = sanitizeOverlayText(raw.active, { maxLength: 60 });
    if (label) entry.active = { label, tone: 'info' };
  } else if (isRecord(raw.active)) {
    const label = sanitizeOverlayText(raw.active.label, { maxLength: 60 });
    if (label) {
      const tooltip = sanitizeOverlayText(raw.active.tooltip ?? '', { maxLength: 240 });
      entry.active = {
        label,
        tone: sanitizeOverlayTone(raw.active.tone, 'accent'),
        ...(tooltip ? { tooltip } : {}),
      };
    }
  }
  if (Array.isArray(raw.badges)) {
    const badges = [];
    for (const item of raw.badges) {
      if (badges.length >= OVERLAY_CARD_MAX_BADGES) break;
      if (typeof item === 'string') {
        const label = sanitizeOverlayText(item, { maxLength: 60 });
        if (label) badges.push({ label, tone: 'neutral' });
        continue;
      }
      if (!isRecord(item)) continue;
      const label = sanitizeOverlayText(item.label, { maxLength: 60 });
      if (!label) continue;
      badges.push({ label, tone: sanitizeOverlayTone(item.tone, 'neutral') });
    }
    if (badges.length) entry.badges = badges;
  }
  const rawTooltips = typeof raw.tooltipLines === 'string'
    ? [raw.tooltipLines]
    : Array.isArray(raw.tooltipLines) ? raw.tooltipLines : [];
  if (rawTooltips.length) {
    const tooltipLines = [];
    for (const line of rawTooltips) {
      if (tooltipLines.length >= OVERLAY_MAX_TOOLTIP_LINES) break;
      const text = sanitizeOverlayText(line, { maxLength: 240 });
      if (text) tooltipLines.push(text);
    }
    if (tooltipLines.length) entry.tooltipLines = tooltipLines;
  }
  const dockInteractive = sanitizeDockInteractive(raw.dockInteractive);
  if (dockInteractive) entry.dockInteractive = dockInteractive;
  if (Array.isArray(raw.dockSections)) {
    const dockSections = [];
    for (const item of raw.dockSections) {
      const section = sanitizeDockSection(item);
      if (section) dockSections.push(section);
    }
    if (dockSections.length) entry.dockSections = dockSections;
  }
  return Object.keys(entry).length ? entry : null;
}

function sanitizeCustomLayerId(raw, fallbackStem) {
  const fromRaw = sanitizeOverlayText(raw ?? '', { maxLength: 48 })
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const fromStem = sanitizeOverlayText(fallbackStem ?? '', { maxLength: 48 })
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  let id = fromRaw || fromStem || 'custom';
  if (RESERVED_CUSTOM_LAYER_IDS.has(id)) id = 'custom-' + id;
  return id.slice(0, 64);
}

/**
 * Lenient parser for user/AI-authored declarative overlay JSON files.
 * Unknown fields are ignored, missing `id`/`label` default from the filename,
 * bad tones downgrade to `neutral`, and invalid individual ticket rows are
 * skipped with friendly diagnostics rather than rejecting the whole file.
 */
export function parseCustomOverlayDocument(rawText, { fileName = 'overlay.json' } = {}) {
  const stem = path.basename(String(fileName || 'overlay.json')).replace(/\.json$/i, '') || 'custom';
  const safeFile = sanitizeOverlayText(path.basename(String(fileName || 'overlay.json')), { maxLength: 80 }) || 'overlay.json';
  const fallbackId = sanitizeCustomLayerId('', stem);

  let parsed;
  try {
    parsed = JSON.parse(String(rawText ?? '').replace(/^\uFEFF/, ''));
  } catch {
    return {
      ok: false,
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, code: 'json', tone: 'danger' },
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, code: 'object', tone: 'danger' },
    };
  }
  if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== CUSTOM_OVERLAY_SCHEMA_VERSION) {
    const id = sanitizeCustomLayerId(parsed.id, stem);
    return {
      ok: false,
      layerId: id,
      diagnostic: { layerId: id, file: safeFile, code: 'version', tone: 'warn' },
    };
  }
  const id = sanitizeCustomLayerId(parsed.id, stem);
  const label = sanitizeOverlayText(parsed.label, { maxLength: 80 })
    || sanitizeOverlayText(stem, { maxLength: 80 })
    || id;
  if (!isRecord(parsed.tickets)) {
    return {
      ok: false,
      layerId: id,
      diagnostic: { layerId: id, file: safeFile, code: 'tickets', tone: 'warn' },
    };
  }

  const entries = [];
  let skippedInvalid = 0;
  for (const [ticketKey, rawEntry] of Object.entries(parsed.tickets)) {
    const cleanKey = sanitizeOverlayText(ticketKey, { maxLength: 260 });
    if (!cleanKey) {
      skippedInvalid += 1;
      continue;
    }
    const sanitized = sanitizeOverlayEntry(rawEntry);
    if (!sanitized) {
      skippedInvalid += 1;
      continue;
    }
    // Custom read-only overlays never supply interactive dock controls.
    if (sanitized.dockInteractive) delete sanitized.dockInteractive;
    if (!Object.keys(sanitized).length) {
      skippedInvalid += 1;
      continue;
    }
    entries.push({ key: cleanKey, entry: sanitized });
  }

  const layer = sanitizeOverlayLayer({
    id,
    label,
    defaultEnabled: parsed.defaultEnabled !== false,
    kind: 'custom',
  });

  return {
    ok: true,
    file: safeFile,
    layer,
    entries,
    skippedInvalid,
  };
}

function normalizeLookupKey(raw) {
  const value = slash(String(raw ?? '').trim()).replace(/^\.\//, '');
  if (!value || value.includes('\0') || value.startsWith('/') || value.startsWith('../') || value.includes('/../')) return '';
  return value;
}

function buildFeatureTicketMatcher(relDir, issues) {
  const base = relDir === '.' ? '' : relDir + '/';
  const byRel = new Map();
  const byProject = new Map();
  const byBasename = new Map();
  for (const issue of issues ?? []) {
    if (!issue?.path) continue;
    const projectPath = slash(issue.path);
    byProject.set(ticketPathKey(projectPath), issue.path);
    const featureRel = base && projectPath.startsWith(base) ? projectPath.slice(base.length) : projectPath;
    byRel.set(ticketPathKey(featureRel), issue.path);
    const baseKey = ticketPathKey(path.posix.basename(projectPath));
    const list = byBasename.get(baseKey) ?? [];
    list.push(issue.path);
    byBasename.set(baseKey, list);
  }
  return rawKey => {
    const clean = normalizeLookupKey(rawKey);
    if (!clean) return { status: 'missing' };
    const key = ticketPathKey(clean);
    if (byRel.has(key)) return { status: 'matched', path: byRel.get(key) };
    if (byProject.has(key)) return { status: 'matched', path: byProject.get(key) };
    if (!clean.includes('/')) {
      const hits = byBasename.get(key);
      if (hits?.length === 1) return { status: 'matched', path: hits[0] };
      if (hits?.length > 1) return { status: 'ambiguous' };
    }
    return { status: 'missing' };
  };
}

function buildProjectTicketMatcher(features) {
  const byProject = new Map();
  const byFeatureTail = new Map();
  const byBasename = new Map();
  for (const feature of features ?? []) {
    const base = feature?.id && feature.id !== '.' ? feature.id + '/' : '';
    for (const issue of feature?.issues ?? []) {
      if (!issue?.path) continue;
      const projectPath = slash(issue.path);
      byProject.set(ticketPathKey(projectPath), issue.path);
      const tail = base && projectPath.startsWith(base) ? projectPath.slice(base.length) : projectPath;
      const tailKey = ticketPathKey(tail);
      const tailList = byFeatureTail.get(tailKey) ?? [];
      tailList.push(issue.path);
      byFeatureTail.set(tailKey, tailList);
      const baseKey = ticketPathKey(path.posix.basename(projectPath));
      const baseList = byBasename.get(baseKey) ?? [];
      baseList.push(issue.path);
      byBasename.set(baseKey, baseList);
    }
  }
  return rawKey => {
    const clean = normalizeLookupKey(rawKey);
    if (!clean) return { status: 'missing' };
    const key = ticketPathKey(clean);
    if (byProject.has(key)) return { status: 'matched', path: byProject.get(key) };
    const tailHits = byFeatureTail.get(key);
    if (tailHits?.length === 1) return { status: 'matched', path: tailHits[0] };
    if (tailHits?.length > 1) return { status: 'ambiguous' };
    if (!clean.includes('/')) {
      const baseHits = byBasename.get(key);
      if (baseHits?.length === 1) return { status: 'matched', path: baseHits[0] };
      if (baseHits?.length > 1) return { status: 'ambiguous' };
    }
    return { status: 'missing' };
  };
}

async function readTrustedOverlayFile(filePath, logicalPath, boundary, maxBytes) {
  const lstat = await fs.lstat(filePath);
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw Object.assign(new Error('untrusted'), { overlayCode: 'source' });
  }
  if (lstat.size > maxBytes) {
    throw Object.assign(new Error('oversize'), { overlayCode: 'size' });
  }
  const real = await fs.realpath(filePath);
  if (!isPathAllowedByRoots(logicalPath, real, boundary)) {
    throw Object.assign(new Error('outside'), { overlayCode: 'source' });
  }
  const handle = await fs.open(real, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw Object.assign(new Error('untrusted'), { overlayCode: 'source' });
    if (stat.size > maxBytes) throw Object.assign(new Error('oversize'), { overlayCode: 'size' });
    return await handle.readFile({ encoding: 'utf8' });
  } finally {
    await handle.close();
  }
}

/**
 * Scan `<feature>/overlays/*.json` inside the project's authorized path
 * boundary. Missing `overlays/` directories quietly return `undefined`.
 */
export async function readFeatureCustomOverlays(root, relDir, issues, maxBytes = CUSTOM_OVERLAY_MAX_BYTES, boundary = null) {
  const limit = Math.min(Number(maxBytes) || CUSTOM_OVERLAY_MAX_BYTES, CUSTOM_OVERLAY_MAX_BYTES);
  const context = boundary ?? await resolveAuthorizedRoots(root, []);
  let canonicalRoot;
  try {
    canonicalRoot = await fs.realpath(root);
  } catch {
    return undefined;
  }
  const base = relDir === '.' ? '' : relDir + '/';
  const logicalDir = base + 'overlays';
  const overlaysDir = path.join(path.resolve(canonicalRoot, relDir), 'overlays');

  let dirLstat;
  try {
    dirLstat = await fs.lstat(overlaysDir);
  } catch {
    return undefined;
  }
  if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) return undefined;
  let dirReal;
  try {
    dirReal = await fs.realpath(overlaysDir);
  } catch {
    return undefined;
  }
  if (!isPathAllowedByRoots(logicalDir, dirReal, context, { allowMountItself: true })) return undefined;

  let dirents;
  try {
    dirents = await fs.readdir(dirReal, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const jsonNames = dirents
    .filter(entry => /\.json$/i.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));
  if (!jsonNames.length) return undefined;

  const matcher = buildFeatureTicketMatcher(relDir, issues);
  const layers = [];
  const diagnostics = [];
  const byTicket = {};
  const scanned = jsonNames.slice(0, CUSTOM_OVERLAY_MAX_FILES);
  if (jsonNames.length > CUSTOM_OVERLAY_MAX_FILES) {
    diagnostics.push({
      layerId: 'custom',
      file: 'overlays',
      code: 'fileLimit',
      count: jsonNames.length - CUSTOM_OVERLAY_MAX_FILES,
      tone: 'warn',
    });
  }

  for (const name of scanned) {
    const filePath = path.join(dirReal, name);
    const logicalFile = logicalDir + '/' + name;
    let rawText;
    try {
      rawText = await readTrustedOverlayFile(filePath, logicalFile, context, limit);
    } catch (error) {
      const fallbackId = sanitizeCustomLayerId('', name.replace(/\.json$/i, ''));
      diagnostics.push({
        layerId: fallbackId,
        file: name,
        code: error.overlayCode ?? 'read',
        tone: 'warn',
      });
      continue;
    }

    const parsed = parseCustomOverlayDocument(rawText, { fileName: name });
    if (!parsed.ok) {
      diagnostics.push(parsed.diagnostic);
      continue;
    }

    const layer = { ...parsed.layer, source: 'project' };
    layers.push(layer);
    let unmatched = 0;
    let ambiguous = 0;
    for (const { key, entry } of parsed.entries) {
      const resolved = matcher(key);
      if (resolved.status === 'matched') {
        (byTicket[resolved.path] ??= {})[layer.id] = entry;
      } else if (resolved.status === 'ambiguous') {
        ambiguous += 1;
      } else {
        unmatched += 1;
      }
    }
    if (parsed.skippedInvalid > 0) {
      diagnostics.push({ layerId: layer.id, file: parsed.file, code: 'skippedInvalid', count: parsed.skippedInvalid, tone: 'warn' });
    }
    if (ambiguous > 0) {
      diagnostics.push({ layerId: layer.id, file: parsed.file, code: 'ambiguous', count: ambiguous, tone: 'warn' });
    }
    if (unmatched > 0) {
      diagnostics.push({ layerId: layer.id, file: parsed.file, code: 'unmatched', count: unmatched, tone: 'warn' });
    }
  }

  if (!layers.length && !diagnostics.length) return undefined;
  return { layers, byTicket, diagnostics };
}

export function isSafeProjectOverlayId(projectId) {
  const id = String(projectId ?? '').trim();
  if (!id || id === '.' || id === '..' || id.length > 120) return false;
  return !/[\\/\0:*?"<>|]/.test(id) && !id.includes('..');
}

/**
 * Scan workbench-local custom overlays stored under `<localOverlaysDir>/<projectId>/*.json`.
 * Never follows symlinks and never escapes `localOverlaysDir`.
 */
export async function readLocalCustomOverlays(localOverlaysDir, projectId, features, { maxBytes = CUSTOM_OVERLAY_MAX_BYTES } = {}) {
  if (!localOverlaysDir || !isSafeProjectOverlayId(projectId)) return null;
  const limit = Math.min(Number(maxBytes) || CUSTOM_OVERLAY_MAX_BYTES, CUSTOM_OVERLAY_MAX_BYTES);
  let baseReal;
  try {
    const baseLstat = await fs.lstat(localOverlaysDir);
    if (baseLstat.isSymbolicLink() || !baseLstat.isDirectory()) return null;
    baseReal = await fs.realpath(localOverlaysDir);
  } catch {
    return null;
  }

  const projectDir = path.join(baseReal, projectId);
  let dirLstat;
  try {
    dirLstat = await fs.lstat(projectDir);
  } catch {
    return null;
  }
  if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) return null;
  const dirReal = await fs.realpath(projectDir);
  if (!within(baseReal, dirReal)) return null;

  let dirents;
  try {
    dirents = await fs.readdir(dirReal, { withFileTypes: true });
  } catch {
    return null;
  }
  const jsonNames = dirents
    .filter(entry => /\.json$/i.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));
  if (!jsonNames.length) return null;

  const matcher = buildProjectTicketMatcher(features);
  const layers = [];
  const diagnostics = [];
  const byTicket = {};
  const scanned = jsonNames.slice(0, CUSTOM_OVERLAY_MAX_FILES);
  if (jsonNames.length > CUSTOM_OVERLAY_MAX_FILES) {
    diagnostics.push({
      layerId: 'custom',
      file: 'overlays',
      code: 'fileLimit',
      count: jsonNames.length - CUSTOM_OVERLAY_MAX_FILES,
      tone: 'warn',
    });
  }

  for (const name of scanned) {
    const filePath = path.join(dirReal, name);
    let rawText;
    try {
      const lstat = await fs.lstat(filePath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        throw Object.assign(new Error('untrusted'), { overlayCode: 'source' });
      }
      if (lstat.size > limit) {
        throw Object.assign(new Error('oversize'), { overlayCode: 'size' });
      }
      const real = await fs.realpath(filePath);
      if (!within(dirReal, real)) {
        throw Object.assign(new Error('outside'), { overlayCode: 'source' });
      }
      rawText = await fs.readFile(real, 'utf8');
    } catch (error) {
      const fallbackId = sanitizeCustomLayerId('', name.replace(/\.json$/i, ''));
      diagnostics.push({
        layerId: fallbackId,
        file: name,
        code: error.overlayCode ?? 'read',
        tone: 'warn',
      });
      continue;
    }

    const parsed = parseCustomOverlayDocument(rawText, { fileName: name });
    if (!parsed.ok) {
      diagnostics.push(parsed.diagnostic);
      continue;
    }

    const layer = { ...parsed.layer, source: 'local' };
    layers.push(layer);
    let unmatched = 0;
    let ambiguous = 0;
    for (const { key, entry } of parsed.entries) {
      const resolved = matcher(key);
      if (resolved.status === 'matched') {
        (byTicket[resolved.path] ??= {})[layer.id] = entry;
      } else if (resolved.status === 'ambiguous') {
        ambiguous += 1;
      } else {
        unmatched += 1;
      }
    }
    if (parsed.skippedInvalid > 0) {
      diagnostics.push({ layerId: layer.id, file: parsed.file, code: 'skippedInvalid', count: parsed.skippedInvalid, tone: 'warn' });
    }
    if (ambiguous > 0) {
      diagnostics.push({ layerId: layer.id, file: parsed.file, code: 'ambiguous', count: ambiguous, tone: 'warn' });
    }
    if (unmatched > 0) {
      diagnostics.push({ layerId: layer.id, file: parsed.file, code: 'unmatched', count: unmatched, tone: 'warn' });
    }
  }

  if (!layers.length && !diagnostics.length) return null;
  return { layers, byTicket, diagnostics };
}

function formatCustomOverlayDiagnostic(item, locale = 'zh-CN') {
  if (!isRecord(item) || !item.code) return null;
  const file = sanitizeOverlayText(item.file ?? 'overlay.json', { maxLength: 80 }) || 'overlay.json';
  const count = Number(item.count ?? 0);
  const keyMap = {
    json: 'overlays.customDiagnostics.json',
    object: 'overlays.customDiagnostics.object',
    version: 'overlays.customDiagnostics.version',
    tickets: 'overlays.customDiagnostics.tickets',
    size: 'overlays.customDiagnostics.size',
    source: 'overlays.customDiagnostics.source',
    read: 'overlays.customDiagnostics.read',
    fileLimit: 'overlays.customDiagnostics.fileLimit',
    skippedInvalid: 'overlays.customDiagnostics.skippedInvalid',
    unmatched: 'overlays.customDiagnostics.unmatched',
    ambiguous: 'overlays.customDiagnostics.ambiguous',
  };
  const key = keyMap[item.code] ?? 'overlays.customDiagnostics.read';
  return sanitizeOverlayDiagnostic({
    layerId: item.layerId || 'custom',
    tone: item.tone || 'warn',
    text: t(key, { file, count }, locale),
  });
}

function compactIsoTimestamp(raw) {
  const clean = sanitizeOverlayText(raw ?? '', { maxLength: 64 });
  if (!clean) return '';
  const match = clean.match(/^(\d{4}-\d{2}-\d{2})[Tt](\d{2}:\d{2})/);
  return match ? `${match[1]} ${match[2]}` : clean;
}

/**
 * Project a ticket's local work state record into the declarative overlay slot
 * structure. Covers all open ticket kinds (implementation and exploration) and
 * omits settled tickets.
 */
export function buildInProgressOverlay(issue, locale = 'zh-CN', workStates = null) {
  if (!issue?.inProgress || issue.complete || issue.cancelled) return null;
  const resolved = resolveWorkState(issue.inProgress.state, workStates, issue.inProgress, locale);
  const label = resolved.label;
  const tone = resolved.tone;
  const note = sanitizeOverlayText(issue.inProgress.note ?? '', { maxLength: TICKET_NOTE_MAX_LENGTH });
  const updatedAt = sanitizeOverlayText(issue.inProgress.updatedAt ?? '', { maxLength: 64 });
  const tooltipLines = [];
  if (note) tooltipLines.push(note);
  const compactTime = compactIsoTimestamp(updatedAt);
  if (compactTime) tooltipLines.push(t('ticketInProgress.updatedAt', { time: compactTime }, locale));
  return sanitizeOverlayEntry({
    active: { label, tone, ...(note ? { tooltip: note } : {}) },
    tooltipLines,
    dockInteractive: {
      kind: 'in-progress',
      active: true,
      stateId: resolved.id,
      ...(resolved.deleted ? { deleted: true } : {}),
      label,
      tone,
      note,
      updatedAt,
      maxLength: TICKET_NOTE_MAX_LENGTH,
    },
  });
}

/**
 * Project a feature's stale or invalid assessment status into a concise
 * diagnostic message without exposing host file paths.
 */
export function buildAssessmentDiagnostic(featureAssessment, locale = 'zh-CN') {
  if (!isRecord(featureAssessment)) return null;
  if (featureAssessment.status !== 'stale' && featureAssessment.status !== 'invalid') return null;
  const reason = ASSESSMENT_DIAGNOSTIC_REASONS.has(featureAssessment.reason) ? featureAssessment.reason : 'read';
  return sanitizeOverlayDiagnostic({
    layerId: OVERLAY_LAYER_ASSESSMENT,
    tone: featureAssessment.status === 'stale' ? 'warn' : 'danger',
    text: t('assessment.diagnostics.' + reason, undefined, locale),
  });
}

/**
 * Project a validated ticket assessment (or per-ticket stale marker) into the
 * declarative overlay slot structure.
 */
export function buildAssessmentOverlay(issue, featureAssessment, locale = 'zh-CN') {
  if (!isRecord(featureAssessment) || !isRecord(issue)) return null;
  const title = t('assessment.detail.title', undefined, locale);
  if (issue.assessmentStale) {
    const staleText = t('assessment.staleTicket', undefined, locale);
    return sanitizeOverlayEntry({
      badges: [{ label: staleText, tone: 'warn' }],
      tooltipLines: [staleText],
      dockSections: [{ title, notice: { text: staleText, tone: 'warn' } }],
    });
  }
  const assessment = issue.assessment;
  if (!isRecord(assessment) || !featureAssessment.assessedAt) return null;
  const { difficulty, risk, riskReason, visibility, independentDelivery, checkpoint, capabilities, outcome, manualChecks } = assessment;
  const stars = Number(difficulty?.stars ?? 0);
  const starsText = t(stars === 1 ? 'assessment.stars' : 'assessment.starsPlural', { count: stars }, locale);
  const starsLabel = `${'★'.repeat(Math.max(0, Math.min(5, stars)))} ${starsText}`.trim();
  const riskLabel = t('assessment.risk.' + risk, undefined, locale);
  const riskTone = ASSESSMENT_RISK_TONES[risk] ?? 'neutral';
  const visibilityLabel = t('assessment.visibility.' + visibility, undefined, locale);
  const scoreText = t('assessment.detail.score', { score: difficulty?.score ?? 0 }, locale);
  const dimensionSummary = ASSESSMENT_DIMENSIONS
    .map(key => `${t('assessment.detail.dimensions.' + key, undefined, locale)} ${difficulty?.dimensions?.[key] ?? 0}`)
    .join(' · ');

  const kv = [
    { label: t('assessment.detail.assessedAt', undefined, locale), value: compactIsoTimestamp(featureAssessment.assessedAt) },
    { label: t('assessment.detail.starsLabel', undefined, locale), value: `${starsLabel} · ${scoreText}` },
    { label: t('assessment.detail.dimensionsLabel', undefined, locale), value: dimensionSummary },
    { label: t('assessment.detail.difficultyReason', undefined, locale), value: difficulty?.rationale ?? '' },
    { label: t('assessment.detail.riskLabel', undefined, locale), value: riskLabel, tone: riskTone },
    { label: t('assessment.detail.riskReason', undefined, locale), value: riskReason ?? '' },
    { label: t('assessment.detail.visibilityLabel', undefined, locale), value: visibilityLabel, tone: 'info' },
    {
      label: t('assessment.detail.delivery', undefined, locale),
      value: t(independentDelivery ? 'assessment.detail.independent' : 'assessment.detail.dependent', undefined, locale),
    },
    { label: t('assessment.detail.outcome', undefined, locale), value: outcome ?? '' },
  ];

  const mainSection = { title, kv };
  if (featureAssessment.status === 'valid') {
    kv.push({
      label: t('assessment.detail.checkpointTitle', undefined, locale),
      value: t('assessment.detail.checkpoint.' + checkpoint, undefined, locale),
      ...(checkpoint === 'recommended' ? { tone: 'warn' } : {}),
    });
    mainSection.footnote = t('assessment.detail.advisoryNote', undefined, locale);
  }

  const dockSections = [mainSection];
  if (Array.isArray(capabilities) && capabilities.length) {
    dockSections.push({
      title: t('assessment.detail.capabilities', undefined, locale),
      list: capabilities,
    });
  }
  if (Array.isArray(manualChecks) && manualChecks.length) {
    dockSections.push({
      title: t('assessment.detail.manualChecks', undefined, locale),
      list: manualChecks,
      ordered: true,
    });
  }

  return sanitizeOverlayEntry({
    badges: [
      { label: starsLabel, tone: 'neutral' },
      { label: riskLabel, tone: riskTone },
      { label: visibilityLabel, tone: 'info' },
    ],
    tooltipLines: [`${starsLabel} · ${riskLabel} · ${visibilityLabel}`],
    dockSections,
  });
}

function isDefaultSingleWorkState(workStates) {
  return !Array.isArray(workStates)
    || (workStates.length === 1 && workStates[0]?.id === TICKET_IN_PROGRESS);
}

/**
 * Attach the unified declarative overlay catalog (`project.overlayLayers`),
 * feature/project diagnostics (`feature.overlayDiagnostics`,
 * `project.overlayDiagnostics`) and per-ticket overlay slot records
 * (`issue.overlays`) onto scanned project snapshots in place.
 */
export function attachUnifiedTicketOverlays(projects, { locale = 'zh-CN', workStates = null, localOverlaysByProject = null } = {}) {
  const workLayerLabel = isDefaultSingleWorkState(workStates)
    ? t('overlays.layers.inProgress', undefined, locale)
    : t('overlays.layers.workStates', undefined, locale);

  for (const project of projects ?? []) {
    if (!project || project.error) continue;
    const features = Array.isArray(project.features) ? project.features : [];
    const hasAssessment = features.some(feature => Boolean(feature?.assessment));
    const localCustom = localOverlaysByProject instanceof Map
      ? localOverlaysByProject.get(project.id)
      : (isRecord(localOverlaysByProject) ? localOverlaysByProject[project.id] : null);

    const layers = [
      sanitizeOverlayLayer({
        id: OVERLAY_LAYER_IN_PROGRESS,
        label: workLayerLabel,
        defaultEnabled: true,
        kind: 'local-interactive',
      }),
    ];
    if (hasAssessment) {
      layers.push(sanitizeOverlayLayer({
        id: OVERLAY_LAYER_ASSESSMENT,
        label: t('overlays.layers.assessment', undefined, locale),
        defaultEnabled: true,
        kind: 'companion-readonly',
      }));
    }

    // Collect custom layers from both feature-level `overlays/*.json` and
    // workbench-local `<dataDir>/overlays/<projectId>/*.json`.
    const customLayerMap = new Map();
    const registerCustomLayer = layer => {
      const clean = sanitizeOverlayLayer(layer);
      if (!clean || clean.id === OVERLAY_LAYER_IN_PROGRESS || clean.id === OVERLAY_LAYER_ASSESSMENT) return;
      const existing = customLayerMap.get(clean.id);
      if (!existing) {
        customLayerMap.set(clean.id, clean);
        return;
      }
      if (existing.source && clean.source && existing.source !== clean.source) {
        existing.source = 'both';
      }
    };

    for (const feature of features) {
      for (const layer of feature?.customOverlays?.layers ?? []) registerCustomLayer(layer);
    }
    for (const layer of localCustom?.layers ?? []) registerCustomLayer(layer);
    for (const layer of customLayerMap.values()) layers.push(layer);
    project.overlayLayers = layers.filter(Boolean);

    const projectDiagnostics = [];
    for (const rawDiag of localCustom?.diagnostics ?? []) {
      const formatted = formatCustomOverlayDiagnostic(rawDiag, locale);
      if (formatted) projectDiagnostics.push(formatted);
    }
    if (projectDiagnostics.length) project.overlayDiagnostics = projectDiagnostics;
    else delete project.overlayDiagnostics;

    for (const feature of features) {
      const diagnostics = [];
      const assessmentDiagnostic = buildAssessmentDiagnostic(feature.assessment, locale);
      if (assessmentDiagnostic) diagnostics.push(assessmentDiagnostic);
      for (const rawDiag of feature?.customOverlays?.diagnostics ?? []) {
        const formatted = formatCustomOverlayDiagnostic(rawDiag, locale);
        if (formatted) diagnostics.push(formatted);
      }
      if (diagnostics.length) feature.overlayDiagnostics = diagnostics;
      else delete feature.overlayDiagnostics;

      const featureTicketCustom = feature?.customOverlays?.byTicket ?? {};
      const localTicketCustom = localCustom?.byTicket ?? {};

      for (const issue of feature.issues ?? []) {
        const overlays = {};
        const inProgress = buildInProgressOverlay(issue, locale, workStates);
        if (inProgress) overlays[OVERLAY_LAYER_IN_PROGRESS] = inProgress;
        const assessment = buildAssessmentOverlay(issue, feature.assessment, locale);
        if (assessment) overlays[OVERLAY_LAYER_ASSESSMENT] = assessment;

        // Apply workbench-local custom overlays first, then let project-level
        // feature overlays override the same layerId on the same ticket.
        const localEntries = localTicketCustom[issue.path];
        if (isRecord(localEntries)) {
          for (const [layerId, entry] of Object.entries(localEntries)) {
            if (layerId === OVERLAY_LAYER_IN_PROGRESS || layerId === OVERLAY_LAYER_ASSESSMENT) continue;
            overlays[layerId] = entry;
          }
        }
        const featureEntries = featureTicketCustom[issue.path];
        if (isRecord(featureEntries)) {
          for (const [layerId, entry] of Object.entries(featureEntries)) {
            if (layerId === OVERLAY_LAYER_IN_PROGRESS || layerId === OVERLAY_LAYER_ASSESSMENT) continue;
            overlays[layerId] = entry;
          }
        }

        if (Object.keys(overlays).length) issue.overlays = overlays;
        else delete issue.overlays;
      }

      // Remove raw scan payload so `/api/deck` stays clean and only exposes the
      // unified declarative overlay contract.
      delete feature.customOverlays;
    }
  }
  return projects;
}
