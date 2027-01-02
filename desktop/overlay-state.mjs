import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectCatalog, within } from '../catalog.mjs';
import { getLocale, normalizeLocale, t } from '../public/i18n.mjs';
import { normalizeTicketPath, ticketPathKey } from '../ticket-overlay.mjs';
import {
  CUSTOM_OVERLAY_MAX_BYTES,
  OVERLAY_DIR_NAME,
  OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH,
  serializeTicketsMap,
  resolveWinningDefinitions,
  OVERLAY_RUNTIME_STATE_SUFFIX,
  OVERLAY_STATE_SCHEMA_VERSION,
  OVERLAY_SUBDIR,
  computeOverlayRecordVersion,
  isRuntimeOverlayStateFile,
  isSafeOverlayLayerId,
  matchesAutoClearCondition,
  parseOverlayStateDocument,
  readUserCustomOverlays,
  sanitizeOverlayOptionId,
  sanitizeOverlayText,
} from '../ticket-overlay-protocol.mjs';

const MAX_COMMIT_RETRIES = 3;
const REVISION_RE = /^[a-f0-9]{64}$/;

const queueKey = filePath => {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

const samePath = (left, right) => {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};

async function resolveComparablePath(raw) {
  if (!raw) return '';
  const resolved = path.resolve(raw);
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

async function isDemoProjectRoot(projectRoot, demoRoot) {
  if (!demoRoot || !projectRoot) return false;
  const [projReal, demoReal] = await Promise.all([
    resolveComparablePath(projectRoot),
    resolveComparablePath(demoRoot),
  ]);
  if (!projReal || !demoReal) return false;
  return samePath(projReal, demoReal) || within(demoReal, projReal);
}

/**
 * Verify that `<projectRoot>/.matt-deck/overlays/<layerId>.deck-state.json`
 * stays strictly inside the project's real root with zero symlinks or
 * junctions along `.matt-deck`, `.matt-deck/overlays`, or the state file
 * itself. Never consults or borrows `project.allowedLinks`.
 */
async function verifyProjectOverlayTarget(projectRoot, layerId) {
  let rootReal;
  try {
    rootReal = await fs.realpath(projectRoot);
    if (!(await fs.stat(rootReal)).isDirectory()) {
      throw Object.assign(new Error('source'), { overlayCode: 'source' });
    }
  } catch (error) {
    if (error?.overlayCode) throw error;
    throw Object.assign(new Error('source'), { overlayCode: 'source' });
  }

  const metaDir = path.join(rootReal, OVERLAY_DIR_NAME);
  let metaExists = false;
  try {
    const stat = await fs.lstat(metaDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw Object.assign(new Error('source'), { overlayCode: 'source' });
    }
    const metaReal = await fs.realpath(metaDir);
    if (!samePath(metaDir, metaReal) || !within(rootReal, metaReal)) {
      throw Object.assign(new Error('source'), { overlayCode: 'source' });
    }
    metaExists = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error?.overlayCode ? error : Object.assign(new Error('source'), { overlayCode: 'source' });
    }
  }

  const overlaysDir = path.join(metaDir, OVERLAY_SUBDIR);
  let overlaysExists = false;
  if (metaExists) {
    try {
      const stat = await fs.lstat(overlaysDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw Object.assign(new Error('source'), { overlayCode: 'source' });
      }
      const overlaysReal = await fs.realpath(overlaysDir);
      if (!samePath(overlaysDir, overlaysReal) || !within(rootReal, overlaysReal)) {
        throw Object.assign(new Error('source'), { overlayCode: 'source' });
      }
      overlaysExists = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error?.overlayCode ? error : Object.assign(new Error('source'), { overlayCode: 'source' });
      }
    }
  }

  const targetPath = path.join(overlaysDir, layerId + OVERLAY_RUNTIME_STATE_SUFFIX);
  if (overlaysExists) {
    try {
      const stat = await fs.lstat(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw Object.assign(new Error('source'), { overlayCode: 'source' });
      }
      const targetReal = await fs.realpath(targetPath);
      if (!samePath(targetPath, targetReal) || !within(overlaysDir, targetReal)) {
        throw Object.assign(new Error('source'), { overlayCode: 'source' });
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error?.overlayCode ? error : Object.assign(new Error('source'), { overlayCode: 'source' });
      }
    }
  }

  return { rootReal, metaDir, overlaysDir, targetPath };
}

