import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { slash, within } from './catalog.mjs';
import { t } from './public/i18n.mjs';
import { normalizeTicketPath, ticketPathKey } from './ticket-overlay.mjs';

/**
 * Declarative, presentation-agnostic ticket overlay protocol.
 *
 * Discovers read-only declarative JSON definitions from exactly two tiers:
 *   1. User-level:    `~/.matt-deck/overlays/*.json`
 *   2. Project-level: `<projectRoot>/.matt-deck/overlays/*.json`
 *
 * A project-level definition with the same layer `id` replaces the entire
 * user-level definition before matching ticket entries strictly by
 * project-relative path (no per-ticket merging and no basename guessing).
 * Runtime state files (`*.deck-state.json`) are never parsed as definitions.
 * Built-in companion `assessment.json` files continue to project into the
 * read-only `assessment` layer. Static ticket entries never inject
 * interactive controls, HTML, scripts, links, or inline styles.
 */

export const OVERLAY_LAYER_ASSESSMENT = 'assessment';
export const OVERLAY_DIR_NAME = '.matt-deck';
export const OVERLAY_SUBDIR = 'overlays';
export const OVERLAY_RUNTIME_STATE_SUFFIX = '.deck-state.json';
export const OVERLAY_CARD_MAX_BADGES = 3;
export const OVERLAY_MAX_TOOLTIP_LINES = 6;
export const OVERLAY_TONES = Object.freeze(['neutral', 'info', 'warn', 'danger', 'accent']);
export const OVERLAY_LAYER_KINDS = Object.freeze(['companion-readonly', 'custom']);
export const OVERLAY_LAYER_SOURCES = Object.freeze(['builtin', 'user', 'project']);
export const CUSTOM_OVERLAY_SCHEMA_VERSION = 1;
export const OVERLAY_STATE_SCHEMA_VERSION = 1;
export const CUSTOM_OVERLAY_MAX_BYTES = 256 * 1024;
export const CUSTOM_OVERLAY_MAX_FILES = 20;
export const OVERLAY_INTERACTIVE_SELECTIONS = Object.freeze(['single', 'multiple']);
export const OVERLAY_INTERACTIVE_MAX_OPTIONS = 6;
export const OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH = 32;
export const OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH = 200;
export const OVERLAY_AUTO_CLEAR_CONDITIONS = Object.freeze(['complete', 'cancelled', 'awaiting-human-acceptance']);

const SAFE_LAYER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_OPTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const RESERVED_CUSTOM_LAYER_IDS = new Set([OVERLAY_LAYER_ASSESSMENT, '__proto__', 'constructor', 'prototype']);
const RESERVED_OPTION_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const ASSESSMENT_DIMENSIONS = Object.freeze(['scope', 'logic', 'uncertainty', 'compatibility', 'verification']);
const ASSESSMENT_DIAGNOSTIC_REASONS = new Set(['format', 'version', 'source', 'coverage', 'spec', 'map', 'read']);
const ASSESSMENT_RISK_TONES = Object.freeze({
  low: 'neutral',
  medium: 'warn',
  high: 'danger',
  critical: 'danger',
});

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Return true when a filename belongs to a per-project runtime state snapshot. */
export function isRuntimeOverlayStateFile(fileName) {
  return String(fileName ?? '').toLowerCase().endsWith(OVERLAY_RUNTIME_STATE_SUFFIX);
}

/** Return true when a normalized layer id is safe and not reserved. */
export function isSafeOverlayLayerId(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim().toLowerCase();
  return SAFE_LAYER_ID_RE.test(trimmed) && !RESERVED_CUSTOM_LAYER_IDS.has(trimmed);
}

/** Normalize and validate an interactive option id. Returns '' when invalid. */
export function sanitizeOverlayOptionId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  return SAFE_OPTION_ID_RE.test(trimmed) && !RESERVED_OPTION_IDS.has(trimmed) ? trimmed : '';
}

/** Return true when a ticket's native observable state matches any declared auto-clear condition. */
export function matchesAutoClearCondition(issue, autoClearWhen) {
  if (!issue || !Array.isArray(autoClearWhen) || !autoClearWhen.length) return false;
  if (autoClearWhen.includes('complete') && Boolean(issue.complete)) return true;
  if (autoClearWhen.includes('cancelled') && Boolean(issue.cancelled)) return true;
  if (autoClearWhen.includes('awaiting-human-acceptance') && Boolean(issue.acceptance)) return true;
  return false;
}

/**
 * Validate and normalize an interactive layer declaration.
 * Returns null when any constraint fails:
 *   - selection must be 'single' or 'multiple'
 *   - options must be 1..6 objects with unique safe id, 1..32 char label, and allowed tone
 *   - allowNote (optional) must be boolean (default false)
 *   - autoClearWhen (optional) must be a subset of complete/cancelled/awaiting-human-acceptance
 */
