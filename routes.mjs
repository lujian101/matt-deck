import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, renderPlainText } from './markdown-renderer.mjs';
import { dirInside, discoverTempHandoffs, expandWildcardPaths, fileInside, handoffTitle, heading, isAbsoluteInputPath, isTempHandoffFile, isWildcardPath, listProjectDocuments, listProjectKnowledge, MAX_WILDCARD_MATCHES, normalizeWildcardPattern, projectCatalog, readMarkdown, readTextDocument, resolveAuthorizedRoots, slash, tempHandoffPathFromId, within } from './catalog.mjs';
import { isStandardGlobalSkillRoot, parseSkillFrontmatter, readSkillLock, resolveSkillRoot, skillCatalog, standardGlobalSkillRoot } from './skills.mjs';
import { attachSkillStates, createUpstreamClient, fetchUpstreamSkillMarkdown, formatGitHubHttpError, upstreamSummary } from './skills-upstream.mjs';
import { checkLatestRelease } from './app-update.mjs';
import { demoProjectDir, demoProjectName, materializeDemoProject } from './demo-project.mjs';
import {
  attachTicketOverlay, clearTicketInProgress, defaultWorkStates, findTicket, normalizeTicketPath, pruneTicketOverlay,
  resolveWorkState, sanitizeTicketNote, sanitizeWorkStateId, sanitizeWorkStates, setTicketInProgress,
  TICKET_IN_PROGRESS, ticketRecord, ticketWorkState, updateTicketOverlay,
} from './ticket-overlay.mjs';
import { attachUnifiedTicketOverlays, readLocalCustomOverlays } from './ticket-overlay-protocol.mjs';
import { getLocale, normalizeLocale, resolveLocale, t } from './public/i18n.mjs';

/**
 * Pick the first supported language tag from an Accept-Language header.
 * Returns undefined when the header names no supported locale.
 */
export function localeFromAcceptLanguage(header) {
  for (const part of String(header ?? '').split(',')) {
    const tag = part.split(';')[0].trim();
    const normalized = normalizeLocale(tag);
    if (normalized) return normalized;
  }
  return undefined;
}

const CATALOG_ERROR_KEYS = new Map([
  ['当前设备无法访问该项目目录', 'backend.errors.projectUnreachable'],
  ['暂时无法读取项目记录', 'backend.errors.projectReadFailed'],
  ['文档超出项目目录', 'backend.errors.catalogPathOutside'],
  ['不允许读取敏感凭据文件', 'backend.errors.catalogSensitive'],
  ['请选择目录内的 Markdown 文件', 'backend.errors.catalogMarkdownOnly'],
  ['请选择目录内的文档或受支持的纯文本文件', 'backend.errors.catalogDocType'],
  ['文档不存在', 'backend.errors.catalogMissing'],
  ['文档超过 2 MB', 'backend.errors.catalogTooLarge'],
  ['不支持读取包含二进制内容的文档', 'backend.errors.catalogBinary'],
  ['项目目录无效', 'backend.errors.catalogInvalidRoot'],
  ['项目目录不存在', 'backend.errors.catalogRootMissing'],
  ['跟踪目录超出项目目录', 'backend.errors.trackerDirOutside'],
  ['跟踪目录不是有效目录', 'backend.errors.trackerDirNotDirectory'],
]);

/** Translate known catalog/path validation messages while preserving custom error text. */
export function localizeBackendError(error, locale) {
  if (error?.code === 'ENOENT') return t('backend.errors.notFound', undefined, locale);
  const message = String(error?.message ?? error ?? '');
  const key = CATALOG_ERROR_KEYS.get(message);
  return key ? t(key, undefined, locale) : message;
}

const moduleRoot = path.dirname(fileURLToPath(import.meta.url));
const defaultAssetRoot = path.join(moduleRoot, 'public');

async function readAppVersion() {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(moduleRoot, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const appVersion = await readAppVersion();

export const securityHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

/**
 * Parse MATT_DECK_DEFAULT_PROJECTS from JSON array or delimited path list.
 */
export function parseDefaultProjects(raw) {
  if (!raw || !String(raw).trim()) return null;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap(item => {
        if (typeof item === 'string' && item.trim()) return [{ root: item.trim() }];
        if (item && typeof item === 'object' && typeof item.root === 'string' && item.root.trim()) {
          return [{
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : undefined,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined,
            root: item.root.trim(),
          }];
        }
        return [];
      });
    } catch {
      return [];
    }
  }
  const separator = path.delimiter === ':' ? /[,;:]+/ : /[,;]+/;
  return trimmed.split(separator).map(item => item.trim()).filter(Boolean).map(root => ({ root }));
}

/**
 * Read deck configuration or build initial defaults from appRoot / MATT_DECK_DEFAULT_PROJECTS.
 */
export async function readConfig({
  configPath = path.join(moduleRoot, 'deck.local.json'),
  appRoot = moduleRoot,
  defaultProjectsEnv = process.env.MATT_DECK_DEFAULT_PROJECTS,
  locale,
} = {}) {
  try {
    return JSON.parse(await fs.readFile(configPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const configured = parseDefaultProjects(defaultProjectsEnv);
    const candidates = configured ?? [{ id: 'deck', name: t('backend.defaultProjectName', undefined, locale), root: appRoot }];
    const projects = [];
    const seen = new Set();
    for (const item of candidates) {
      if (!item?.root) continue;
      try {
        const resolved = slash(await fs.realpath(path.resolve(item.root)));
        if (!(await fs.stat(resolved)).isDirectory()) continue;
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seen.has(key)) continue;
        seen.add(key);
        projects.push({
          id: item.id || (configured ? randomUUID() : 'deck'),
          name: item.name || path.basename(resolved) || resolved,
          root: resolved,
        });
      } catch {}
    }
    return { projects, handoffs: [] };
  }
}

const pendingUpdates = new Map();
export function changeConfig(update, options = {}) {
  const targetPath = options.configPath ?? path.join(moduleRoot, 'deck.local.json');
  const previous = pendingUpdates.get(targetPath) ?? Promise.resolve();
  const operation = previous.then(async () => {
    const config = await readConfig(options);
    await update(config);
    const temp = targetPath + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temp, JSON.stringify(config, null, 2) + '\n', 'utf8');
      await fs.rename(temp, targetPath);
    } finally {
      await fs.rm(temp, { force: true });
    }
  });
  pendingUpdates.set(targetPath, operation.catch(() => {}));
  return operation;
}