async function readDiskStateSnapshot(projectRoot, layerId) {
  const paths = await verifyProjectOverlayTarget(projectRoot, layerId);
  const { targetPath } = paths;
  let stat;
  try {
    stat = await fs.lstat(targetPath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { paths, exists: false, rawBuf: null, stat: null, state: null };
    }
    throw Object.assign(new Error('read'), { overlayCode: 'read' });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw Object.assign(new Error('source'), { overlayCode: 'source' });
  }
  if (stat.size > CUSTOM_OVERLAY_MAX_BYTES) {
    throw Object.assign(new Error('size'), { overlayCode: 'size' });
  }

  let rawBuf;
  const handle = await fs.open(targetPath, 'r');
  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) throw Object.assign(new Error('source'), { overlayCode: 'source' });
    if (fdStat.size > CUSTOM_OVERLAY_MAX_BYTES) throw Object.assign(new Error('size'), { overlayCode: 'size' });
    rawBuf = await handle.readFile();
  } finally {
    await handle.close();
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(rawBuf);
  } catch {
    throw Object.assign(new Error('corrupted'), { overlayCode: 'corrupted' });
  }

  const parsed = parseOverlayStateDocument(text, {
    fileName: path.basename(targetPath),
    expectedLayerId: layerId,
  });
  if (!parsed.ok) {
    throw Object.assign(new Error(parsed.code || 'corrupted'), { overlayCode: parsed.code || 'corrupted' });
  }

  return { paths, exists: true, rawBuf, stat, state: parsed };
}

async function diskMatchesSnapshot(targetPath, snapshot) {
  if (!snapshot.exists) {
    try {
      await fs.lstat(targetPath);
      return false;
    } catch (error) {
      return error?.code === 'ENOENT';
    }
  }
  try {
    const curStat = await fs.lstat(targetPath);
    if (curStat.isSymbolicLink() || !curStat.isFile()) return false;
    if (curStat.dev !== snapshot.stat.dev || curStat.ino !== snapshot.stat.ino) return false;
    const curBuf = await fs.readFile(targetPath);
    return snapshot.rawBuf.equals(curBuf);
  } catch {
    return false;
  }
}

async function ensureSafeOverlaysDir(projectRoot, layerId) {
  const { rootReal, metaDir, overlaysDir, targetPath } = await verifyProjectOverlayTarget(projectRoot, layerId);
  await fs.mkdir(metaDir, { recursive: true });
  const metaStat = await fs.lstat(metaDir);
  if (metaStat.isSymbolicLink() || !metaStat.isDirectory() || !within(rootReal, await fs.realpath(metaDir))) {
    throw Object.assign(new Error('source'), { overlayCode: 'source' });
  }
  await fs.mkdir(overlaysDir, { recursive: true });
  const overlaysStat = await fs.lstat(overlaysDir);
  if (overlaysStat.isSymbolicLink() || !overlaysStat.isDirectory() || !within(rootReal, await fs.realpath(overlaysDir))) {
    throw Object.assign(new Error('source'), { overlayCode: 'source' });
  }
  return { rootReal, metaDir, overlaysDir, targetPath };
}

// Cooperating writers must own the same exclusive sidecar for the final
// compare and publish. A busy or abandoned lock is never stolen.
async function withCommitLock(projectRoot, layerId, targetPath, snapshot, commit) {
  const lockPath = targetPath + '.lock';
  let lock;
  try {
    lock = await fs.open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') throw Object.assign(error, { overlayCode: 'conflict' });
    throw error;
  }
  try {
    const verified = await verifyProjectOverlayTarget(projectRoot, layerId);
    if (!samePath(verified.targetPath, targetPath) || !samePath(snapshot.paths.targetPath, targetPath)) {
      throw Object.assign(new Error('source'), { overlayCode: 'source' });
    }
    if (!(await diskMatchesSnapshot(targetPath, snapshot))) return { retry: true };
    await commit();
    return { retry: false };
  } finally {
    await lock.close();
    await fs.unlink(lockPath).catch(() => {});
  }
}