export function parseInteractiveOverlaySchema(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.selection !== 'string' || !OVERLAY_INTERACTIVE_SELECTIONS.includes(raw.selection)) return null;
  if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > OVERLAY_INTERACTIVE_MAX_OPTIONS) return null;

  const seenIds = new Set();
  const options = [];
  for (const item of raw.options) {
    if (!isRecord(item)) return null;
    const id = sanitizeOverlayOptionId(item.id);
    if (!id || seenIds.has(id)) return null;
    if (typeof item.label !== 'string') return null;
    const label = sanitizeOverlayText(item.label, { maxLength: 100 });
    if (!label || Array.from(label).length > OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH) return null;
    let tone = 'neutral';
    if (item.tone !== undefined) {
      if (typeof item.tone !== 'string' || !OVERLAY_TONES.includes(item.tone)) return null;
      tone = item.tone;
    }
    seenIds.add(id);
    options.push({ id, label, tone });
  }

  let allowNote = false;
  if (raw.allowNote !== undefined) {
    if (typeof raw.allowNote !== 'boolean') return null;
    allowNote = raw.allowNote;
  }

  const autoClearWhen = [];
  if (raw.autoClearWhen !== undefined) {
    if (!Array.isArray(raw.autoClearWhen)) return null;
    for (const cond of raw.autoClearWhen) {
      if (typeof cond !== 'string' || !OVERLAY_AUTO_CLEAR_CONDITIONS.includes(cond)) return null;
      if (!autoClearWhen.includes(cond)) autoClearWhen.push(cond);
    }
  }

  return {
    selection: raw.selection,
    options,
    allowNote,
    autoClearWhen,
  };
}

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
  const interactive = raw.interactive !== undefined ? parseInteractiveOverlaySchema(raw.interactive) : null;
  const stateRelPath = typeof raw.stateRelPath === 'string' && raw.stateRelPath ? raw.stateRelPath : null;
  const stateError = typeof raw.stateError === 'string' && raw.stateError ? raw.stateError : null;
  return {
    id,
    label,
    defaultEnabled: Boolean(raw.defaultEnabled),
    kind,
    ...(source ? { source } : {}),
    ...(interactive ? { interactive } : {}),
    ...(typeof raw.stateFileExists === 'boolean' ? { stateFileExists: raw.stateFileExists } : {}),
    ...(stateRelPath ? { stateRelPath } : {}),
    ...(stateError ? { stateError } : {}),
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

/**
 * Sanitize one ticket's read-only overlay slot record for a single layer.
 * Returns null when none of the declarative read-only slots carry usable
 * content. Static ticket entries can never emit interactive controls.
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

function diagnosticFallbackId(stem) {
  const cleaned = sanitizeOverlayText(stem ?? '', { maxLength: 48 })
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned || RESERVED_CUSTOM_LAYER_IDS.has(cleaned)) return 'custom';
  return cleaned.slice(0, 64);
}

/**
 * Validate and parse one declarative read-only overlay definition JSON file.
 * Rejects malformed JSON, non-object roots, unsupported `schemaVersion`,
 * invalid or reserved explicit `id`, non-string/empty explicit `label`,
 * non-boolean `defaultEnabled`, and missing `tickets` objects with locatable
 * diagnostics. Unknown top-level fields are ignored for forward compatibility,
 * and static ticket entries can never inject interactive controls.
 */
export function parseCustomOverlayDocument(rawText, { fileName = 'overlay.json', scope = 'project' } = {}) {
  const baseName = path.basename(String(fileName || 'overlay.json'));
  const stem = baseName.replace(/\.json$/i, '') || 'custom';
  const safeFile = sanitizeOverlayText(baseName, { maxLength: 80 }) || 'overlay.json';
  const fallbackId = diagnosticFallbackId(stem);
  const safeScope = scope === 'user' ? 'user' : 'project';

  let parsed;
  try {
    parsed = JSON.parse(String(rawText ?? '').replace(/^\uFEFF/, ''));
  } catch {
    return {
      ok: false,
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: safeScope, code: 'json', tone: 'danger' },
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: safeScope, code: 'object', tone: 'danger' },
    };
  }
  if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== CUSTOM_OVERLAY_SCHEMA_VERSION) {
    return {
      ok: false,
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: safeScope, code: 'version', tone: 'warn' },
    };
  }

  let id;
  if (parsed.id !== undefined) {
    if (typeof parsed.id !== 'string' || !isSafeOverlayLayerId(parsed.id)) {
      return {
        ok: false,
        layerId: fallbackId,
        diagnostic: { layerId: fallbackId, file: safeFile, scope: safeScope, code: 'invalidId', tone: 'danger' },
      };
    }
    id = parsed.id.trim().toLowerCase();
  } else {
    const derived = stem.trim().toLowerCase();
    if (!isSafeOverlayLayerId(derived)) {
      return {
        ok: false,
        layerId: fallbackId,
        diagnostic: { layerId: fallbackId, file: safeFile, scope: safeScope, code: 'invalidId', tone: 'danger' },
      };
    }
    id = derived;
  }

  let label;
  if (parsed.label !== undefined) {
    if (typeof parsed.label !== 'string') {
      return {
        ok: false,
        layerId: id,
        diagnostic: { layerId: id, file: safeFile, scope: safeScope, code: 'invalidField', tone: 'danger' },
      };
    }
    label = sanitizeOverlayText(parsed.label, { maxLength: 80 });
    if (!label) {
      return {
        ok: false,
        layerId: id,
        diagnostic: { layerId: id, file: safeFile, scope: safeScope, code: 'invalidField', tone: 'danger' },
      };
    }
  } else {
    label = sanitizeOverlayText(stem, { maxLength: 80 }) || id;
  }

  if (parsed.defaultEnabled !== undefined && typeof parsed.defaultEnabled !== 'boolean') {
    return {
      ok: false,
      layerId: id,
      diagnostic: { layerId: id, file: safeFile, scope: safeScope, code: 'invalidField', tone: 'danger' },
    };
  }

  let interactive = null;
  if (parsed.interactive !== undefined) {
    interactive = parseInteractiveOverlaySchema(parsed.interactive);
    if (!interactive) {
      return {
        ok: false,
        layerId: id,
        diagnostic: { layerId: id, file: safeFile, scope: safeScope, code: 'invalidField', tone: 'danger' },
      };
    }
  }

  if (parsed.tickets === undefined && !interactive) {
    return {
      ok: false,
      layerId: id,
      diagnostic: { layerId: id, file: safeFile, scope: safeScope, code: 'tickets', tone: 'warn' },
    };
  }
  if (parsed.tickets !== undefined && !isRecord(parsed.tickets)) {
    return {
      ok: false,
      layerId: id,
      diagnostic: { layerId: id, file: safeFile, scope: safeScope, code: 'tickets', tone: 'warn' },
    };
  }

  const entries = [];
  let skippedInvalid = 0;
  if (isRecord(parsed.tickets)) {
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
      entries.push({ key: cleanKey, entry: sanitized });
    }
  }

  const layer = sanitizeOverlayLayer({
    id,
    label,
    defaultEnabled: parsed.defaultEnabled !== false,
    kind: 'custom',
    source: safeScope,
    ...(interactive ? { interactive } : {}),
  });

  return {
    ok: true,
    file: safeFile,
    scope: safeScope,
    layer,
    entries,
    skippedInvalid,
  };
}

