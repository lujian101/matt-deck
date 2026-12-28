import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAbsoluteInputPath, slash } from './catalog.mjs';
import { t } from './public/i18n.mjs';

/**
 * Workbench-local work-state overlay of tickets.
 *
 * The overlay is the light layer the workbench keeps about the tickets it
 * shows: which work state a ticket currently carries (default "in progress",
 * plus optional user-defined local work states) and, optionally, one line of
 * note. It lives in a small JSON file inside the workbench's own data
 * directory (desktop: next to `deck.json`; browser mode: next to
 * `deck.local.json`) and is never written into a registered project. A ticket
 * is addressed by its project registration id plus its project-relative path;
 * on Windows the path compares the way the catalog's path index compares it.
 *
 * File shape:
 *   { version: 1, projects: { <projectId>: { <path key>: record } } }
 * Record shape:
 *   { state: 'in-progress', note: '', updatedAt: '<ISO>', source: 'manual', path: '<relative path>', label?: '<snapshot>', tone?: '<tone>' }
 */

export const TICKET_OVERLAY_VERSION = 1;
export const TICKET_IN_PROGRESS = 'in-progress';
export const TICKET_NOTE_MAX_LENGTH = 200;
export const TICKET_OVERLAY_SOURCES = Object.freeze(['manual', 'external']);
export const MAX_WORK_STATES = 6;
export const WORK_STATE_LABEL_MAX_LENGTH = 32;
export const WORK_STATE_TONES = Object.freeze(['accent', 'info', 'warn', 'danger', 'neutral']);

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const serialize = store => JSON.stringify(store);

export function sanitizeWorkStateLabel(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/[\x00-\x1F\x7F]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  return chars.length > WORK_STATE_LABEL_MAX_LENGTH
    ? chars.slice(0, WORK_STATE_LABEL_MAX_LENGTH).join('').trimEnd()
    : clean;
}

export function sanitizeWorkStateTone(raw, fallback = 'accent') {
  return typeof raw === 'string' && WORK_STATE_TONES.includes(raw) ? raw : fallback;
}

export function sanitizeWorkStateId(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!cleaned || cleaned === '__proto__' || cleaned === 'constructor' || cleaned === 'prototype') return '';
  return cleaned;
}

/**
 * Default out-of-the-box local work state list: only "In progress", keeping
 * first-run UX identical and one-click fast.
 */
export function defaultWorkStates(locale = 'zh-CN') {
  return [{
    id: TICKET_IN_PROGRESS,
    label: t('ticketInProgress.badge', undefined, locale),
    tone: 'accent',
  }];
}

/**
 * Normalize a user-managed list of global local work states (1..6 unique items).
 * Falls back to the built-in default when input is empty or invalid.
 */