function normalizeLines(inputLines, { stripTrailingSlash = false } = {}) {
  const list = Array.isArray(inputLines)
    ? inputLines
    : String(inputLines ?? '').split(/\r?\n/);
  const result = [];
  const seen = new Set();
  for (const raw of list) {
    let trimmed = slash(String(raw ?? '').trim());
    if (!trimmed) continue;
    if (stripTrailingSlash && trimmed !== '/') trimmed = trimmed.replace(/\/+$/, '') || '.';
    const normalized = isAbsoluteInputPath(trimmed) ? trimmed : path.posix.normalize(trimmed).replace(/^\.\//, '') || '.';
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

const SINGLE_PROJECT_DIR_KEYS = [
  ['inbox', 'backend.errors.inboxDir'],
  ['bugs', 'backend.errors.bugsDir'],
  ['tasks', 'backend.errors.tasksDir'],
];

// Directory links of a registration compare the way the file system compares
// paths, so `Docs` and `docs` are one link on Windows.
const allowedLinkKey = value => (process.platform === 'win32' ? value.toLowerCase() : value);

/**
 * One directory link of a registration in normalized form: trimmed, slashed,
 * POSIX-normalized, without a trailing slash; '' when empty. Refuses, with a
 * localized error, an absolute path, the project root itself and a path that
 * climbs out of the project.
 */
function normalizeAllowedLink(item, locale) {
  const trimmed = slash(String(item ?? '').trim());
  if (!trimmed) return '';
  if (isAbsoluteInputPath(trimmed)) throw new Error(t('backend.errors.allowedLinksAbsolute', { path: trimmed }, locale));
  const relative = path.posix.normalize(trimmed.replace(/\/+$/, '') || '.').replace(/^\.\//, '');
  if (!relative || relative === '.' || relative === '..' || relative.startsWith('../')) {
    throw new Error(t('backend.errors.allowedLinksOutside', { path: trimmed }, locale));
  }
  return relative;
}

function dedupeAllowedLinks(items) {
  const result = [];
  const seen = new Set();
  for (const item of items) {
    if (!item) continue;
    const key = allowedLinkKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/**
 * The directory links a request registers: a string of newline-separated paths
 * or an array of them. Empty items are dropped and duplicates collapse, keeping
 * the first spelling; anything else in the payload is refused. Nothing is
 * probed on disk: a link may be registered before it exists on this machine.
 */
function parseAllowedLinks(raw, locale) {
  if (raw !== undefined && raw !== null && typeof raw !== 'string' && !Array.isArray(raw)) {
    throw new Error(t('backend.errors.allowedLinksInvalid', undefined, locale));
  }
  const items = Array.isArray(raw) ? raw : String(raw ?? '').split(/\r?\n/);
  return dedupeAllowedLinks(items.map(item => {
    // A payload array is strict: only strings belong in it. (A newline text
    // splits into strings; its empty lines are dropped by normalizeAllowedLink.)
    if (typeof item !== 'string') {
      throw new Error(t('backend.errors.allowedLinksInvalid', undefined, locale));
    }
    return normalizeAllowedLink(item, locale);
  }));
}

/**
 * The directory links a stored registration holds, read leniently: a hand edit
 * may leave a string instead of an array, or an unusable entry, and neither
 * stops the next save. Unusable entries are dropped.
 */
function storedAllowedLinks(raw) {
  if (raw !== undefined && raw !== null && typeof raw !== 'string' && !Array.isArray(raw)) return [];
  const items = Array.isArray(raw) ? raw : String(raw ?? '').split(/\r?\n/);
  return dedupeAllowedLinks(items.flatMap(item => {
    if (typeof item !== 'string') return [];
    try {
      return [normalizeAllowedLink(item, undefined)];
    } catch {
      return [];
    }
  }));
}

/**
 * Validate one single-segment wildcard entry of a registration and return its
 * normalized pattern. The pattern must be well formed and match at least one
 * existing entry inside the project boundary, with the match count under the
 * shared cap.
 */
async function validateWildcardEntry(root, raw, { kind, boundary, locale }) {
  let pattern;
  try {
    pattern = normalizeWildcardPattern(raw, { kind });
  } catch {
    throw new Error(t('backend.errors.invalidPathPattern', { path: raw }, locale));
  }
  const { matches, truncated } = await expandWildcardPaths(root, [pattern], { kind, boundary });
  if (truncated) throw new Error(t('backend.errors.pathPatternTooMany', { path: raw, max: MAX_WILDCARD_MATCHES }, locale));
  if (!matches.length) throw new Error(t('backend.errors.pathPatternNoMatch', { path: raw }, locale));
  return pattern;
}

async function validateProjectDir(root, raw, label, locale, boundary = null) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  if (isAbsoluteInputPath(trimmed)) throw new Error(t('backend.errors.dirRelativeRequired', { label }, locale));
  try {
    const checked = await dirInside(root, trimmed, { boundary });
    return checked.relative;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(t('backend.errors.dirMissing', { label, path: trimmed }, locale));
    if (error.code === 'E_DIR_OUTSIDE') throw new Error(t('backend.errors.dirOutside', { label }, locale));
    if (error.code === 'E_DIR_NOT_DIR') throw new Error(t('backend.errors.dirNotDirectory', { label }, locale));
    throw error;
  }
}

async function parseProjectDirsInput(root, rawDirs, locale, boundary = null) {
  if (rawDirs === null) return {};
  if (typeof rawDirs !== 'object' || Array.isArray(rawDirs)) {
    throw new Error(t('backend.errors.dirsInvalid', undefined, locale));
  }
  const result = {};
  for (const [key, labelKey] of SINGLE_PROJECT_DIR_KEYS) {
    const value = rawDirs[key];
    if (value === undefined || value === null) continue;
    const label = t(labelKey, undefined, locale);
    if (typeof value !== 'string') throw new Error(t('backend.errors.dirStringRequired', { label }, locale));
    const validated = await validateProjectDir(root, value, label, locale, boundary);
    if (validated) result[key] = validated;
  }
  if (rawDirs.knowledge !== undefined && rawDirs.knowledge !== null) {
    const knowledgeLabel = t('backend.errors.knowledgeDir', undefined, locale);
    let entries;
    if (typeof rawDirs.knowledge === 'string') {
      entries = rawDirs.knowledge.split(/\r?\n/);
    } else if (Array.isArray(rawDirs.knowledge)) {
      for (const item of rawDirs.knowledge) {
        if (item !== undefined && item !== null && typeof item !== 'string') {
          throw new Error(t('backend.errors.knowledgeStringRequired', undefined, locale));
        }
      }
      entries = rawDirs.knowledge;
    } else {
      throw new Error(t('backend.errors.knowledgeInvalid', undefined, locale));
    }
    const validated = [];
    const seen = new Set();
    for (const item of entries) {
      const checked = await validateProjectDir(root, item, knowledgeLabel, locale, boundary);
      if (checked && !seen.has(checked)) {
        seen.add(checked);
        validated.push(checked);
      }
    }
    if (validated.length) result.knowledge = validated;
  }
  return result;
}

function mergeProjectDirs(existingDirs, incomingDirs) {
  const prev = existingDirs && typeof existingDirs === 'object' && !Array.isArray(existingDirs) ? existingDirs : {};
  const next = {};
  for (const [key] of SINGLE_PROJECT_DIR_KEYS) {
    const value = incomingDirs[key] ?? (typeof prev[key] === 'string' && prev[key].trim() ? prev[key].trim() : '');
    if (value) next[key] = value;
  }
  const prevKnowledge = Array.isArray(prev.knowledge)
    ? prev.knowledge.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
    : [];
  const mergedKnowledge = [
    ...new Set([
      ...prevKnowledge,
      ...(Array.isArray(incomingDirs.knowledge) ? incomingDirs.knowledge : []),
    ]),
  ];
  if (mergedKnowledge.length) next.knowledge = mergedKnowledge;
  return next;
}

/**
 * Add or update a project entry in config while keeping duplicate-add non-destructive.
 * The directory links in effect during the request — the ones it names when it
 * names any, otherwise the ones the project already carries; a repeated
 * registration of the same root merges both — are the boundary the other
 * fields are validated against, so a document or folder below a registered
 * mount saves. An edit that sends no `documents` keeps the registered ones.
 */
export async function upsertProject(config, input, { locale } = {}) {
  if (!input || typeof input !== 'object') throw new Error(t('backend.errors.invalidPayload', undefined, locale));
  if (typeof input.root !== 'string' || !path.isAbsolute(input.root.trim())) throw new Error(t('backend.errors.absoluteRootRequired', undefined, locale));
  const root = slash(await fs.realpath(input.root.trim()));
  if (!(await fs.stat(root)).isDirectory()) throw new Error(t('backend.errors.directoryRequired', undefined, locale));
  const hasAllowedLinks = input.allowedLinks !== undefined;
  const namedLinks = hasAllowedLinks ? parseAllowedLinks(input.allowedLinks, locale) : null;
  const rawDocuments = input.documents === undefined ? [] : normalizeLines(input.documents);

  if (!Array.isArray(config.projects)) config.projects = [];
  const hasId = typeof input.id === 'string' && input.id.trim() !== '';
  const explicitEdit = input.edit === true || input.mode === 'edit';
  const isEdit = hasId || explicitEdit;

  // A request that edits a project which is not registered is reported after
  // its fields are validated, as it always was; the fields are still validated
  // against the links the request itself names.
  let existing;
  let unknownProject = false;
  if (hasId) {
    existing = config.projects.find(item => item.id === input.id.trim());
    unknownProject = !existing;
  } else {
    existing = config.projects.find(item => {
      try {
        return path.relative(item.root, root) === '';
      } catch {
        return false;
      }
    });
    unknownProject = explicitEdit && !existing;
  }

  const allowedLinks = namedLinks === null
    ? storedAllowedLinks(existing?.allowedLinks)
    : existing && !isEdit
      ? dedupeAllowedLinks([...storedAllowedLinks(existing.allowedLinks), ...namedLinks])
      : namedLinks;
  const boundary = await resolveAuthorizedRoots(root, allowedLinks);

  const documents = [];
  for (const file of rawDocuments) {
    if (isWildcardPath(file)) {
      documents.push(await validateWildcardEntry(root, file, { kind: 'file', boundary, locale }));
    } else {
      await fileInside(root, file, { boundary });
      documents.push(file);
    }
  }

  const hasTrackerRoots = input.trackerRoots !== undefined;
  let trackerRoots = [];
  if (hasTrackerRoots) {
    const rawRoots = normalizeLines(input.trackerRoots, { stripTrailingSlash: true });
    for (const entry of rawRoots) {
      if (isAbsoluteInputPath(entry)) throw new Error(t('backend.errors.invalidTrackerRoot', undefined, locale));
    }
    const checked = [];
    for (const entry of rawRoots) {
      if (isWildcardPath(entry)) {
        checked.push(await validateWildcardEntry(root, entry, { kind: 'dir', boundary, locale }));
        continue;
      }
      const checkedDir = await dirInside(root, entry, { boundary });
      checked.push(checkedDir.relative);
    }
    trackerRoots = [...new Set(checked)];
  }

  const hasDirs = input.dirs !== undefined;
  const parsedDirs = hasDirs ? await parseProjectDirsInput(root, input.dirs, locale, boundary) : null;
  if (unknownProject) throw new Error(t('backend.errors.projectNotFound', undefined, locale));

  if (existing) {
    if (typeof input.name === 'string' && input.name.trim()) existing.name = input.name.trim();
    existing.documents = isEdit
      ? (input.documents === undefined ? (existing.documents ?? []) : documents)
      : normalizeLines([...(existing.documents ?? []), ...documents]);
    if (hasTrackerRoots) {
      const nextRoots = isEdit
        ? trackerRoots
        : normalizeLines([...(existing.trackerRoots ?? []), ...trackerRoots], { stripTrailingSlash: true });
      if (nextRoots.length) existing.trackerRoots = nextRoots;
      else delete existing.trackerRoots;
    }
    if (hasDirs) {
      const nextDirs = isEdit ? parsedDirs : mergeProjectDirs(existing.dirs, parsedDirs);
      if (Object.keys(nextDirs).length) existing.dirs = nextDirs;
      else delete existing.dirs;
    }
    if (hasAllowedLinks) {
      if (allowedLinks.length) existing.allowedLinks = allowedLinks;
      else delete existing.allowedLinks;
    }
    return existing;
  }

  const created = {
    id: randomUUID(),
    root,
    name: (typeof input.name === 'string' && input.name.trim()) || path.basename(root),
    documents,
    ...(trackerRoots.length ? { trackerRoots } : {}),
    ...(parsedDirs && Object.keys(parsedDirs).length ? { dirs: parsedDirs } : {}),
    ...(allowedLinks.length ? { allowedLinks } : {}),
  };
  config.projects.push(created);
  return created;
}

/**
 * Reorder registered projects by an ordered list of ids. Unknown or repeated
 * ids are ignored, and projects missing from `ids` keep their existing relative
 * order at the end so a stale client order can never drop or duplicate a
 * registration. Project entries themselves are returned untouched.
 */
export function reorderProjects(projects, ids) {
  const list = Array.isArray(projects) ? projects : [];
  const byId = new Map();
  for (const item of list) {
    if (item && typeof item.id === 'string' && !byId.has(item.id)) byId.set(item.id, item);
  }
  const used = new Set();
  const ordered = [];
  for (const rawId of Array.isArray(ids) ? ids : []) {
    if (typeof rawId !== 'string' || !rawId || used.has(rawId) || !byId.has(rawId)) continue;
    used.add(rawId);
    ordered.push(byId.get(rawId));
  }
  for (const item of list) {
    if (!item || typeof item.id !== 'string' || !used.has(item.id)) ordered.push(item);
  }
  return ordered;
}

/**
 * Mark one ticket in progress in the workbench-local overlay. The ticket is
 * looked up in a fresh scan of its registered project: an unregistered
 * project, an unreadable project, a missing ticket and a settled ticket
 * (completed or cancelled) are each refused, so nothing is recorded that the
 * next snapshot would clear again. Nothing is written into the project.
 * Returns the recorded state.
 */
async function markTicketInProgress(overlayPath, config, input, locale) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(t('backend.errors.invalidPayload', undefined, locale));
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
  const ticketPath = typeof input.path === 'string' ? normalizeTicketPath(input.path) : null;
  if (!projectId || !ticketPath) throw new Error(t('backend.errors.ticketTargetRequired', undefined, locale));
  if (input.note !== undefined && typeof input.note !== 'string') throw new Error(t('backend.errors.ticketNoteInvalid', undefined, locale));
  if (input.state !== undefined && typeof input.state !== 'string') throw new Error(t('backend.errors.invalidPayload', undefined, locale));
  const project = config.projects.find(item => item.id === projectId);
  if (!project) throw new Error(t('backend.errors.projectNotFound', undefined, locale));
  const catalog = await projectCatalog(project);
  if (catalog.error) throw new Error(catalog.error);
  const issue = findTicket(catalog, ticketPath);
  if (!issue) throw new Error(t('backend.errors.ticketNotFound', undefined, locale));
  if (issue.complete || issue.cancelled) throw new Error(t('backend.errors.ticketSettled', undefined, locale));
  const note = input.note === undefined ? undefined : sanitizeTicketNote(input.note);
  const hasCustomCatalog = Array.isArray(config.workStates) && config.workStates.length > 0;
  const workStates = hasCustomCatalog ? sanitizeWorkStates(config.workStates, locale) : null;
  const requestedState = input.state !== undefined ? sanitizeWorkStateId(input.state) : '';
  if (input.state !== undefined && !requestedState) throw new Error(t('backend.errors.invalidPayload', undefined, locale));
  let state;
  let label;
  let tone;
  if (requestedState) {
    state = requestedState;
    const resolved = resolveWorkState(requestedState, workStates, null, locale);
    if (requestedState !== TICKET_IN_PROGRESS || hasCustomCatalog) {
      label = resolved.label;
      tone = resolved.tone;
    }
  } else if (hasCustomCatalog) {
    const first = workStates[0];
    if (first && first.id !== TICKET_IN_PROGRESS) {
      state = first.id;
      label = first.label;
      tone = first.tone;
    }
  }
  const store = await updateTicketOverlay(overlayPath, current =>
    setTicketInProgress(current, { projectId, path: ticketPath, state, label, tone, note }));
  const record = ticketRecord(store, { projectId, path: ticketPath });
  return record ? ticketWorkState(record) : null;
}

function handoffKey(file) {
  const resolved = path.resolve(String(file ?? ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function projectForPath(file, projects) {
  for (const project of projects ?? []) {
    if (!project?.root) continue;
    const root = path.resolve(project.root);
    if (within(root, path.resolve(file))) return project.name || path.basename(root);
  }
  return null;
}

function handoffStamp(entry) {
  const mtime = Number(entry?.mtimeMs ?? 0);
  if (mtime > 0) return mtime;
  const parsed = Date.parse(String(entry?.date ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function handoffOrder(a, b) {
  const stampA = handoffStamp(a);
  const stampB = handoffStamp(b);
  if (stampA !== stampB) return stampB - stampA;
  const dateA = String(a.date ?? '');
  const dateB = String(b.date ?? '');
  if (dateA !== dateB) return dateB.localeCompare(dateA);
  return String(a.title ?? '').localeCompare(String(b.title ?? ''), 'zh-Hans-CN');
}

function sortHandoffs(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.project ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  for (const list of groups.values()) list.sort(handoffOrder);
  return [...groups.entries()]
    .sort(([keyA, listA], [keyB, listB]) => {
      if (Boolean(keyA) !== Boolean(keyB)) return keyA ? -1 : 1;
      const stampA = handoffStamp(listA[0]);
      const stampB = handoffStamp(listB[0]);
      if (stampA !== stampB) return stampB - stampA;
      return String(keyA).localeCompare(String(keyB), 'zh-Hans-CN');
    })
    .flatMap(([, list]) => list);
}

async function getHandoffs(config, handoffDir) {
  const manual = await Promise.all((config.handoffs ?? []).map(async record => {
    const file = String(record.file ?? '');
    let title = path.basename(file);
    let exists = false;
    let mtimeMs = 0;
    let project = null;
    try {
      const content = await readMarkdown(file);
      title = heading(content, title);
      const stat = await fs.stat(file);
      mtimeMs = Number(stat.mtimeMs ?? 0);
      exists = true;
      project = projectForPath(file, config.projects);
    } catch {}
    return { ...record, source: 'manual', title, exists, project, date: null, mtimeMs };
  }));

  let discovered = [];
  try {
    discovered = await discoverTempHandoffs({ dir: handoffDir, projects: config.projects ?? [] });
  } catch {}

  const manualByKey = new Map(manual.map(item => [handoffKey(item.file), item]));
  const merged = [];
  for (const entry of discovered) {
    const registered = manualByKey.get(handoffKey(entry.file));
    merged.push(registered ? { ...entry, registeredId: registered.id } : entry);
    if (registered) manualByKey.delete(handoffKey(entry.file));
  }
  for (const leftover of manualByKey.values()) merged.push(leftover);
  return sortHandoffs(merged);
}

const assets = {
  '/unread.mjs': ['unread.mjs', 'text/javascript'],
  '/': ['index.html', 'text/html'],
  '/actions.mjs': ['actions.mjs', 'text/javascript'],
  '/app.js': ['app.js', 'text/javascript'],
  '/capability-map.mjs': ['capability-map.mjs', 'text/javascript'],
  '/context-menu.mjs': ['context-menu.mjs', 'text/javascript'],
  '/doc-tree.mjs': ['doc-tree.mjs', 'text/javascript'],
  '/dock.mjs': ['dock.mjs', 'text/javascript'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/graph.mjs': ['graph.mjs', 'text/javascript'],
  '/i18n.mjs': ['i18n.mjs', 'text/javascript'],
  '/icons.mjs': ['icons.mjs', 'text/javascript'],
  '/locales/en.mjs': ['locales/en.mjs', 'text/javascript'],
  '/locales/zh-CN.mjs': ['locales/zh-CN.mjs', 'text/javascript'],
  '/overlays.mjs': ['overlays.mjs', 'text/javascript'],
  '/search.mjs': ['search.mjs', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/update-dialog.mjs': ['update-dialog.mjs', 'text/javascript'],
};

function parseJsonBody(contentType, rawBody, locale) {
  if (!String(contentType ?? '').startsWith('application/json')) throw new Error(t('backend.errors.jsonRequired', undefined, locale));
  const text = String(rawBody ?? '');
  if (text.length > 32768) throw new Error(t('backend.errors.bodyTooLarge', undefined, locale));
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(t('backend.errors.invalidJson', undefined, locale));
  }
}

/**
 * Create a transport-agnostic request handler shared by the HTTP server and the desktop protocol.
 * The handler receives { method, pathname, searchParams, contentType, rawBody, acceptLanguage } and returns
 * { status, headers, body } without touching Node's request/response objects.
 * `ticketOverlayPath` names the workbench-local in-progress overlay file; by default it sits next to the config.
 */
export function createRouter({
  configPath,
  appRoot = moduleRoot,
  skillRoot,
  envSkillRoot = process.env.MATT_DECK_SKILLS,
  homeDir = os.homedir(),
  existsSyncImpl,
  defaultProjectsEnv = process.env.MATT_DECK_DEFAULT_PROJECTS,
  assetRoot = defaultAssetRoot,
  handoffDir = os.tmpdir(),
  demoRoot,
  ticketOverlayPath,
  localOverlaysDir,
  upstreamClient,
  checkAppUpdate,
  fetchImpl = (...args) => fetch(...args),
  getDefaultLocale,
  onCatalog,
} = {}) {
  if (!configPath) throw new Error('createRouter requires configPath');
  const configOptions = { configPath, appRoot, defaultProjectsEnv };
  const overlayPath = ticketOverlayPath ?? path.join(path.dirname(configPath), 'ticket-overlay.json');
  const resolvedLocalOverlaysDir = localOverlaysDir ?? path.join(path.dirname(configPath), 'overlays');
  const resolvedDemoRoot = demoProjectDir({ configPath, demoRoot });
  const fallbackLocale = () => typeof getDefaultLocale === 'function' ? getDefaultLocale() : getDefaultLocale;
  const getUpstreamSnapshot = upstreamClient ?? createUpstreamClient();

  function detectSafeLocale() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().locale || getLocale();
    } catch {
      return getLocale();
    }
  }

  function requestLocale(bodyLocale, acceptLanguage) {
    const headerLocale = localeFromAcceptLanguage(acceptLanguage);
    return resolveLocale({ preferred: bodyLocale, systemLocale: headerLocale || fallbackLocale() || detectSafeLocale() });
  }

  function upstreamErrorMessage(snapshotResult, locale) {
    if (snapshotResult?.errorInfo) return formatGitHubHttpError(snapshotResult.errorInfo, locale);
    return snapshotResult?.error || t('backend.upstream.unreachable', undefined, locale);
  }

  function effectiveSkillRoot(config) {
    if (typeof skillRoot === 'string' && skillRoot.trim()) {
      return { root: skillRoot, source: 'configured' };
    }
    return resolveSkillRoot({
      envSkillRoot,
      configuredSkillRoot: config?.skillRoot ?? '',
      homeDir,
      existsSyncImpl,
    });
  }

  const respond = (status, body, headers = {}) => ({
    status,
    headers: { ...securityHeaders, ...headers },
    body,
  });
  const json = (status, value) => respond(status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' });

  return async function route({ method = 'GET', pathname = '/', searchParams = new URLSearchParams(), contentType = '', rawBody = '', acceptLanguage = '' } = {}) {
    let reqLocale = requestLocale(undefined, acceptLanguage);
    try {
      if (method === 'GET' && pathname === '/api/deck') {
        const config = await readConfig(configOptions);
        const [projects, handoffs] = await Promise.all([Promise.all(config.projects.map(projectCatalog)), getHandoffs(config, handoffDir)]);
        onCatalog?.(projects);
        // Every snapshot reconciles the workbench-local overlay with what it
        // found: records of finished, deleted or unregistered tickets are
        // cleared here. An unreadable overlay never blocks browsing.
        try {
          attachTicketOverlay(projects, await updateTicketOverlay(overlayPath, store =>
            pruneTicketOverlay(store, { registrations: config.projects, projects })));
        } catch {}
        const hasCustomWorkStates = Array.isArray(config.workStates) && config.workStates.length > 0;
        const workStates = hasCustomWorkStates
          ? sanitizeWorkStates(config.workStates, reqLocale)
          : defaultWorkStates(reqLocale);
        const localOverlaysByProject = new Map();
        await Promise.all(projects.map(async project => {
          if (!project || project.error) return;
          try {
            const loaded = await readLocalCustomOverlays(resolvedLocalOverlaysDir, project.id, project.features);
            if (loaded) localOverlaysByProject.set(project.id, loaded);
          } catch {}
        }));
        attachUnifiedTicketOverlays(projects, {
          locale: reqLocale,
          workStates: hasCustomWorkStates ? workStates : null,
          localOverlaysByProject,
        });
        for (const project of projects) for (const feature of project.features) {
          const contextFor = file => ({ project: project.id, file, root: project.root, allowedLinks: project.allowedLinks ?? null });
          for (const section of feature.mapSections) section.html = (await renderMarkdown(section.body, contextFor(feature.map.path), reqLocale)).html;
          for (const decision of feature.decisions) decision.html = (await renderMarkdown(decision.body, contextFor(decision.path), reqLocale)).html;
          for (const section of feature.spec?.sections ?? []) section.html = (await renderMarkdown(section.body, contextFor(feature.spec.path), reqLocale)).html;
        }
        return json(200, { projects, handoffs, version: appVersion, workStates });
      }
      if (method === 'GET' && pathname === '/api/project-docs') {
        const config = await readConfig(configOptions);
        const id = searchParams.get('project');
        const project = config.projects.find(item => item.id === id);
        if (!project) return json(404, { error: t('backend.errors.projectNotFound', undefined, reqLocale) });
        const rawIncludeText = searchParams.get('includeText');
        const includeText = rawIncludeText === '1' || rawIncludeText === 'true';
        return json(200, await listProjectDocuments(project, { includeText }));
      }
      if (method === 'GET' && pathname === '/api/project-knowledge') {
        const config = await readConfig(configOptions);
        const id = searchParams.get('project');
        const project = config.projects.find(item => item.id === id);
        if (!project) return json(404, { error: t('backend.errors.projectNotFound', undefined, reqLocale) });
        return json(200, await listProjectKnowledge(project));
      }
      if (method === 'GET' && pathname === '/api/doc') {
        const config = await readConfig(configOptions);
        const id = searchParams.get('project');
        const relative = searchParams.get('file');
        let file;
        let project = null;
        if (id === 'handoff') {
          file = (config.handoffs ?? []).find(item => item.id === relative)?.file;
          if (!file) {
            const candidate = tempHandoffPathFromId(relative, { dir: handoffDir });
            if (candidate && await isTempHandoffFile(candidate, { dir: handoffDir })) file = await fs.realpath(candidate);
          }
        } else {
          project = config.projects.find(item => item.id === id);
          if (project && relative) file = await fileInside(project.root, relative, { allowText: true, allowedLinks: project.allowedLinks });
        }
        if (!file) return json(404, { error: t('backend.errors.docNotFound', undefined, reqLocale) });
        const content = await readTextDocument(file);
        const isMarkdown = /\.md$/i.test(file);
        if (!isMarkdown) {
          return json(200, {
            title: path.basename(file),
            file,
            html: renderPlainText(content),
            isPlainText: true,
            toc: [],
          });
        }
        const isHandoff = id === 'handoff';
        const { html, toc } = await renderMarkdown(content, {
          project: isHandoff ? null : id,
          file: isHandoff ? relative : slash(relative),
          root: isHandoff ? null : (project?.root ?? null),
          allowedLinks: isHandoff ? null : (project?.allowedLinks ?? null),
        }, reqLocale);
        return json(200, {
          title: isHandoff ? handoffTitle(content, path.basename(file)) : heading(content, path.basename(file)),
          file,
          html,
          toc,
        });
      }
      if (method === 'GET' && pathname === '/api/skills') {
        const upstreamResult = await getUpstreamSnapshot({ refresh: searchParams.get('refresh') === '1' });
        const upstream = upstreamResult.ok
          ? { skills: upstreamResult.skills }
          : upstreamResult.cache;
        const config = await readConfig(configOptions);
        const resolvedSkillRoot = effectiveSkillRoot(config);
        const lock = await readSkillLock(resolvedSkillRoot.root);
        const skills = await skillCatalog({ skillRoot: resolvedSkillRoot.root, upstream, lock, locale: reqLocale });
        // Baselines written before the local-snapshot semantics (kind 'local')
        // compared against upstream shas and mislabelled stale copies; treat
        // them as absent so re-recording is one visible click away.
        const storedBaseline = config.skillBaseline ?? null;
        const baseline = storedBaseline && storedBaseline.kind === 'local' ? storedBaseline : null;
        attachSkillStates(skills, upstreamResult, baseline);
        const upstreamInfo = upstreamSummary(upstreamResult, baseline);
        if (!upstreamInfo.reachable) upstreamInfo.error = upstreamErrorMessage(upstreamResult, reqLocale);
        return json(200, {
          skills,
          upstream: upstreamInfo,
          skillRoot: resolvedSkillRoot.root,
          skillRootSource: resolvedSkillRoot.source,
          isStandardGlobalRoot: isStandardGlobalSkillRoot(resolvedSkillRoot.root, homeDir),
          standardGlobalRoot: standardGlobalSkillRoot(homeDir),
          lockInfo: {
            exists: lock.exists,
            hasSelectedAgents: lock.lastSelectedAgents.length > 0,
            selectedAgentCount: lock.lastSelectedAgents.length,
          },
        });
      }
      if (method === 'PUT' && pathname === '/api/settings/skill-root') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        if (!input || typeof input !== 'object' || typeof input.skillRoot !== 'string') {
          throw new Error(t('backend.errors.skillRootRequired', undefined, reqLocale));
        }
        const raw = input.skillRoot.trim();
        let configured = '';
        if (raw) {
          if (!path.isAbsolute(raw)) throw new Error(t('backend.errors.skillRootAbsolute', undefined, reqLocale));
          let canonical;
          try {
            canonical = await fs.realpath(raw);
          } catch (error) {
            if (error.code === 'ENOENT') throw new Error(t('backend.errors.skillRootMissing', undefined, reqLocale));
            throw error;
          }
          if (!(await fs.stat(canonical)).isDirectory()) throw new Error(t('backend.errors.skillRootNotDirectory', undefined, reqLocale));
          configured = slash(canonical);
        }
        await changeConfig(config => {
          if (configured) config.skillRoot = configured;
          else delete config.skillRoot;
        }, configOptions);
        const resolvedSkillRoot = effectiveSkillRoot(await readConfig(configOptions));
        return json(200, {
          ok: true,
          skillRoot: resolvedSkillRoot.root,
          skillRootSource: resolvedSkillRoot.source,
        });
      }
      if (method === 'GET' && pathname === '/api/app-update') {
        const checker = checkAppUpdate ?? (opts => checkLatestRelease({ ...opts, fetchImpl }));
        const result = await checker({
          currentVersion: appVersion,
          platform: process.platform,
          arch: process.arch,
          locale: reqLocale,
        });
        if (!result?.ok) {
          return json(502, {
            ok: false,
            mode: 'browser',
            error: result?.error || t('backend.upstream.unreachable', undefined, reqLocale),
            currentVersion: result?.currentVersion ?? appVersion,
            releaseUrl: result?.releaseUrl ?? 'https://github.com/lujian101/matt-deck/releases',
            checkedAt: result?.checkedAt ?? new Date().toISOString(),
          });
        }
        return json(200, {
          ok: true,
          mode: 'browser',
          currentVersion: result.currentVersion ?? appVersion,
          latestVersion: result.latestVersion ?? null,
          tagName: result.tagName ?? null,
          releaseName: result.releaseName ?? null,
          publishedAt: result.publishedAt ?? null,
          releaseUrl: result.releaseUrl,
          updateAvailable: Boolean(result.updateAvailable),
          notesHtml: result.notesHtml ?? '',
          asset: result.asset ?? null,
          checkedAt: result.checkedAt ?? new Date().toISOString(),
        });
      }
      if (method === 'GET' && pathname === '/api/skills/upstream-info') {
        // On-demand upstream SKILL.md fetch for roster entries missing a
        // local copy, so the card can show the real description before the
        // maintainer decides whether to install. Read-only: serves parsed
        // frontmatter only, never touches registered project files.
        const id = searchParams.get('id') || '';
        const snapshot = await getUpstreamSnapshot({});
        if (!snapshot.ok) return json(502, { error: upstreamErrorMessage(snapshot, reqLocale) });
        const entry = (snapshot.skills ?? []).find(item => item.id === id);
        if (!entry) return json(404, { error: t('backend.upstream.skillNotFound', undefined, reqLocale) });
        try {
          const markdown = await fetchUpstreamSkillMarkdown(entry.skillPath, fetchImpl, { locale: reqLocale });
          const meta = parseSkillFrontmatter(markdown);
          return json(200, {
            id: entry.id,
            skillPath: entry.skillPath,
            name: meta.name ?? null,
            description: meta.description ?? null,
            version: meta.version ?? null,
            userInvoked: meta.userInvoked === true,
            argumentHint: meta.argumentHint ?? null,
          });
        } catch (error) {
          return json(502, { error: t('backend.upstream.fetchFailed', { error: error.message }, reqLocale) });
        }
      }
      if (method === 'POST' && pathname === '/api/skills/baseline') {
        // Records the *local* comparison shas of installed skills as the sync
        // baseline (plus the observed upstream commit for display). Three-way
        // states then mean: unchanged-since-baseline + upstream moved → update
        // available; changed-since-baseline → locally modified. Recording
        // upstream shas instead would label every stale-but-untouched copy as
        // "locally modified". app-config write channel only, served exclusively
        // on loopback / the desktop protocol, never touching registered
        // project files.
        const snapshot = await getUpstreamSnapshot({});
        if (!snapshot.ok) return json(502, { ok: false, error: upstreamErrorMessage(snapshot, reqLocale) });
        let targetIds = null;
        if (String(rawBody ?? '').trim()) {
          const input = parseJsonBody(contentType, rawBody, reqLocale);
          if (input && typeof input === 'object' && Array.isArray(input.ids) && input.ids.length) {
            const cleaned = input.ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim());
            if (cleaned.length) targetIds = new Set(cleaned);
          }
        }
        const resolvedSkillRoot = effectiveSkillRoot(await readConfig(configOptions));
        const catalog = await skillCatalog({ skillRoot: resolvedSkillRoot.root, upstream: { skills: snapshot.skills }, locale: reqLocale });
        const recordedAt = new Date().toISOString();
        const localShas = {};
        for (const item of catalog) {
          if (item.presence === 'installed' && item.sha) localShas[item.id] = item.sha;
        }
        await changeConfig(config => {
          const existing = config.skillBaseline && config.skillBaseline.kind === 'local' && config.skillBaseline.skills && typeof config.skillBaseline.skills === 'object'
            ? config.skillBaseline.skills
            : {};
          const nextSkills = targetIds ? { ...existing } : localShas;
          if (targetIds) {
            for (const id of targetIds) {
              if (Object.prototype.hasOwnProperty.call(localShas, id)) nextSkills[id] = localShas[id];
            }
          }
          config.skillBaseline = {
            kind: 'local',
            recordedAt,
            commit: snapshot.commit ?? null,
            skills: nextSkills,
          };
        }, configOptions);
        return json(200, { ok: true, recordedAt, commit: snapshot.commit ?? null });
      }
      if (method === 'POST' && pathname === '/api/projects') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        await changeConfig(config => upsertProject(config, input, { locale: reqLocale }), configOptions);
        return json(201, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/projects/reorder') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.ids)
            || input.ids.some(id => typeof id !== 'string' || !id.trim())) {
          throw new Error(t('backend.errors.invalidPayload', undefined, reqLocale));
        }
        await changeConfig(config => {
          config.projects = reorderProjects(config.projects, input.ids);
        }, configOptions);
        return json(200, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/projects/demo') {
        // Materialize in the app data directory, never inside a registered
        // project or the repository checkout, then register it like any other
        // project. Repeated calls reuse the same directory and registration;
        // switching locale regenerates the demo tree in the new language.
        const input = String(rawBody ?? '').trim() ? parseJsonBody(contentType, rawBody, reqLocale) : {};
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        const root = await materializeDemoProject(resolvedDemoRoot, { locale: reqLocale });
        let project;
        await changeConfig(async config => {
          project = await upsertProject(config, { name: demoProjectName(reqLocale), root }, { locale: reqLocale });
        }, configOptions);
        return json(200, { ok: true, project });
      }
      if (method === 'POST' && pathname === '/api/handoffs') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        await changeConfig(async config => {
          const candidate = String(input.file ?? '').trim();
          if (!path.isAbsolute(candidate) || !/\.md$/i.test(candidate)) throw new Error(t('backend.errors.markdownAbsoluteRequired', undefined, reqLocale));
          const file = await fs.realpath(candidate);
          await readMarkdown(file);
          if (!config.handoffs.some(item => item.file === file)) {
            config.handoffs.push({ id: randomUUID(), file, registered: new Date().toISOString() });
          }
        }, configOptions);
        return json(201, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/handoffs/delete') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        const id = String(input.id ?? '').trim();
        const candidate = id
          ? tempHandoffPathFromId(id, { dir: handoffDir })
          : String(input.file ?? '').trim();
        if (!candidate) throw new Error(t('backend.errors.handoffTempOnly', undefined, reqLocale));
        let stat;
        try {
          stat = await fs.stat(candidate);
        } catch (error) {
          if (error.code === 'ENOENT') return json(200, { ok: true });
          throw error;
        }
        if (!stat.isFile() || !(await isTempHandoffFile(candidate, { dir: handoffDir }))) {
          throw new Error(t('backend.errors.handoffTempOnly', undefined, reqLocale));
        }
        try {
          await fs.rm(candidate, { force: true });
        } catch (error) {
          throw new Error(error.code === 'EPERM' || error.code === 'EBUSY'
            ? t('backend.errors.handoffDeleteFailed', undefined, reqLocale)
            : error.message);
        }
        return json(200, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/remove') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        const list = input.kind === 'project' ? 'projects' : input.kind === 'handoff' ? 'handoffs' : null;
        if (!list) throw new Error(t('backend.errors.unknownRegistration', undefined, reqLocale));
        await changeConfig(config => { config[list] = config[list].filter(item => item.id !== input.id); }, configOptions);
        return json(200, { ok: true });
      }
      // Workbench-local ticket state: both routes touch only the overlay file,
      // never a registered project.
      if (method === 'PUT' && pathname === '/api/ticket-in-progress') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        const config = await readConfig(configOptions);
        const record = await markTicketInProgress(overlayPath, config, input, reqLocale);
        return json(200, { ok: true, inProgress: record });
      }
      if (method === 'PUT' && pathname === '/api/work-states') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          throw new Error(t('backend.errors.invalidPayload', undefined, reqLocale));
        }
        if (input.reset === true) {
          await changeConfig(config => { delete config.workStates; }, configOptions);
          return json(200, { ok: true, workStates: defaultWorkStates(reqLocale) });
        }
        if (!Array.isArray(input.workStates) || !input.workStates.length) {
          throw new Error(t('backend.errors.invalidPayload', undefined, reqLocale));
        }
        const cleaned = sanitizeWorkStates(input.workStates, reqLocale);
        await changeConfig(config => { config.workStates = cleaned; }, configOptions);
        return json(200, { ok: true, workStates: cleaned });
      }
      if (method === 'POST' && pathname === '/api/ticket-in-progress/clear') {
        const input = parseJsonBody(contentType, rawBody, reqLocale);
        reqLocale = requestLocale(input?.locale, acceptLanguage);
        const projectId = input && typeof input.projectId === 'string' ? input.projectId.trim() : '';
        const ticketPath = input && typeof input.path === 'string' ? normalizeTicketPath(input.path) : null;
        if (!projectId || !ticketPath) throw new Error(t('backend.errors.ticketTargetRequired', undefined, reqLocale));
        await updateTicketOverlay(overlayPath, store => clearTicketInProgress(store, { projectId, path: ticketPath }));
        return json(200, { ok: true });
      }
      if (method === 'GET' && assets[pathname]) {
        const [file, type] = assets[pathname];
        return respond(200, await fs.readFile(path.join(assetRoot, file), 'utf8'), { 'Content-Type': type + '; charset=utf-8' });
      }
      return json(404, { error: t('backend.errors.pageNotFound', undefined, reqLocale) });
    } catch (error) {
      return json(400, { error: localizeBackendError(error, reqLocale) });
    }
  };
}