export function serializeTicketsMap(ticketsMap) {
  const out = {};
  const entries = [...ticketsMap.values()].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  for (const rec of entries) {
    if (!rec?.path || !Array.isArray(rec.selected) || !rec.selected.length) continue;
    const item = {
      selected: rec.selected,
      note: rec.note || '',
      updatedAt: rec.updatedAt || '',
      optionSnapshots: rec.optionSnapshots || {},
    };
    out[rec.path] = item;
  }
  return out;
}

export function resolveWinningDefinitions(userOverlays, projectOverlays) {
  const winners = new Map();
  for (const def of userOverlays?.definitions ?? []) {
    if (!def?.layer?.id || def.layer.id === OVERLAY_LAYER_ASSESSMENT) continue;
    winners.set(def.layer.id, { ...def, scope: 'user' });
  }
  for (const def of projectOverlays?.definitions ?? []) {
    if (!def?.layer?.id || def.layer.id === OVERLAY_LAYER_ASSESSMENT) continue;
    winners.set(def.layer.id, { ...def, scope: 'project' });
  }
  // A broken project declaration may shadow a user rule, even under another filename.
  const uncertain = projectOverlays?.diagnostics ?? [];
  for (const [id, def] of winners) {
    if (!def.layer.interactive) continue;
    const ambiguous = (def.scope === 'user' && uncertain.some(d => d.code !== 'duplicateId' || d.layerId === id))
      || (def.scope === 'user' ? userOverlays : projectOverlays)?.diagnostics?.some(d => d.code === 'duplicateId' && d.layerId === id);
    if (ambiguous) winners.set(id, { ...def, uncertain: true });
  }
  return winners;
}

/**
 * Compute a deterministic SHA-256 version token for one ticket's interactive
 * overlay record. Returns null when the ticket has no stored selection.
 */