export function sanitizeWorkStates(raw, locale = 'zh-CN') {
  if (!Array.isArray(raw) || !raw.length) return defaultWorkStates(locale);
  const seen = new Set();
  const list = [];
  let seq = 1;
  for (const item of raw) {
    if (list.length >= MAX_WORK_STATES) break;
    if (!isRecord(item)) continue;
    const label = sanitizeWorkStateLabel(item.label);
    if (!label) continue;
    let id = sanitizeWorkStateId(item.id);
    if (!id) {
      while (seen.has('state-' + seq)) seq += 1;
      id = 'state-' + seq;
      seq += 1;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    list.push({
      id,
      label,
      tone: sanitizeWorkStateTone(item.tone, id === TICKET_IN_PROGRESS ? 'accent' : 'info'),
    });
  }
  return list.length ? list : defaultWorkStates(locale);
}

/**
 * Resolve display metadata for a ticket's stored work state against the active
 * global state catalog. When a previously used custom state has been deleted
 * from settings, keep its recorded label in a neutral fallback tone so the
 * user's note is never lost and can be reassigned or cleared.
 */
export function resolveWorkState(stateId, workStates = null, fallbackRecord = null, locale = 'zh-CN') {
  const catalog = Array.isArray(workStates) && workStates.length ? workStates : defaultWorkStates(locale);
  const id = sanitizeWorkStateId(stateId) || TICKET_IN_PROGRESS;
  const matched = catalog.find(item => item?.id === id);
  if (matched) {
    return {
      id: matched.id,
      label: sanitizeWorkStateLabel(matched.label) || t('ticketInProgress.badge', undefined, locale),
      tone: sanitizeWorkStateTone(matched.tone, 'accent'),
      deleted: false,
    };
  }
  if (id === TICKET_IN_PROGRESS && !Array.isArray(workStates)) {
    return {
      id: TICKET_IN_PROGRESS,
      label: t('ticketInProgress.badge', undefined, locale),
      tone: 'accent',
      deleted: false,
    };
  }
  const fallbackLabel = sanitizeWorkStateLabel(fallbackRecord?.label)
    || (id === TICKET_IN_PROGRESS ? t('ticketInProgress.badge', undefined, locale) : id);
  return {
    id,
    label: fallbackLabel,
    tone: 'neutral',
    deleted: true,
  };
}

// Tickets compare the way the catalog's path index compares them: on Windows
// `Issues/01.md` and `issues/01.md` are one ticket, elsewhere they are two.
export const ticketPathKey = value => (process.platform === 'win32' ? value.toLowerCase() : value);

/**
 * Project-relative ticket path in slash form, or null when empty, absolute or
 * climbing out of the project.
 */
export function normalizeTicketPath(raw) {
  const value = slash(String(raw ?? '').trim());
  if (!value || isAbsoluteInputPath(value)) return null;
  const normalized = path.posix.normalize(value).replace(/^\.\//, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) return null;
  return normalized;
}

/**
 * One line of plain text: line breaks and tabs fold into single spaces, both
 * ends are trimmed and the length is capped without splitting a character.
 * Null for anything that is not a string.
 */
export function sanitizeTicketNote(raw) {
  if (typeof raw !== 'string') return null;
  const single = raw.replace(/[\t\r\n\u2028\u2029]+/g, ' ').trim();
  const characters = Array.from(single);
  return characters.length > TICKET_NOTE_MAX_LENGTH
    ? characters.slice(0, TICKET_NOTE_MAX_LENGTH).join('').trimEnd()
    : single;
}

export function emptyTicketOverlay() {
  return { version: TICKET_OVERLAY_VERSION, projects: {} };
}

/**
 * Lenient read of a stored overlay. Unusable content degrades to less state,
 * never to an error: an unrecognised file is an empty overlay, a malformed
 * entry is dropped and the usable fields of a partly malformed entry are kept.
 */
export function parseTicketOverlay(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw ?? ''));
  } catch {
    return emptyTicketOverlay();
  }
  if (!isRecord(parsed) || parsed.version !== TICKET_OVERLAY_VERSION) return emptyTicketOverlay();
  const store = emptyTicketOverlay();
  for (const [projectId, tickets] of Object.entries(isRecord(parsed.projects) ? parsed.projects : {})) {
    if (!projectId || projectId === '__proto__' || !isRecord(tickets)) continue;
    for (const [key, record] of Object.entries(tickets)) {
      if (!key || !isRecord(record) || typeof record.state !== 'string' || !record.state) continue;
      const ticketPath = normalizeTicketPath(typeof record.path === 'string' && record.path ? record.path : key);
      if (!ticketPath) continue;
      const snapshotLabel = sanitizeWorkStateLabel(record.label);
      const snapshotTone = typeof record.tone === 'string' && WORK_STATE_TONES.includes(record.tone) ? record.tone : '';
      (store.projects[projectId] ??= {})[ticketPathKey(ticketPath)] = {
        state: record.state,
        note: sanitizeTicketNote(record.note) ?? '',
        updatedAt: typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : '',
        source: TICKET_OVERLAY_SOURCES.includes(record.source) ? record.source : 'manual',
        path: ticketPath,
        ...(snapshotLabel ? { label: snapshotLabel } : {}),
        ...(snapshotTone ? { tone: snapshotTone } : {}),
      };
    }
  }
  return store;
}

// A missing file is a first run (empty overlay); any other read failure is
// reported, so a file that is merely busy right now is never overwritten with
// a store that knows nothing about it.
async function loadTicketOverlay(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyTicketOverlay();
    throw error;
  }
  return parseTicketOverlay(raw);
}