async function atomicWriteState(projectRoot, layerId, doc, snapshot) {
  const { overlaysDir, targetPath } = await ensureSafeOverlaysDir(projectRoot, layerId);
  const serialized = JSON.stringify(doc, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf8') > CUSTOM_OVERLAY_MAX_BYTES) {
    throw Object.assign(new Error('size'), { overlayCode: 'size' });
  }
  const tempPath = path.join(overlaysDir, '.matt-overlay-' + randomUUID() + '.tmp');
  let tempCreated = false;
  try {
    const handle = await fs.open(tempPath, 'wx');
    tempCreated = true;
    try {
      await handle.writeFile(serialized, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    return await withCommitLock(projectRoot, layerId, targetPath, snapshot, async () => {
      await fs.rename(tempPath, targetPath);
      tempCreated = false;
    });
  } finally {
    if (tempCreated) await fs.unlink(tempPath).catch(() => {});
  }
}

async function safeDeleteState(projectRoot, layerId, snapshot) {
  const { targetPath } = await verifyProjectOverlayTarget(projectRoot, layerId);
  if (!snapshot.exists) return { retry: false };
  return withCommitLock(projectRoot, layerId, targetPath, snapshot, () => fs.unlink(targetPath));
}

async function unreachableMounts(registration) {
  const unreachable = [];
  for (const raw of Array.isArray(registration?.allowedLinks) ? registration.allowedLinks : []) {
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

function belowAny(ticketPath, prefixes) {
  const key = ticketPathKey(ticketPath);
  return prefixes.some(prefix => {
    const base = ticketPathKey(prefix);
    return key === base || key.startsWith(base + '/');
  });
}

/**
 * Only returns true when the ticket file is confirmed physically deleted
 * (ENOENT / ENOTDIR). Temporary read locks or permission errors return false
 * so orphan cleanup never drops a live ticket's mark.
 */
async function isTicketConfirmedDeleted(registration, ticketPath) {
  try {
    const stat = await fs.stat(path.resolve(registration.root, ticketPath));
    return !stat.isFile();
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
  }
}

function errorMessageForCode(code, locale) {
  const map = {
    invalidIdentity: 'desktop.overlay.invalidIdentity',
    projectNotFound: 'desktop.overlay.projectNotFound',
    demoReadOnly: 'desktop.overlay.demoReadOnly',
    layerNotFound: 'desktop.overlay.layerNotFound',
    ticketNotFound: 'desktop.overlay.ticketNotFound',
    invalidOption: 'desktop.overlay.invalidOption',
    singleSelectionOnly: 'desktop.overlay.singleSelectionOnly',
    noteNotAllowed: 'desktop.overlay.noteNotAllowed',
    noteTooLong: 'desktop.overlay.noteTooLong',
    autoClearActive: 'desktop.overlay.autoClearActive',
    conflict: 'desktop.overlay.conflict',
    corrupted: 'desktop.overlay.corrupted',
    version: 'desktop.overlay.version',
    source: 'desktop.overlay.source',
    size: 'desktop.overlay.size',
    read: 'desktop.overlay.saveFailed',
  };
  return t(map[code] || 'desktop.overlay.saveFailed', undefined, locale);
}

/**
 * Create the trusted desktop-only overlay runtime state manager.
 * Both manual mark writes (`setOverlayMark`) and background auto-clear /
 * orphan cleanup (`pruneProjectOverlayStates`) share the same per-file
 * serialization queue, strict symlink/root confinement, and pre-commit disk
 * verification so external edits on other tickets are never lost or deleted.
 */
export function createOverlayStateManager({
  readConfigImpl,
  userOverlaysDir = '',
  demoRoot = '',
  now = () => new Date(),
  locale,
  getLocale: getLocaleImpl,
} = {}) {
  const fileQueues = new Map();
  const activeLocale = () => normalizeLocale(typeof getLocaleImpl === 'function' ? getLocaleImpl() : locale) || getLocale();

  function enqueueFile(targetPath, task) {
    const key = queueKey(targetPath);
    const previous = fileQueues.get(key) ?? Promise.resolve();
    const operation = previous.then(task, task);
    const tracked = operation.finally(() => {
      if (fileQueues.get(key) === tracked) fileQueues.delete(key);
    });
    fileQueues.set(key, tracked);
    return operation;
  }

  /**
   * Trusted desktop IPC write entry:
   * `(projectId, layerId, ticketPath, seenRecordVersion, selected, note)`
   */
  async function setOverlayMark(input, { beforeCommit } = {}) {
    const reqLocale = activeLocale();
    const fail = code => ({ ok: false, code, error: errorMessageForCode(code, reqLocale) });

    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('invalidIdentity');
    const { projectId, layerId, ticketPath, seenRecordVersion = null, selected, note = '' } = input;

    if (typeof projectId !== 'string' || !projectId.trim()) return fail('invalidIdentity');
    if (typeof layerId !== 'string' || !isSafeOverlayLayerId(layerId)) return fail('invalidIdentity');
    const normalizedLayerId = layerId.trim().toLowerCase();
    const normalizedTicketPath = normalizeTicketPath(ticketPath);
    if (!normalizedTicketPath) return fail('invalidIdentity');

    let expectedSeenVersion = null;
    if (seenRecordVersion !== null && seenRecordVersion !== undefined && seenRecordVersion !== '') {
      if (typeof seenRecordVersion !== 'string' || !REVISION_RE.test(seenRecordVersion)) {
        return fail('invalidIdentity');
      }
      expectedSeenVersion = seenRecordVersion;
    }

    if (!Array.isArray(selected) || selected.some(item => typeof item !== 'string')) {
      return fail('invalidOption');
    }
    if (note !== undefined && note !== null && typeof note !== 'string') {
      return fail('invalidIdentity');
    }

    let config;
    try {
      config = await readConfigImpl();
    } catch {
      return fail('read');
    }
    const project = (config?.projects ?? []).find(item => item?.id === projectId.trim());
    if (!project || typeof project.root !== 'string' || !project.root.trim()) {
      return fail('projectNotFound');
    }
    if (await isDemoProjectRoot(project.root, demoRoot)) {
      return fail('demoReadOnly');
    }

    // Always re-scan effective definitions (user + project) and tickets.
    const [catalog, userOverlays] = await Promise.all([
      projectCatalog(project),
      readUserCustomOverlays(userOverlaysDir).catch(() => ({ definitions: [], diagnostics: [] })),
    ]);
    if (!catalog || catalog.error) return fail('read');

    const winners = resolveWinningDefinitions(userOverlays, catalog.customOverlays);
    const winningDef = winners.get(normalizedLayerId);
    const schema = winningDef?.layer?.interactive;
    if (!schema) return fail('layerNotFound');
    if (winningDef.uncertain) return fail('source');

    const ticketKey = ticketPathKey(normalizedTicketPath);
    let matchedIssue = null;
    for (const feature of catalog.features ?? []) {
      for (const issue of feature?.issues ?? []) {
        if (issue?.path && ticketPathKey(issue.path) === ticketKey) {
          matchedIssue = issue;
          break;
        }
      }
      if (matchedIssue) break;
    }
    if (!matchedIssue) return fail('ticketNotFound');

    // Validate selections against the effective interactive schema.
    const optionMap = new Map(schema.options.map(opt => [opt.id, opt]));
    const cleanSelected = [];
    for (const rawId of selected) {
      const cleanId = sanitizeOverlayOptionId(rawId);
      if (!cleanId) return fail('invalidOption');
      if (!cleanSelected.includes(cleanId)) cleanSelected.push(cleanId);
    }
    if (schema.selection === 'single' && cleanSelected.length > 1) {
      return fail('singleSelectionOnly');
    }
    if (cleanSelected.length > 0 && matchesAutoClearCondition(matchedIssue, schema.autoClearWhen)) {
      return fail('autoClearActive');
    }

    // Validate note strictly against allowNote and 200-char single-line cap.
    let cleanNote = '';
    if (cleanSelected.length > 0) {
      const rawNote = typeof note === 'string' ? note : '';
      const collapsed = rawNote
        .replace(/\r\n|\r|\u2028|\u2029/g, '\n')
        .replace(/[\x00-\x1F\x7F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (collapsed) {
        if (!schema.allowNote) return fail('noteNotAllowed');
        if (Array.from(collapsed).length > OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH) {
          return fail('noteTooLong');
        }
        cleanNote = sanitizeOverlayText(collapsed, { maxLength: OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH });
      }
    }

    let verifiedPaths;
    try {
      verifiedPaths = await verifyProjectOverlayTarget(project.root, normalizedLayerId);
    } catch (error) {
      return fail(error?.overlayCode || 'source');
    }

    return enqueueFile(verifiedPaths.targetPath, async () => {
      for (let attempt = 0; attempt < MAX_COMMIT_RETRIES; attempt += 1) {
        let snapshot;
        try {
          snapshot = await readDiskStateSnapshot(project.root, normalizedLayerId);
        } catch (error) {
          return fail(error?.overlayCode || 'read');
        }

        const existingMap = snapshot.state ? new Map(snapshot.state.tickets) : new Map();
        const diskRec = existingMap.get(ticketKey) ?? null;
        const currentVersion = computeOverlayRecordVersion(diskRec);

        if (currentVersion !== expectedSeenVersion) {
          return fail('conflict');
        }

        // A retired option can only be carried forward from this exact record.
        if (cleanSelected.some(id => !optionMap.has(id) &&
            (schema.selection !== 'multiple' || !diskRec?.selected.includes(id)))) return fail('invalidOption');
        let nextRecord = null;
        if (cleanSelected.length === 0) {
          if (!diskRec) {
            return { ok: true, unchanged: true, recordVersion: null };
          }
          existingMap.delete(ticketKey);
        } else {
          const optionSnapshots = {};
          for (const optId of cleanSelected) {
            const opt = optionMap.get(optId) ?? diskRec?.optionSnapshots?.[optId];
            if (!opt) continue;
            optionSnapshots[optId] = { label: opt.label, tone: opt.tone };
          }
          nextRecord = {
            path: matchedIssue.path,
            selected: cleanSelected,
            note: cleanNote,
            updatedAt: now().toISOString(),
            optionSnapshots,
          };
          existingMap.set(ticketKey, nextRecord);
        }

        const nextTicketsObj = serializeTicketsMap(existingMap);
        const action = Object.keys(nextTicketsObj).length === 0 ? 'delete' : 'write';

        if (typeof beforeCommit === 'function') {
          await beforeCommit({
            action,
            filePath: snapshot.paths.targetPath,
            layerId: normalizedLayerId,
            projectId: project.id,
          });
        }

        try {
          let commitRes;
          if (action === 'delete') {
            commitRes = await safeDeleteState(project.root, normalizedLayerId, snapshot);
          } else {
            const doc = {
              schemaVersion: OVERLAY_STATE_SCHEMA_VERSION,
              layerId: normalizedLayerId,
              tickets: nextTicketsObj,
            };
            commitRes = await atomicWriteState(project.root, normalizedLayerId, doc, snapshot);
          }
          if (commitRes.retry) continue;
          return {
            ok: true,
            recordVersion: nextRecord ? computeOverlayRecordVersion(nextRecord) : null,
          };
        } catch (error) {
          return fail(error?.overlayCode || 'read');
        }
      }
      return fail('conflict');
    });
  }

  /**
   * Trusted desktop-only cleanup pass:
   *  - Applies each winning interactive layer's explicit `autoClearWhen` rules
   *    (empty/omitted `autoClearWhen` never clears by status; hidden layers still
   *    obey their rules; never adds marks).
   *  - Recycles orphan records ONLY when the ticket file is confirmed
   *    physically deleted (`ENOENT`/`ENOTDIR`) and not under an unreachable
   *    authorized mount.
   *  - Never touches unregistered projects, failed scans, demo projects,
   *    missing-definition state files, corrupted/unknown-version files, or
   *    symlinks.
   *  - Runs through the exact same per-file queue and re-checks disk before
   *    committing so concurrent external additions are never deleted.
   */
  async function pruneProjectOverlayStates({ registrations = [], projects = [], userOverlays = null } = {}, { beforeCommit, isDeleted = isTicketConfirmedDeleted } = {}) {
    const resolvedUserOverlays = userOverlays ?? await readUserCustomOverlays(userOverlaysDir).catch(() => ({ definitions: [], diagnostics: [] }));
    const regById = new Map((registrations ?? []).filter(r => r?.id).map(r => [r.id, r]));
    let anyChanged = false;

    for (const project of projects ?? []) {
      if (!project || project.error || !project.id) continue;
      const registration = regById.get(project.id);
      if (!registration || typeof registration.root !== 'string' || !registration.root.trim()) continue;
      if (await isDemoProjectRoot(registration.root, demoRoot)) continue;

      const winners = resolveWinningDefinitions(resolvedUserOverlays, project.customOverlays);
      const issuesByKey = new Map();
      for (const feature of project.features ?? []) {
        for (const issue of feature?.issues ?? []) {
          if (issue?.path) issuesByKey.set(ticketPathKey(issue.path), issue);
        }
      }

      // List state files directly inside `<realRoot>/.matt-deck/overlays` (no symlinks).
      let overlaysDir;
      try {
        const rootReal = await fs.realpath(registration.root);
        const metaDir = path.join(rootReal, OVERLAY_DIR_NAME);
        const metaStat = await fs.lstat(metaDir);
        if (metaStat.isSymbolicLink() || !metaStat.isDirectory()) continue;
        const metaReal = await fs.realpath(metaDir);
        if (!samePath(metaDir, metaReal) || !within(rootReal, metaReal)) continue;
        const candidate = path.join(metaReal, OVERLAY_SUBDIR);
        const subStat = await fs.lstat(candidate);
        if (subStat.isSymbolicLink() || !subStat.isDirectory()) continue;
        const subReal = await fs.realpath(candidate);
        if (!samePath(candidate, subReal) || !within(rootReal, subReal)) continue;
        overlaysDir = subReal;
      } catch {
        continue;
      }

      let dirents;
      try {
        dirents = await fs.readdir(overlaysDir, { withFileTypes: true });
      } catch {
        continue;
      }

      const stateFiles = dirents
        .filter(entry => isRuntimeOverlayStateFile(entry.name))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b, 'en'));

      let unreachable;
      for (const name of stateFiles) {
        const layerId = name.replace(/\.deck-state\.json$/i, '').trim().toLowerCase();
        if (!isSafeOverlayLayerId(layerId)) continue;
        // Missing definition ("定义暂缺") -> preserve file untouched.
        const winningDef = winners.get(layerId);
        const schema = winningDef?.layer?.interactive;
        if (!schema || winningDef.uncertain) continue;

        const targetPath = path.join(overlaysDir, name);
        const changed = await enqueueFile(targetPath, async () => {
          for (let attempt = 0; attempt < MAX_COMMIT_RETRIES; attempt += 1) {
            let snapshot;
            try {
              snapshot = await readDiskStateSnapshot(registration.root, layerId);
            } catch {
              // Corrupted, unknown version, symlink, or unreadable -> preserve untouched.
              return false;
            }
            if (!snapshot.exists || !snapshot.state) return false;

            const keptMap = new Map();
            let removed = false;
            for (const [key, rec] of snapshot.state.tickets.entries()) {
              const issue = issuesByKey.get(key);
              if (issue) {
                if (matchesAutoClearCondition(issue, schema.autoClearWhen)) {
                  removed = true;
                } else {
                  keptMap.set(key, rec);
                }
                continue;
              }
              unreachable ??= await unreachableMounts(registration);
              if (belowAny(rec.path, unreachable)) {
                keptMap.set(key, rec);
                continue;
              }
              if (await isDeleted(registration, rec.path)) {
                removed = true;
              } else {
                keptMap.set(key, rec);
              }
            }

            if (!removed) return false;

            const nextTicketsObj = serializeTicketsMap(keptMap);
            const action = Object.keys(nextTicketsObj).length === 0 ? 'delete' : 'write';

            if (typeof beforeCommit === 'function') {
              await beforeCommit({
                action,
                filePath: snapshot.paths.targetPath,
                layerId,
                projectId: project.id,
              });
            }

            try {
              let commitRes;
              if (action === 'delete') {
                commitRes = await safeDeleteState(registration.root, layerId, snapshot);
              } else {
                const doc = {
                  schemaVersion: OVERLAY_STATE_SCHEMA_VERSION,
                  layerId,
                  tickets: nextTicketsObj,
                };
                commitRes = await atomicWriteState(registration.root, layerId, doc, snapshot);
              }
              if (commitRes.retry) continue;
              return true;
            } catch {
              return false;
            }
          }
          return false;
        });

        if (changed) anyChanged = true;
      }
    }

    return { changed: anyChanged };
  }

  return { setOverlayMark, pruneProjectOverlayStates };
}