export function computeOverlayRecordVersion(record) {
  if (!isRecord(record) || !Array.isArray(record.selected) || !record.selected.length) return null;
  const canonicalSnapshots = {};
  if (isRecord(record.optionSnapshots)) {
    for (const key of Object.keys(record.optionSnapshots).sort()) {
      const snap = record.optionSnapshots[key];
      if (!isRecord(snap) || typeof snap.label !== 'string' || !snap.label) continue;
      canonicalSnapshots[key] = {
        label: snap.label,
        tone: sanitizeOverlayTone(snap.tone, 'neutral'),
      };
    }
  }
  const payload = JSON.stringify({
    selected: record.selected,
    note: typeof record.note === 'string' ? record.note : '',
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    optionSnapshots: canonicalSnapshots,
  });
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Strictly parse one per-project runtime state snapshot (`<layerId>.deck-state.json`).
 * Rejects malformed JSON, non-object roots, unknown schemaVersion, invalid or
 * mismatched layerId, and non-object tickets so callers never overwrite corrupted
 * or future-version state files.
 */
export function parseOverlayStateDocument(rawText, { fileName = 'state.deck-state.json', expectedLayerId = '' } = {}) {
  const baseName = path.basename(String(fileName || 'state.deck-state.json'));
  const stem = baseName.replace(/\.deck-state\.json$/i, '') || 'custom';
  const safeFile = sanitizeOverlayText(baseName, { maxLength: 100 }) || 'state.deck-state.json';
  const fallbackId = diagnosticFallbackId(stem);

  let parsed;
  try {
    parsed = JSON.parse(String(rawText ?? '').replace(/^\uFEFF/, ''));
  } catch {
    return {
      ok: false,
      code: 'corrupted',
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: 'project', code: 'stateJson', tone: 'danger' },
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      code: 'corrupted',
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: 'project', code: 'stateObject', tone: 'danger' },
    };
  }
  if (parsed.schemaVersion !== OVERLAY_STATE_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'version',
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: 'project', code: 'stateVersion', tone: 'warn' },
    };
  }
  if (typeof parsed.layerId !== 'string' || !isSafeOverlayLayerId(parsed.layerId)) {
    return {
      ok: false,
      code: 'corrupted',
      layerId: fallbackId,
      diagnostic: { layerId: fallbackId, file: safeFile, scope: 'project', code: 'stateLayerMismatch', tone: 'warn' },
    };
  }
  const layerId = parsed.layerId.trim().toLowerCase();
  const expected = expectedLayerId ? String(expectedLayerId).trim().toLowerCase() : stem.trim().toLowerCase();
  if (expected && layerId !== expected) {
    return {
      ok: false,
      code: 'corrupted',
      layerId: expected || fallbackId,
      diagnostic: { layerId: expected || fallbackId, file: safeFile, scope: 'project', code: 'stateLayerMismatch', tone: 'warn' },
    };
  }
  if (!isRecord(parsed.tickets)) {
    return {
      ok: false,
      code: 'corrupted',
      layerId,
      diagnostic: { layerId, file: safeFile, scope: 'project', code: 'stateTickets', tone: 'danger' },
    };
  }

  const tickets = new Map();
  const malformed = () => ({
    ok: false, code: 'corrupted', layerId,
    diagnostic: { layerId, file: safeFile, scope: 'project', code: 'stateObject', tone: 'danger' },
  });
  for (const [rawKey, rawRec] of Object.entries(parsed.tickets)) {
    const ticketPath = normalizeTicketPath(rawKey);
    if (!ticketPath || !isRecord(rawRec) || !Array.isArray(rawRec.selected)) {
      return malformed();
    }
    const selected = [];
    for (const item of rawRec.selected) {
      const optId = sanitizeOverlayOptionId(item);
      if (optId && !selected.includes(optId)) selected.push(optId);
    }
    if (!selected.length || selected.length !== rawRec.selected.length ||
        tickets.has(ticketPathKey(ticketPath)) ||
        (rawRec.note !== undefined && (typeof rawRec.note !== 'string' || Array.from(rawRec.note).length > OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH)) ||
        (rawRec.updatedAt !== undefined && typeof rawRec.updatedAt !== 'string') ||
        (rawRec.optionSnapshots !== undefined && !isRecord(rawRec.optionSnapshots))) {
      return malformed();
    }
    const note = typeof rawRec.note === 'string'
      ? sanitizeOverlayText(rawRec.note, { maxLength: OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH })
      : '';
    const updatedAt = typeof rawRec.updatedAt === 'string'
      ? sanitizeOverlayText(rawRec.updatedAt, { maxLength: 64 })
      : '';
    const optionSnapshots = {};
    if (isRecord(rawRec.optionSnapshots)) {
      for (const [optKey, snap] of Object.entries(rawRec.optionSnapshots)) {
        const cleanOpt = sanitizeOverlayOptionId(optKey);
        if (!cleanOpt || !isRecord(snap)) return malformed();
        const label = sanitizeOverlayText(snap.label, { maxLength: OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH });
        if (!label) return malformed();
        optionSnapshots[cleanOpt] = {
          label,
          tone: sanitizeOverlayTone(snap.tone, 'neutral'),
        };
      }
    }
    tickets.set(ticketPathKey(ticketPath), {
      path: ticketPath,
      selected,
      note,
      updatedAt,
      optionSnapshots,
    });
  }

  return {
    ok: true,
    layerId,
    file: safeFile,
    tickets,
    skippedInvalid: 0,
  };
}

function normalizeLookupKey(raw) {
  const value = slash(String(raw ?? '').trim()).replace(/^\.\//, '');
  if (!value || value.includes('\0') || value.startsWith('/') || /^[a-zA-Z]:/.test(value) || value === '..' || value.startsWith('../') || value.includes('/../')) {
    return '';
  }
  return value;
}

/**
 * Strictly match overlay ticket keys against project-relative paths across
 * all features of one project. Never guesses by basename or feature tail, so
 * same-named tickets in different specs always stay independent.
 */
function buildProjectRelativeTicketMatcher(features) {
  const byProject = new Map();
  for (const feature of features ?? []) {
    for (const issue of feature?.issues ?? []) {
      if (!issue?.path) continue;
      const projectPath = slash(issue.path);
      byProject.set(ticketPathKey(projectPath), issue.path);
    }
  }
  return rawKey => {
    const clean = normalizeLookupKey(rawKey);
    if (!clean) return { status: 'missing' };
    const hit = byProject.get(ticketPathKey(clean));
    return hit ? { status: 'matched', path: hit } : { status: 'missing' };
  };
}

async function readSafeOverlayFile(filePath, allowedDirReal, maxBytes) {
  const lstat = await fs.lstat(filePath);
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw Object.assign(new Error('untrusted'), { overlayCode: 'source' });
  }
  if (lstat.size > maxBytes) {
    throw Object.assign(new Error('oversize'), { overlayCode: 'size' });
  }
  const real = await fs.realpath(filePath);
  if (!within(allowedDirReal, real)) {
    throw Object.assign(new Error('outside'), { overlayCode: 'source' });
  }
  const handle = await fs.open(real, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw Object.assign(new Error('untrusted'), { overlayCode: 'source' });
    if (stat.size > maxBytes) throw Object.assign(new Error('oversize'), { overlayCode: 'size' });
    return new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile());
  } finally {
    await handle.close();
  }
}