export async function writeTicketOverlay(filePath, store) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = filePath + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(store, null, 2) + '\n', 'utf8');
    await fs.rename(temp, filePath);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

const pendingUpdates = new Map();

/**
 * Run one read-modify-write cycle on the overlay file and return the next
 * store. Cycles on the same file queue up, so a refresh pruning stale records
 * never races a mark or a clear; the file is written only when its content
 * would change.
 */
export function updateTicketOverlay(filePath, mutate) {
  const previous = pendingUpdates.get(filePath) ?? Promise.resolve();
  const operation = previous.then(async () => {
    const store = await loadTicketOverlay(filePath);
    const next = await mutate(store);
    if (serialize(next) === serialize(store)) return next;
    await writeTicketOverlay(filePath, next);
    return next;
  });
  pendingUpdates.set(filePath, operation.catch(() => {}));
  return operation;
}

function* ticketsOf(project) {
  for (const feature of project?.features ?? []) yield* feature?.issues ?? [];
}

/** The catalog record of one ticket of a scanned project, by project-relative path. */
export function findTicket(project, ticketPath) {
  const normalized = normalizeTicketPath(ticketPath);
  if (!normalized) return null;
  const key = ticketPathKey(normalized);
  for (const issue of ticketsOf(project)) {
    if (ticketPathKey(issue.path) === key) return issue;
  }
  return null;
}

/** The state a snapshot or an API response exposes for one ticket (the stored record minus its addressing path). */
export const ticketWorkState = ({ state, note, updatedAt, source, label, tone }) => ({
  state,
  note,
  updatedAt,
  source,
  ...(label ? { label } : {}),
  ...(tone ? { tone } : {}),
});

// Only own properties count: a project id or a ticket path that happens to
// spell an inherited member name never reads something that was not stored.
const ticketsOfProject = (store, projectId) =>
  (Object.hasOwn(store.projects, projectId) ? store.projects[projectId] : undefined);

const recordOf = (tickets, path) =>
  (tickets && Object.hasOwn(tickets, ticketPathKey(path)) ? tickets[ticketPathKey(path)] : undefined);

/** The stored record of one ticket, or undefined when the ticket has none. */
export const ticketRecord = (store, { projectId, path }) => recordOf(ticketsOfProject(store, projectId), path);

/** Record a ticket's local work state. An update that names no note keeps the note already recorded. */
export function setTicketInProgress(store, {
  projectId,
  path,
  state,
  label,
  tone,
  note,
  source = 'manual',
  now = () => new Date().toISOString(),
}) {
  const key = ticketPathKey(path);
  const tickets = ticketsOfProject(store, projectId) ?? {};
  const previous = recordOf(tickets, path);
  const nextState = sanitizeWorkStateId(state) || previous?.state || TICKET_IN_PROGRESS;
  const cleanLabel = label !== undefined ? sanitizeWorkStateLabel(label) : (nextState === previous?.state ? sanitizeWorkStateLabel(previous?.label) : '');
  const cleanTone = tone !== undefined
    ? (WORK_STATE_TONES.includes(tone) ? tone : '')
    : (nextState === previous?.state && WORK_STATE_TONES.includes(previous?.tone) ? previous.tone : '');
  const record = {
    state: nextState,
    note: note === undefined ? previous?.note ?? '' : note,
    updatedAt: now(),
    source,
    path: previous?.path ?? path,
    ...(cleanLabel ? { label: cleanLabel } : {}),
    ...(cleanTone ? { tone: cleanTone } : {}),
  };
  return { ...store, projects: { ...store.projects, [projectId]: { ...tickets, [key]: record } } };
}

/** Remove the record of one ticket; a ticket without a record leaves the store as it is. */
export function clearTicketInProgress(store, { projectId, path }) {
  const tickets = ticketsOfProject(store, projectId);
  if (!tickets) return store;
  const key = ticketPathKey(path);
  if (!Object.hasOwn(tickets, key)) return store;
  const projects = { ...store.projects };
  const { [key]: removed, ...rest } = tickets;
  if (Object.keys(rest).length) projects[projectId] = rest;
  else delete projects[projectId];
  return { ...store, projects };
}