async function readOverlayDefinitionsDir(dirPath, { scope, rootReal = '', displayDir = 'overlays', maxBytes = CUSTOM_OVERLAY_MAX_BYTES } = {}) {
  const safeScope = scope === 'user' ? 'user' : 'project';
  const limit = Math.min(Number(maxBytes) || CUSTOM_OVERLAY_MAX_BYTES, CUSTOM_OVERLAY_MAX_BYTES);
  const definitions = [];
  const diagnostics = [];
  if (!dirPath) return { definitions, diagnostics };

  let dirLstat;
  try {
    dirLstat = await fs.lstat(dirPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return { definitions, diagnostics };
    diagnostics.push({ layerId: 'custom', file: displayDir, scope: safeScope, code: 'read', tone: 'warn' });
    return { definitions, diagnostics };
  }
  if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
    diagnostics.push({ layerId: 'custom', file: displayDir, scope: safeScope, code: 'source', tone: 'warn' });
    return { definitions, diagnostics };
  }

  let dirReal;
  try {
    dirReal = await fs.realpath(dirPath);
  } catch {
    diagnostics.push({ layerId: 'custom', file: displayDir, scope: safeScope, code: 'read', tone: 'warn' });
    return { definitions, diagnostics };
  }
  if (rootReal && !within(rootReal, dirReal)) {
    diagnostics.push({ layerId: 'custom', file: displayDir, scope: safeScope, code: 'source', tone: 'warn' });
    return { definitions, diagnostics };
  }

  let dirents;
  try {
    dirents = await fs.readdir(dirReal, { withFileTypes: true });
  } catch {
    diagnostics.push({ layerId: 'custom', file: displayDir, scope: safeScope, code: 'read', tone: 'warn' });
    return { definitions, diagnostics };
  }

  // Runtime state files (`*.deck-state.json`) never enter definition scanning.
  const jsonNames = dirents
    .filter(entry => /\.json$/i.test(entry.name) && !isRuntimeOverlayStateFile(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));
  if (!jsonNames.length) return { definitions, diagnostics };

  const scanned = jsonNames.slice(0, CUSTOM_OVERLAY_MAX_FILES);
  if (jsonNames.length > CUSTOM_OVERLAY_MAX_FILES) {
    diagnostics.push({
      layerId: 'custom',
      file: displayDir,
      scope: safeScope,
      code: 'fileLimit',
      count: jsonNames.length - CUSTOM_OVERLAY_MAX_FILES,
      tone: 'warn',
    });
  }

  const seenIds = new Map();
  for (const name of scanned) {
    const filePath = path.join(dirReal, name);
    let rawText;
    try {
      rawText = await readSafeOverlayFile(filePath, dirReal, limit);
    } catch (error) {
      diagnostics.push({
        layerId: diagnosticFallbackId(name.replace(/\.json$/i, '')),
        file: name,
        scope: safeScope,
        code: error?.overlayCode ?? 'read',
        tone: 'warn',
      });
      continue;
    }

    const parsed = parseCustomOverlayDocument(rawText, { fileName: name, scope: safeScope });
    if (!parsed.ok) {
      diagnostics.push(parsed.diagnostic);
      continue;
    }

    if (seenIds.has(parsed.layer.id)) {
      diagnostics.push({
        layerId: parsed.layer.id,
        file: parsed.file,
        conflictFile: seenIds.get(parsed.layer.id),
        scope: safeScope,
        code: 'duplicateId',
        tone: 'warn',
      });
      continue;
    }
    seenIds.set(parsed.layer.id, parsed.file);
    definitions.push(parsed);
  }

  return { definitions, diagnostics };
}

/**
 * Scan user-level declarative overlay definitions under `~/.matt-deck/overlays/`.
 * Missing directories return empty silently without creating anything on disk.
 */
export async function readUserCustomOverlays(userOverlaysDir, { maxBytes = CUSTOM_OVERLAY_MAX_BYTES } = {}) {
  if (!userOverlaysDir) return { definitions: [], diagnostics: [] };
  return readOverlayDefinitionsDir(path.resolve(userOverlaysDir), {
    scope: 'user',
    displayDir: '~/.matt-deck/overlays',
    maxBytes,
  });
}

/**
 * Scan project-level declarative overlay definitions under
 * `<projectRoot>/.matt-deck/overlays/`. Strictly confined to the project's
 * real root directory: symlinks or directory junctions at `.matt-deck`,
 * `.matt-deck/overlays`, or individual files are rejected with diagnostics.
 * Document mount grants (`allowedLinks`) are never borrowed for overlays.
 */
export async function readProjectCustomOverlays(root, { maxBytes = CUSTOM_OVERLAY_MAX_BYTES, boundary = null } = {}) {
  if (!root) return { definitions: [], diagnostics: [] };
  let rootReal;
  try {
    rootReal = boundary?.realRoot ?? await fs.realpath(root);
  } catch {
    return { definitions: [], diagnostics: [] };
  }

  const metaDir = path.join(rootReal, OVERLAY_DIR_NAME);
  let metaLstat;
  try {
    metaLstat = await fs.lstat(metaDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return { definitions: [], diagnostics: [] };
    return {
      definitions: [],
      diagnostics: [{ layerId: 'custom', file: OVERLAY_DIR_NAME, scope: 'project', code: 'read', tone: 'warn' }],
    };
  }
  if (metaLstat.isSymbolicLink() || !metaLstat.isDirectory()) {
    return {
      definitions: [],
      diagnostics: [{ layerId: 'custom', file: OVERLAY_DIR_NAME, scope: 'project', code: 'source', tone: 'warn' }],
    };
  }

  let metaReal;
  try {
    metaReal = await fs.realpath(metaDir);
  } catch {
    return {
      definitions: [],
      diagnostics: [{ layerId: 'custom', file: OVERLAY_DIR_NAME, scope: 'project', code: 'read', tone: 'warn' }],
    };
  }
  if (!within(rootReal, metaReal)) {
    return {
      definitions: [],
      diagnostics: [{ layerId: 'custom', file: OVERLAY_DIR_NAME, scope: 'project', code: 'source', tone: 'warn' }],
    };
  }

  return readOverlayDefinitionsDir(path.join(metaReal, OVERLAY_SUBDIR), {
    scope: 'project',
    rootReal,
    displayDir: OVERLAY_DIR_NAME + '/' + OVERLAY_SUBDIR,
    maxBytes,
  });
}

/**
 * Read-only scan of per-project runtime state files
 * `<projectRoot>/.matt-deck/overlays/*.deck-state.json`. Strictly confined to
 * the project's real root (no symlinks/junctions, never borrows allowedLinks).
 * Corrupted, unknown-version, or untrusted files produce diagnostics and are
 * never modified.
 */
export async function readProjectOverlayStates(root, { maxBytes = CUSTOM_OVERLAY_MAX_BYTES, boundary = null } = {}) {
  const states = new Map();
  const errors = new Map();
  const diagnostics = [];
  if (!root) return { states, errors, diagnostics };

  let rootReal;
  try {
    rootReal = boundary?.realRoot ?? await fs.realpath(root);
  } catch {
    return { states, errors, diagnostics };
  }

  const metaDir = path.join(rootReal, OVERLAY_DIR_NAME);
  let metaLstat;
  try {
    metaLstat = await fs.lstat(metaDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return { states, errors, diagnostics };
    return { states, errors, diagnostics };
  }
  if (metaLstat.isSymbolicLink() || !metaLstat.isDirectory()) return { states, errors, diagnostics };

  let metaReal;
  try {
    metaReal = await fs.realpath(metaDir);
  } catch {
    return { states, errors, diagnostics };
  }
  if (!within(rootReal, metaReal)) return { states, errors, diagnostics };

  const overlaysDir = path.join(metaReal, OVERLAY_SUBDIR);
  let overlaysLstat;
  try {
    overlaysLstat = await fs.lstat(overlaysDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return { states, errors, diagnostics };
    return { states, errors, diagnostics };
  }
  if (overlaysLstat.isSymbolicLink() || !overlaysLstat.isDirectory()) return { states, errors, diagnostics };

  let overlaysReal;
  try {
    overlaysReal = await fs.realpath(overlaysDir);
  } catch {
    return { states, errors, diagnostics };
  }
  if (!within(rootReal, overlaysReal)) return { states, errors, diagnostics };

  let dirents;
  try {
    dirents = await fs.readdir(overlaysReal, { withFileTypes: true });
  } catch {
    return { states, errors, diagnostics };
  }

  const limit = Math.min(Number(maxBytes) || CUSTOM_OVERLAY_MAX_BYTES, CUSTOM_OVERLAY_MAX_BYTES);
  const stateNames = dirents
    .filter(entry => isRuntimeOverlayStateFile(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));

  for (const name of stateNames) {
    const stem = name.replace(/\.deck-state\.json$/i, '').trim().toLowerCase();
    if (!isSafeOverlayLayerId(stem)) {
      diagnostics.push({
        layerId: diagnosticFallbackId(stem),
        file: name,
        scope: 'project',
        code: 'stateLayerMismatch',
        tone: 'warn',
      });
      continue;
    }
    const filePath = path.join(overlaysReal, name);
    let rawText;
    try {
      rawText = await readSafeOverlayFile(filePath, overlaysReal, limit);
    } catch (error) {
      const code = error?.overlayCode === 'size' ? 'stateSize'
        : error?.overlayCode === 'source' ? 'stateSource' : 'stateRead';
      errors.set(stem, { code, file: name, tone: 'warn' });
      diagnostics.push({ layerId: stem, file: name, scope: 'project', code, tone: 'warn' });
      continue;
    }
    const parsed = parseOverlayStateDocument(rawText, { fileName: name, expectedLayerId: stem });
    if (!parsed.ok) {
      errors.set(stem, { code: parsed.code, file: name, tone: parsed.diagnostic.tone });
      diagnostics.push(parsed.diagnostic);
      continue;
    }
    states.set(parsed.layerId, parsed);
  }

  return { states, errors, diagnostics };
}

export function isSafeProjectOverlayId(projectId) {
  const id = String(projectId ?? '').trim();
  if (!id || id === '.' || id === '..' || id.length > 120) return false;
  return !/[\\/\0:*?"<>|]/.test(id) && !id.includes('..');
}

function formatCustomOverlayDiagnostic(item, locale = 'zh-CN') {
  if (!isRecord(item) || !item.code) return null;
  const file = sanitizeOverlayText(item.file ?? 'overlay.json', { maxLength: 80 }) || 'overlay.json';
  const conflictFile = sanitizeOverlayText(item.conflictFile ?? '', { maxLength: 80 });
  const scopeLabel = item.scope === 'user'
    ? t('overlays.sourceUser', undefined, locale)
    : t('overlays.sourceProject', undefined, locale);
  const count = Number(item.count ?? 0);
  const keyMap = {
    json: 'overlays.customDiagnostics.json',
    object: 'overlays.customDiagnostics.object',
    version: 'overlays.customDiagnostics.version',
    invalidId: 'overlays.customDiagnostics.invalidId',
    invalidField: 'overlays.customDiagnostics.invalidField',
    duplicateId: 'overlays.customDiagnostics.duplicateId',
    tickets: 'overlays.customDiagnostics.tickets',
    size: 'overlays.customDiagnostics.size',
    source: 'overlays.customDiagnostics.source',
    read: 'overlays.customDiagnostics.read',
    fileLimit: 'overlays.customDiagnostics.fileLimit',
    skippedInvalid: 'overlays.customDiagnostics.skippedInvalid',
    unmatched: 'overlays.customDiagnostics.unmatched',
    ambiguous: 'overlays.customDiagnostics.ambiguous',
    stateJson: 'overlays.customDiagnostics.stateJson',
    stateObject: 'overlays.customDiagnostics.stateObject',
    stateVersion: 'overlays.customDiagnostics.stateVersion',
    stateLayerMismatch: 'overlays.customDiagnostics.stateLayerMismatch',
    stateTickets: 'overlays.customDiagnostics.stateTickets',
    stateSize: 'overlays.customDiagnostics.stateSize',
    stateSource: 'overlays.customDiagnostics.stateSource',
    stateRead: 'overlays.customDiagnostics.stateRead',
  };
  const key = keyMap[item.code] ?? 'overlays.customDiagnostics.read';
  return sanitizeOverlayDiagnostic({
    layerId: item.layerId || 'custom',
    tone: item.tone || 'warn',
    text: t(key, {
      scope: scopeLabel,
      file,
      conflictFile,
      layerId: sanitizeOverlayText(item.layerId ?? '', { maxLength: 64 }),
      count,
    }, locale),
  });
}

function compactIsoTimestamp(raw) {
  const clean = sanitizeOverlayText(raw ?? '', { maxLength: 64 });
  if (!clean) return '';
  const match = clean.match(/^(\d{4}-\d{2}-\d{2})[Tt](\d{2}:\d{2})/);
  return match ? `${match[1]} ${match[2]}` : clean;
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

/**
 * Resolve two-tier definitions for a single project (project-level overrides
 * user-level as whole definitions before matching project-relative ticket
 * paths) and project them together with companion `assessment.json` records
 * onto scanned project snapshots in place.
 */
export function attachUnifiedTicketOverlays(projects, { locale = 'zh-CN', userOverlays = null, projectOverlaysByProject = null } = {}) {
  const userDiags = Array.isArray(userOverlays?.diagnostics) ? userOverlays.diagnostics : [];

  for (const project of projects ?? []) {
    if (!project || project.error) continue;
    const features = Array.isArray(project.features) ? project.features : [];
    const hasAssessment = features.some(feature => Boolean(feature?.assessment));
    const projectCustom = projectOverlaysByProject instanceof Map
      ? projectOverlaysByProject.get(project.id)
      : (isRecord(projectOverlaysByProject) ? projectOverlaysByProject[project.id] : project.customOverlays);
    const projectDiags = Array.isArray(projectCustom?.diagnostics) ? projectCustom.diagnostics : [];
    const overlayStates = project.overlayStates;
    const stateMap = overlayStates?.states instanceof Map ? overlayStates.states : new Map();
    const stateErrors = overlayStates?.errors instanceof Map ? overlayStates.errors : new Map();
    const stateDiags = Array.isArray(overlayStates?.diagnostics) ? overlayStates.diagnostics : [];

    // 1. Select complete winning definitions: user-level first, then
    //    project-level replaces any matching layer id wholesale (no merging).
    const winners = resolveWinningDefinitions(userOverlays, projectCustom);

    const layers = [];
    if (hasAssessment) {
      layers.push(sanitizeOverlayLayer({
        id: OVERLAY_LAYER_ASSESSMENT,
        label: t('overlays.layers.assessment', undefined, locale),
        defaultEnabled: true,
        kind: 'companion-readonly',
        source: 'builtin',
      }));
    }
    for (const def of winners.values()) {
      const layerId = def.layer.id;
      const isInteractive = Boolean(def.layer.interactive);
      const stateErr = def.uncertain ? { code: 'source' } : (isInteractive ? stateErrors.get(layerId) : null);
      const hasStateFile = isInteractive ? (stateMap.has(layerId) || Boolean(stateErr)) : undefined;
      layers.push(sanitizeOverlayLayer({
        ...def.layer,
        source: def.scope,
        ...(isInteractive ? {
          stateFileExists: hasStateFile,
          stateRelPath: OVERLAY_DIR_NAME + '/' + OVERLAY_SUBDIR + '/' + layerId + OVERLAY_RUNTIME_STATE_SUFFIX,
          ...(stateErr ? { stateError: stateErr.code } : {}),
        } : {}),
      }));
    }
    project.overlayLayers = layers.filter(Boolean);

    // 2. Match winning definitions strictly by project-relative ticket path.
    const matcher = buildProjectRelativeTicketMatcher(features);
    const customByTicket = new Map();
    const activeInteractiveStateDiags = stateDiags.filter(diag => Boolean(winners.get(diag.layerId)?.layer?.interactive));
    const rawDiagnostics = [...userDiags, ...projectDiags, ...activeInteractiveStateDiags];

    for (const def of winners.values()) {
      let unmatched = 0;
      for (const { key, entry } of def.entries ?? []) {
        const resolved = matcher(key);
        if (resolved.status !== 'matched') {
          unmatched += 1;
          continue;
        }
        let slotMap = customByTicket.get(resolved.path);
        if (!slotMap) {
          slotMap = {};
          customByTicket.set(resolved.path, slotMap);
        }
        slotMap[def.layer.id] = entry;
      }
      if (def.skippedInvalid > 0) {
        rawDiagnostics.push({
          layerId: def.layer.id,
          file: def.file,
          scope: def.scope,
          code: 'skippedInvalid',
          count: def.skippedInvalid,
          tone: 'warn',
        });
      }
      if (unmatched > 0) {
        rawDiagnostics.push({
          layerId: def.layer.id,
          file: def.file,
          scope: def.scope,
          code: 'unmatched',
          count: unmatched,
          tone: 'warn',
        });
      }
    }

    const formattedProjectDiags = [];
    for (const rawDiag of rawDiagnostics) {
      const formatted = formatCustomOverlayDiagnostic(rawDiag, locale);
      if (formatted) formattedProjectDiags.push(formatted);
    }
    if (formattedProjectDiags.length) project.overlayDiagnostics = formattedProjectDiags;
    else delete project.overlayDiagnostics;

    for (const feature of features) {
      const diagnostics = [];
      const assessmentDiagnostic = buildAssessmentDiagnostic(feature.assessment, locale);
      if (assessmentDiagnostic) diagnostics.push(assessmentDiagnostic);
      if (diagnostics.length) feature.overlayDiagnostics = diagnostics;
      else delete feature.overlayDiagnostics;

      for (const issue of feature.issues ?? []) {
        const overlays = {};
        const assessment = buildAssessmentOverlay(issue, feature.assessment, locale);
        if (assessment) overlays[OVERLAY_LAYER_ASSESSMENT] = assessment;

        const customEntries = customByTicket.get(issue.path);
        if (customEntries) {
          for (const [layerId, entry] of Object.entries(customEntries)) {
            if (layerId === OVERLAY_LAYER_ASSESSMENT) continue;
            overlays[layerId] = { ...entry };
          }
        }

        // 3. Project per-project interactive runtime state onto winning layers,
        //    preserving structured source data for dock & multi-layer layout.
        const issueKey = ticketPathKey(issue.path);
        for (const def of winners.values()) {
          const schema = def.layer.interactive;
          if (!schema) continue;
          const layerId = def.layer.id;
          const layerState = stateMap.get(layerId);
          const rec = layerState?.tickets?.get(issueKey);
          if (!rec || !rec.selected?.length) continue;
          const optionMap = new Map(schema.options.map(opt => [opt.id, opt]));
          const items = rec.selected.map(optId => {
            const declared = optionMap.get(optId);
            if (declared) {
              return { id: declared.id, label: declared.label, tone: declared.tone, removed: false };
            }
            const snap = rec.optionSnapshots?.[optId];
            return {
              id: optId,
              label: snap?.label || optId,
              tone: 'neutral',
              removed: true,
            };
          });
          const interactiveState = {
            selected: [...rec.selected],
            items,
            note: rec.note || '',
            updatedAt: rec.updatedAt || '',
            recordVersion: computeOverlayRecordVersion(rec),
            multiOnSingle: schema.selection === 'single' && rec.selected.length > 1,
          };
          const existing = overlays[layerId] ? { ...overlays[layerId] } : {};
          const existingBadges = Array.isArray(existing.badges) ? [...existing.badges] : [];
          for (const item of items) {
            existingBadges.push({ label: item.label, tone: item.tone });
          }
          if (existingBadges.length) existing.badges = existingBadges;
          if (interactiveState.note) {
            const lines = Array.isArray(existing.tooltipLines) ? [...existing.tooltipLines] : [];
            if (!lines.includes(interactiveState.note)) lines.push(interactiveState.note);
            existing.tooltipLines = lines;
          }
          existing.interactive = interactiveState;
          overlays[layerId] = existing;
        }

        if (Object.keys(overlays).length) issue.overlays = overlays;
        else delete issue.overlays;
      }
      delete feature.customOverlays;
    }

    delete project.customOverlays;
    delete project.overlayStates;
  }
  return projects;
}