function withoutProject(store, projectId) {
  const projects = { ...store.projects };
  delete projects[projectId];
  return { ...store, projects };
}

/**
 * Registered directory links of one project whose target does not resolve to a
 * directory right now (a detached drive, a broken link), as project-relative
 * slash paths.
 */
async function unreachableMounts(registration) {
  const unreachable = [];
  for (const raw of Array.isArray(registration.allowedLinks) ? registration.allowedLinks : []) {
    const relative = normalizeTicketPath(raw);
    if (!relative) continue;
    try {
      const real = await fs.realpath(path.resolve(registration.root, relative));
      if (!(await fs.stat(real)).isDirectory()) unreachable.push(relative);
    } catch {
      unreachable.push(relative);
    }
  }
  return unreachable;
}

const belowAny = (ticketPath, prefixes) => {
  const key = ticketPathKey(ticketPath);
  return prefixes.some(prefix => {
    const base = ticketPathKey(prefix);
    return key === base || key.startsWith(base + '/');
  });
};

/**
 * Whether the file of a ticket that this scan did not read is still on disk.
 * A scan can miss a file it cannot open for a moment (a sync client or an
 * editor holding it), which says nothing about the ticket being gone.
 */
async function ticketFilePresent(registration, ticketPath) {
  try {
    return (await fs.stat(path.resolve(registration.root, ticketPath))).isFile();
  } catch {
    return false;
  }
}

/**
 * Drop the overlay records the catalog no longer supports and return the next
 * store:
 *  - the project is no longer registered;
 *  - the ticket completed or was cancelled (待人工验收 and every other open
 *    state stay);
 *  - the project reads fine but the ticket file is gone.
 * Every record of a project that cannot be read right now (unreachable
 * directory, failed scan) is kept, and so is a record below a registered
 * directory link whose target does not resolve now (a detached drive) or
 * whose file still exists although this scan did not read it: only a file
 * that is really gone clears work in progress. `registrations` are the
 * configured project entries, `projects` the catalog snapshots by id.
 */
export async function pruneTicketOverlay(store, { registrations = [], projects = [], isPresent = ticketFilePresent } = {}) {
  const byId = new Map((projects ?? []).filter(Boolean).map(project => [project.id, project]));
  let next = store;
  for (const [projectId, tickets] of Object.entries(store.projects)) {
    const registration = (registrations ?? []).find(item => item?.id === projectId);
    if (!registration) {
      next = withoutProject(next, projectId);
      continue;
    }
    const project = byId.get(projectId);
    if (!project || project.error) continue;
    const found = new Map();
    for (const issue of ticketsOf(project)) found.set(ticketPathKey(issue.path), issue);
    const kept = {};
    let removed = false;
    let unreachable;
    for (const [key, record] of Object.entries(tickets)) {
      const issue = found.get(key);
      if (issue) {
        if (issue.complete || issue.cancelled) removed = true;
        else kept[key] = record;
        continue;
      }
      const ticketPath = record.path ?? key;
      unreachable ??= await unreachableMounts(registration);
      if (belowAny(ticketPath, unreachable) || await isPresent(registration, ticketPath)) kept[key] = record;
      else removed = true;
    }
    if (!removed) continue;
    const projects = { ...next.projects };
    if (Object.keys(kept).length) projects[projectId] = kept;
    else delete projects[projectId];
    next = { ...next, projects };
  }
  return next;
}

/**
 * Attach the recorded work state to the tickets of a catalog snapshot, in
 * place, as `issue.inProgress`. Settled tickets never carry a state.
 */
export function attachTicketOverlay(projects, store) {
  for (const project of projects ?? []) {
    const tickets = ticketsOfProject(store, project.id);
    if (!tickets || project.error) continue;
    for (const issue of ticketsOf(project)) {
      if (issue.complete || issue.cancelled) continue;
      const record = recordOf(tickets, issue.path);
      if (record) issue.inProgress = ticketWorkState(record);
    }
  }
  return projects;
}
