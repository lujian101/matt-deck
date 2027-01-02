import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { slash, within } from '../catalog.mjs';
import {
  defaultWorkStates,
  normalizeTicketPath,
  parseTicketOverlay,
  sanitizeWorkStates,
  ticketPathKey,
} from '../ticket-overlay.mjs';
import {
  CUSTOM_OVERLAY_MAX_BYTES,
  CUSTOM_OVERLAY_MAX_FILES,
  CUSTOM_OVERLAY_SCHEMA_VERSION,
  OVERLAY_DIR_NAME,
  OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH,
  OVERLAY_INTERACTIVE_MAX_OPTIONS,
  OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH,
  OVERLAY_RUNTIME_STATE_SUFFIX,
  OVERLAY_STATE_SCHEMA_VERSION,
  OVERLAY_SUBDIR,
  isRuntimeOverlayStateFile,
  isSafeOverlayLayerId,
  isSafeProjectOverlayId,
  serializeTicketsMap,
  parseCustomOverlayDocument,
  parseOverlayStateDocument,
  readProjectCustomOverlays,
  readUserCustomOverlays,
  sanitizeOverlayOptionId,
  sanitizeOverlayText,
  sanitizeOverlayTone,
} from '../ticket-overlay-protocol.mjs';

export const DEFAULT_MIGRATED_WORK_STATE_LAYER_ID = 'work-state';

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const samePath = (left, right) => {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};

async function resolveCanonicalPath(absPath) {
  let current = path.resolve(absPath);
  const pending = [];
  while (true) {
    try {
      const real = await fs.realpath(current);
      return path.resolve(real, ...pending);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(current, ...pending);
      pending.unshift(path.basename(current));
      current = parent;
    }
  }
}

async function readSafeRegularFile(filePath, maxBytes = CUSTOM_OVERLAY_MAX_BYTES) {
  const stat = await fs.lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw Object.assign(new Error('source'), { migrationCode: 'source' });
  }
  if (stat.size > maxBytes) {
    throw Object.assign(new Error('size'), { migrationCode: 'size' });
  }
  const handle = await fs.open(filePath, 'r');
  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) throw Object.assign(new Error('source'), { migrationCode: 'source' });
    if (fdStat.size > maxBytes) throw Object.assign(new Error('size'), { migrationCode: 'size' });
    const buf = await handle.readFile();
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } finally {
    await handle.close();
  }
}

async function fileExistsSafe(filePath) {
  try {
    await fs.lstat(filePath);
    return true;
  } catch {
    return false;
  }
}

function buildTicketResolver(catalog) {
  const exactByKey = new Map();
  const shortIndex = new Map();

  const registerShort = (shortKey, issuePath) => {
    const norm = ticketPathKey(slash(shortKey));
    if (!norm) return;
    let bucket = shortIndex.get(norm);
    if (!bucket) {
      bucket = new Set();
      shortIndex.set(norm, bucket);
    }
    bucket.add(issuePath);
  };

  for (const feature of catalog?.features ?? []) {
    for (const issue of feature?.issues ?? []) {
      if (!issue?.path) continue;
      const cleanPath = normalizeTicketPath(issue.path);
      if (!cleanPath) continue;
      exactByKey.set(ticketPathKey(cleanPath), cleanPath);

      const parts = cleanPath.split('/');
      const base = parts[parts.length - 1];
      if (base) registerShort(base, cleanPath);
      if (parts.length >= 2) {
        registerShort(parts.slice(-2).join('/'), cleanPath);
      }
      if (parts.length >= 3) {
        registerShort(parts.slice(-3).join('/'), cleanPath);
      }
    }
  }

  return function resolveTicketKey(rawKey, { featureDir = '' } = {}) {
    const clean = normalizeTicketPath(rawKey);
    if (!clean) return { status: 'unmatched' };

    const exact = exactByKey.get(ticketPathKey(clean));
    if (exact) return { status: 'matched', path: exact };

    if (featureDir) {
      const cleanFeature = normalizeTicketPath(featureDir);
      if (cleanFeature) {
        const directCandidate = normalizeTicketPath(`${cleanFeature}/${clean}`);
        if (directCandidate) {
          const hit = exactByKey.get(ticketPathKey(directCandidate));
          if (hit) return { status: 'matched', path: hit };
        }
        const issuesCandidate = normalizeTicketPath(`${cleanFeature}/issues/${clean}`);
        if (issuesCandidate) {
          const hit = exactByKey.get(ticketPathKey(issuesCandidate));
          if (hit) return { status: 'matched', path: hit };
        }
      }
    }

    const shortHits = shortIndex.get(ticketPathKey(clean));
    if (shortHits && shortHits.size === 1) {
      return { status: 'matched', path: [...shortHits][0] };
    }
    if (shortHits && shortHits.size > 1) {
      return { status: 'ambiguous', candidates: [...shortHits].sort((a, b) => a.localeCompare(b, 'en')) };
    }
    return { status: 'unmatched' };
  };
}

function collectFeatureDirs(catalog) {
  const dirs = new Set();
  for (const feature of catalog?.features ?? []) {
    const candidates = [
      feature?.dir,
      feature?.specPath ? path.posix.dirname(slash(feature.specPath)) : '',
    ];
    for (const issue of feature?.issues ?? []) {
      if (!issue?.path) continue;
      const issueDir = path.posix.dirname(slash(issue.path));
      if (path.posix.basename(issueDir).toLowerCase() === 'issues') {
        candidates.push(path.posix.dirname(issueDir));
      } else {
        candidates.push(issueDir);
      }
    }
    for (const candidate of candidates) {
      const clean = normalizeTicketPath(candidate);
      if (clean) dirs.add(clean);
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b, 'en'));
}

async function readLegacyWorkStatesFromDeck(dataDir) {
  if (!dataDir) return { hasExplicit: false, workStates: null };
  const deckPath = path.join(path.resolve(dataDir), 'deck.json');
  try {
    const raw = await readSafeRegularFile(deckPath, 1024 * 1024);
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (isRecord(parsed) && Array.isArray(parsed.workStates) && parsed.workStates.length > 0) {
      return { hasExplicit: true, workStates: parsed.workStates };
    }
  } catch { /* missing or unreadable deck.json is ignored */ }
  return { hasExplicit: false, workStates: null };
}

function buildInteractiveOptionsFromWorkStates(rawWorkStates, locale) {
  const sanitized = sanitizeWorkStates(rawWorkStates, locale);
  const options = [];
  const seen = new Set();
  for (const item of sanitized) {
    if (options.length >= OVERLAY_INTERACTIVE_MAX_OPTIONS) break;
    const id = sanitizeOverlayOptionId(item?.id);
    if (!id || seen.has(id)) continue;
    const label = sanitizeOverlayText(item?.label ?? '', { maxLength: OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH });
    if (!label) continue;
    seen.add(id);
    options.push({
      id,
      label,
      tone: sanitizeOverlayTone(item?.tone, id === 'in-progress' ? 'accent' : 'info'),
    });
  }
  if (!options.length) {
    for (const fallback of defaultWorkStates(locale)) {
      options.push({
        id: fallback.id,
        label: sanitizeOverlayText(fallback.label, { maxLength: OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH }) || fallback.id,
        tone: sanitizeOverlayTone(fallback.tone, 'accent'),
      });
    }
  }
  return options;
}

async function readExistingProjectState(projectRoot, layerId) {
  let rootReal;
  try {
    rootReal = await fs.realpath(projectRoot);
  } catch {
    return { exists: false, tickets: new Map(), error: null, relPath: `${OVERLAY_DIR_NAME}/${OVERLAY_SUBDIR}/${layerId}${OVERLAY_RUNTIME_STATE_SUFFIX}` };
  }
  const relPath = `${OVERLAY_DIR_NAME}/${OVERLAY_SUBDIR}/${layerId}${OVERLAY_RUNTIME_STATE_SUFFIX}`;
  const metaDir = path.join(rootReal, OVERLAY_DIR_NAME);
  try {
    const metaStat = await fs.lstat(metaDir);
    if (metaStat.isSymbolicLink() || !metaStat.isDirectory()) {
      return { exists: true, tickets: new Map(), error: 'source', relPath };
    }
    if (!within(rootReal, await fs.realpath(metaDir))) {
      return { exists: true, tickets: new Map(), error: 'source', relPath };
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, tickets: new Map(), error: null, relPath };
    return { exists: true, tickets: new Map(), error: 'read', relPath };
  }

  const overlaysDir = path.join(metaDir, OVERLAY_SUBDIR);
  try {
    const subStat = await fs.lstat(overlaysDir);
    if (subStat.isSymbolicLink() || !subStat.isDirectory()) {
      return { exists: true, tickets: new Map(), error: 'source', relPath };
    }
    if (!within(rootReal, await fs.realpath(overlaysDir))) {
      return { exists: true, tickets: new Map(), error: 'source', relPath };
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, tickets: new Map(), error: null, relPath };
    return { exists: true, tickets: new Map(), error: 'read', relPath };
  }

  const targetPath = path.join(overlaysDir, `${layerId}${OVERLAY_RUNTIME_STATE_SUFFIX}`);
  let rawText;
  try {
    rawText = await readSafeRegularFile(targetPath, CUSTOM_OVERLAY_MAX_BYTES);
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, tickets: new Map(), error: null, relPath };
    return { exists: true, tickets: new Map(), error: error?.migrationCode || 'read', relPath };
  }

  const parsed = parseOverlayStateDocument(rawText, {
    fileName: path.basename(targetPath),
    expectedLayerId: layerId,
  });
  if (!parsed.ok) {
    return { exists: true, tickets: new Map(), error: parsed.code || 'corrupted', relPath };
  }
  return { exists: true, tickets: parsed.tickets, error: null, relPath };
}

function sameSelections(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((item, idx) => item === right[idx]);
}



async function listLegacyJsonFiles(dirPath, { allowedRootReal = '' } = {}) {
  const files = [];
  if (!dirPath) return files;
  let dirStat;
  try {
    dirStat = await fs.lstat(dirPath);
  } catch {
    return files;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return files;
  let dirReal;
  try {
    dirReal = await fs.realpath(dirPath);
  } catch {
    return files;
  }
  if (allowedRootReal && !within(allowedRootReal, dirReal)) return files;

  let dirents;
  try {
    dirents = await fs.readdir(dirReal, { withFileTypes: true });
  } catch {
    return files;
  }
  const names = dirents
    .filter(entry => /\.json$/i.test(entry.name) && !isRuntimeOverlayStateFile(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'))
    .slice(0, CUSTOM_OVERLAY_MAX_FILES);

  for (const name of names) {
    const absPath = path.join(dirReal, name);
    try {
      const stat = await fs.lstat(absPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const fileReal = await fs.realpath(absPath);
      if (!within(dirReal, fileReal)) continue;
      files.push({ name, absPath: fileReal });
    } catch { /* skip unreadable */ }
  }
  return files;
}

/**
 * Strictly read-only migration planner for one registered project.
 * Never mutates the project directory, user overlays directory, or legacy files.
 *
 * Covers:
 *  1. Legacy global `workStates` + `ticket-overlay.json` -> paired interactive
 *     definition JSON + per-project `<layerId>.deck-state.json`.
 *  2. Legacy read-only `<feature>/overlays/*.json` and `<dataDir>/overlays/*.json`
 *     -> converted project-level read-only JSON with project-relative ticket keys.
 */
export async function planLegacyOverlayMigration({
  project,
  catalog,
  dataDir = '',
  userOverlaysDir = '',
  overlayFilePath = '',
  workStates = null,
  layerId = DEFAULT_MIGRATED_WORK_STATE_LAYER_ID,
  locale = 'zh-CN',
} = {}) {
  const normalizedLayerId = isSafeOverlayLayerId(layerId)
    ? layerId.trim().toLowerCase()
    : DEFAULT_MIGRATED_WORK_STATE_LAYER_ID;
  const projectRoot = project?.root ? path.resolve(project.root) : '';
  const resolveTicketKey = buildTicketResolver(catalog);

  const [userOverlays, projectOverlays] = await Promise.all([
    userOverlaysDir ? readUserCustomOverlays(userOverlaysDir).catch(() => ({ definitions: [], diagnostics: [] })) : { definitions: [], diagnostics: [] },
    projectRoot ? readProjectCustomOverlays(projectRoot).catch(() => ({ definitions: [], diagnostics: [] })) : { definitions: [], diagnostics: [] },
  ]);

  const userDefById = new Map((userOverlays.definitions ?? []).map(def => [def.layer.id, def]));
  const projectDefById = new Map((projectOverlays.definitions ?? []).map(def => [def.layer.id, def]));

  // --- 1. Legacy workStates + ticket-overlay.json ---
  const resolvedOverlayPath = overlayFilePath
    ? path.resolve(overlayFilePath)
    : (dataDir ? path.join(path.resolve(dataDir), 'ticket-overlay.json') : '');

  const deckStates = workStates === null
    ? await readLegacyWorkStatesFromDeck(dataDir)
    : { hasExplicit: Array.isArray(workStates) && workStates.length > 0, workStates };

  let overlayFileExists = false;
  let overlayFileError = null;
  let projectLegacyRecords = [];

  if (resolvedOverlayPath) {
    try {
      const rawText = await readSafeRegularFile(resolvedOverlayPath, 4 * 1024 * 1024);
      overlayFileExists = true;
      let parsedRaw;
      try {
        parsedRaw = JSON.parse(rawText.replace(/^\uFEFF/, ''));
      } catch {
        overlayFileError = 'corrupted';
      }
      if (!overlayFileError) {
        if (!isRecord(parsedRaw) || parsedRaw.version !== 1 || !isRecord(parsedRaw.projects)) {
          overlayFileError = 'version';
        } else {
          const store = parseTicketOverlay(rawText);
          const rawProjectMap = Object.hasOwn(store.projects, project?.id ?? '') ? store.projects[project.id] : null;
          if (rawProjectMap) {
            projectLegacyRecords = Object.entries(rawProjectMap).map(([key, rec]) => ({ key, record: rec }));
          }
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        overlayFileExists = true;
        overlayFileError = error?.migrationCode || 'read';
      }
    }
  }

  const workStateFound = Boolean(overlayFileError) || projectLegacyRecords.length > 0 || deckStates.hasExplicit;
  const options = buildInteractiveOptionsFromWorkStates(deckStates.workStates, locale);
  const optionById = new Map(options.map(opt => [opt.id, opt]));

  const definitionConflicts = [];
  if (userOverlaysDir) {
    const userDirectPath = path.join(path.resolve(userOverlaysDir), `${normalizedLayerId}.json`);
    if (userDefById.has(normalizedLayerId) || await fileExistsSafe(userDirectPath)) {
      definitionConflicts.push({
        scope: 'user',
        file: userDefById.get(normalizedLayerId)?.file ?? `${normalizedLayerId}.json`,
        path: userDirectPath,
      });
    }
  }
  if (projectRoot) {
    const projectDirectPath = path.join(projectRoot, OVERLAY_DIR_NAME, OVERLAY_SUBDIR, `${normalizedLayerId}.json`);
    if (projectDefById.has(normalizedLayerId) || await fileExistsSafe(projectDirectPath)) {
      definitionConflicts.push({
        scope: 'project',
        file: projectDefById.get(normalizedLayerId)?.file ?? `${normalizedLayerId}.json`,
        path: projectDirectPath,
      });
    }
  }

  const existingState = projectRoot
    ? await readExistingProjectState(projectRoot, normalizedLayerId)
    : { exists: false, tickets: new Map(), error: null, relPath: `${OVERLAY_DIR_NAME}/${OVERLAY_SUBDIR}/${normalizedLayerId}${OVERLAY_RUNTIME_STATE_SUFFIX}` };

  const migratableTickets = [];
  const alreadyMigrated = [];
  const selectionConflicts = [];
  const ambiguousTickets = [];
  const unmatchedTickets = [];
  const mergedTickets = new Map(existingState.tickets);

  if (!existingState.error && !overlayFileError) {
    for (const { key, record } of projectLegacyRecords) {
      const rawKey = record.path || key;
      const resolution = resolveTicketKey(rawKey);
      if (resolution.status === 'ambiguous') {
        ambiguousTickets.push({ rawKey, candidates: resolution.candidates });
        continue;
      }
      if (resolution.status !== 'matched') {
        unmatchedTickets.push({ rawKey });
        continue;
      }
      const stateId = sanitizeOverlayOptionId(record.state);
      if (!stateId) {
        unmatchedTickets.push({ rawKey, reason: 'invalidState' });
        continue;
      }
      const matchedOpt = optionById.get(stateId);
      const snapLabel = sanitizeOverlayText(record.label || matchedOpt?.label || stateId, { maxLength: OVERLAY_INTERACTIVE_LABEL_MAX_LENGTH }) || stateId;
      const snapTone = sanitizeOverlayTone(record.tone || matchedOpt?.tone, 'neutral');
      const note = sanitizeOverlayText(record.note || '', { maxLength: OVERLAY_INTERACTIVE_NOTE_MAX_LENGTH });
      const updatedAt = sanitizeOverlayText(record.updatedAt || '', { maxLength: 64 });
      const migratedRec = {
        path: resolution.path,
        selected: [stateId],
        note,
        updatedAt,
        optionSnapshots: {
          [stateId]: { label: snapLabel, tone: snapTone },
        },
      };

      const existing = existingState.tickets.get(ticketPathKey(resolution.path));
      if (existing) {
        const isEquivalent = sameSelections(existing.selected, migratedRec.selected)
          && (existing.note || '') === migratedRec.note
          && (!migratedRec.updatedAt || !existing.updatedAt || existing.updatedAt === migratedRec.updatedAt);
        if (isEquivalent) {
          alreadyMigrated.push({ path: resolution.path, selected: existing.selected });
        } else {
          selectionConflicts.push({
            path: resolution.path,
            existingSelected: existing.selected,
            existingNote: existing.note || '',
            legacySelected: migratedRec.selected,
            legacyNote: migratedRec.note,
          });
        }
        // Always keep existing record intact on repeat or conflict.
        continue;
      }

      // Guard against two legacy records mapping to the same project-relative ticket path.
      const mergedKey = ticketPathKey(resolution.path);
      if (mergedTickets.has(mergedKey)) {
        selectionConflicts.push({
          path: resolution.path,
          existingSelected: mergedTickets.get(mergedKey).selected,
          existingNote: mergedTickets.get(mergedKey).note || '',
          legacySelected: migratedRec.selected,
          legacyNote: migratedRec.note,
        });
        continue;
      }

      mergedTickets.set(mergedKey, migratedRec);
      migratableTickets.push({
        path: resolution.path,
        selected: migratedRec.selected,
        note: migratedRec.note,
        updatedAt: migratedRec.updatedAt,
        label: snapLabel,
      });
    }
  }

  const definitionDoc = workStateFound
    ? {
      schemaVersion: CUSTOM_OVERLAY_SCHEMA_VERSION,
      id: normalizedLayerId,
      label: locale === 'en' ? 'Work State' : '工作状态',
      defaultEnabled: true,
      interactive: {
        selection: 'single',
        options,
        allowNote: true,
        autoClearWhen: ['complete', 'cancelled'],
      },
    }
    : null;

  const definitionJson = definitionDoc ? JSON.stringify(definitionDoc, null, 2) + '\n' : '';

  const serializedTickets = serializeTicketsMap(mergedTickets);
  const stateJson = (workStateFound && !existingState.error && !overlayFileError && Object.keys(serializedTickets).length > 0)
    ? JSON.stringify({
      schemaVersion: OVERLAY_STATE_SCHEMA_VERSION,
      layerId: normalizedLayerId,
      tickets: serializedTickets,
    }, null, 2) + '\n'
    : '';

  // --- 2. Legacy read-only overlay directories ---
  const legacyReadOnlySources = [];
  let rootReal = '';
  if (projectRoot) {
    try {
      rootReal = await fs.realpath(projectRoot);
    } catch { /* ignore */ }
  }
  if (rootReal) {
    for (const featureDir of collectFeatureDirs(catalog)) {
      const legacyDir = path.join(rootReal, ...featureDir.split('/'), OVERLAY_SUBDIR);
      const foundFiles = await listLegacyJsonFiles(legacyDir, { allowedRootReal: rootReal });
      for (const file of foundFiles) {
        legacyReadOnlySources.push({
          origin: 'feature',
          featureDir,
          sourceDisplay: `${featureDir}/${OVERLAY_SUBDIR}/${file.name}`,
          absPath: file.absPath,
          fileName: file.name,
        });
      }
    }
  }
  if (dataDir) {
    const appOverlaysRoot = path.join(path.resolve(dataDir), OVERLAY_SUBDIR);
    for (const file of await listLegacyJsonFiles(appOverlaysRoot)) {
      legacyReadOnlySources.push({
        origin: 'appData',
        featureDir: '',
        sourceDisplay: `<appData>/${OVERLAY_SUBDIR}/${file.name}`,
        absPath: file.absPath,
        fileName: file.name,
      });
    }
    if (isSafeProjectOverlayId(project?.id)) {
      const appProjectOverlays = path.join(appOverlaysRoot, String(project.id));
      const dataRoot = await fs.realpath(dataDir).catch(() => null);
      const source = dataRoot && path.join(dataRoot, OVERLAY_SUBDIR, String(project.id));
      const files = source && samePath(await resolveCanonicalPath(appProjectOverlays), source)
        ? await listLegacyJsonFiles(appProjectOverlays, { allowedRootReal: dataRoot }) : [];
      for (const file of files) {
        legacyReadOnlySources.push({
          origin: 'appData',
          featureDir: '',
          sourceDisplay: `<appData>/${OVERLAY_SUBDIR}/${project.id}/${file.name}`,
          absPath: file.absPath,
          fileName: file.name,
        });
      }
    }
  }

  const readOnlyItems = [];
  const invalidReadOnlyFiles = [];
  const byLayerId = new Map();

  for (const src of legacyReadOnlySources) {
    let rawText;
    try {
      rawText = await readSafeRegularFile(src.absPath, CUSTOM_OVERLAY_MAX_BYTES);
    } catch (error) {
      invalidReadOnlyFiles.push({ source: src.sourceDisplay, code: error?.migrationCode || 'read' });
      continue;
    }
    const parsed = parseCustomOverlayDocument(rawText, { fileName: src.fileName, scope: 'project' });
    if (!parsed.ok) {
      invalidReadOnlyFiles.push({ source: src.sourceDisplay, code: parsed.diagnostic?.code || 'json' });
      continue;
    }

    const convertedTickets = {};
    const itemAmbiguous = [];
    const itemUnmatched = [];

    for (const entry of parsed.entries) {
      const resolution = resolveTicketKey(entry.key, { featureDir: src.featureDir });
      if (resolution.status === 'ambiguous') {
        itemAmbiguous.push({ rawKey: entry.key, candidates: resolution.candidates });
        continue;
      }
      if (resolution.status !== 'matched') {
        itemUnmatched.push({ rawKey: entry.key });
        continue;
      }
      if (Object.hasOwn(convertedTickets, resolution.path)) {
        itemAmbiguous.push({ rawKey: entry.key, candidates: [resolution.path] });
        continue;
      }
      convertedTickets[resolution.path] = entry.entry;
    }

    const targetDirectPath = projectRoot
      ? path.join(projectRoot, OVERLAY_DIR_NAME, OVERLAY_SUBDIR, `${parsed.layer.id}.json`)
      : '';
    const hasTargetConflict = projectDefById.has(parsed.layer.id)
      || (targetDirectPath ? await fileExistsSafe(targetDirectPath) : false);

    const incomplete = itemAmbiguous.length || itemUnmatched.length || parsed.skippedInvalid;
    const item = {
      invalidCount: parsed.skippedInvalid || 0,
      layerId: parsed.layer.id,
      label: parsed.layer.label,
      origin: src.origin,
      source: src.sourceDisplay,
      targetRelPath: `${OVERLAY_DIR_NAME}/${OVERLAY_SUBDIR}/${parsed.layer.id}.json`,
      convertedCount: Object.keys(convertedTickets).length,
      ambiguousTickets: itemAmbiguous,
      unmatchedTickets: itemUnmatched,
      hasTargetConflict,
      hasDuplicateIdConflict: false,
      status: hasTargetConflict ? 'target-conflict' : (incomplete ? 'partial' : 'ready'),
      convertedJson: incomplete || hasTargetConflict ? '' : JSON.stringify({
        schemaVersion: CUSTOM_OVERLAY_SCHEMA_VERSION,
        id: parsed.layer.id,
        label: parsed.layer.label,
        defaultEnabled: parsed.layer.defaultEnabled,
        tickets: convertedTickets,
      }, null, 2) + '\n',
    };

    readOnlyItems.push(item);
    let list = byLayerId.get(item.layerId);
    if (!list) {
      list = [];
      byLayerId.set(item.layerId, list);
    }
    list.push(item);
  }

  const duplicateIdConflicts = [];
  for (const [id, list] of byLayerId.entries()) {
    if (list.length <= 1) continue;
    duplicateIdConflicts.push({
      layerId: id,
      sources: list.map(item => item.source),
    });
    for (const item of list) {
      item.hasDuplicateIdConflict = true;
      item.status = 'conflict';
      item.convertedJson = '';
    }
  }

  const hasAnyLegacy = workStateFound || readOnlyItems.length > 0 || invalidReadOnlyFiles.length > 0;

  return {
    ok: true,
    projectId: project?.id ?? '',
    projectName: project?.name ?? '',
    projectRoot,
    layerId: normalizedLayerId,
    hasAnyLegacy,
    workState: {
      found: workStateFound,
      sourceFile: overlayFileExists ? resolvedOverlayPath : '',
      hasExplicitWorkStates: deckStates.hasExplicit,
      overlayFileError,
      stateFileError: existingState.error,
      targetDefinitionRelPath: `${OVERLAY_DIR_NAME}/${OVERLAY_SUBDIR}/${normalizedLayerId}.json`,
      targetUserDefinitionHint: `~/.matt-deck/overlays/${normalizedLayerId}.json`,
      targetStateRelPath: existingState.relPath,
      optionsCount: options.length,
      totalLegacyRecords: projectLegacyRecords.length,
      migratableTickets,
      alreadyMigrated,
      selectionConflicts,
      ambiguousTickets,
      unmatchedTickets,
      definitionConflicts,
      definitionJson,
      stateJson,
    },
    readOnly: {
      found: readOnlyItems.length > 0 || invalidReadOnlyFiles.length > 0,
      items: readOnlyItems,
      duplicateIdConflicts,
      invalidFiles: invalidReadOnlyFiles,
    },
  };
}

async function atomicWriteNewOrVerify(targetPath, content, exportRoot) {
  const parent = path.dirname(targetPath);
  if (!within(exportRoot, targetPath)) return { status: 'conflict' };
  if (!samePath(parent, exportRoot)) {
    if (!samePath(path.dirname(parent), exportRoot)) return { status: 'conflict' };
    try {
      await fs.mkdir(parent);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = await fs.lstat(parent);
    if (stat.isSymbolicLink() || !stat.isDirectory() || !samePath(await fs.realpath(parent), parent)) {
      return { status: 'conflict' };
    }
  }
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { status: 'conflict' };
    }
    const existing = await fs.readFile(targetPath, 'utf8');
    if (existing === content) return { status: 'unchanged' };
    return { status: 'conflict' };
  } catch (error) {
    if (error?.code !== 'ENOENT') return { status: 'conflict' };
  }

  const tempPath = path.join(path.dirname(targetPath), `.matt-migrate-${randomUUID()}.tmp`);
  let created = false;
  try {
    const handle = await fs.open(tempPath, 'wx');
    created = true;
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Publish exclusively: rename could replace a file created after the initial check.
    try {
      await fs.link(tempPath, targetPath);
    } catch (error) {
      if (error.code === 'EEXIST') return { status: 'conflict' };
      throw error;
    }
    return { status: 'written' };
  } finally {
    if (created) await fs.unlink(tempPath).catch(() => {});
  }
}

/**
 * Export paired migration JSON files into a user-selected standalone folder.
 * Strictly refuses writing inside any registered project root, refuses
 * symlinks, refuses overwriting conflicting files, and stays idempotent when
 * invoked repeatedly with identical output.
 */
export async function exportLegacyMigrationBundle(plan, {
  exportDir,
  protectedRoots = [],
  includeReadOnly = true,
} = {}) {
  if (!plan || typeof plan !== 'object') {
    return { ok: false, code: 'invalidPlan', written: [], unchanged: [], skippedConflicts: [] };
  }
  if (!exportDir || typeof exportDir !== 'string' || !exportDir.trim()) {
    return { ok: false, code: 'invalidTarget', written: [], unchanged: [], skippedConflicts: [] };
  }

  const targetAbs = path.resolve(exportDir);
  try {
    const stat = await fs.lstat(targetAbs);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, code: 'invalidTarget', written: [], unchanged: [], skippedConflicts: [] };
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      return { ok: false, code: 'invalidTarget', written: [], unchanged: [], skippedConflicts: [] };
    }
  }

  const canonicalTarget = await resolveCanonicalPath(targetAbs);
  const rootsToProtect = new Set(
    [plan.projectRoot, ...(Array.isArray(protectedRoots) ? protectedRoots : [])]
      .filter(r => typeof r === 'string' && r.trim()),
  );
  for (const root of rootsToProtect) {
    const canonicalRoot = await resolveCanonicalPath(root);
    if (samePath(canonicalTarget, canonicalRoot) || within(canonicalRoot, canonicalTarget) || within(canonicalTarget, canonicalRoot)) {
      return { ok: false, code: 'protectedTarget', written: [], unchanged: [], skippedConflicts: [] };
    }
  }

  const outputs = [];
  if (plan.workState?.found && plan.workState.definitionJson) {
    outputs.push({
      rel: `${plan.layerId}.json`,
      content: plan.workState.definitionJson,
    });
  }
  if (plan.workState?.found && !plan.workState.stateFileError && plan.workState.stateJson) {
    outputs.push({
      rel: `${plan.layerId}${OVERLAY_RUNTIME_STATE_SUFFIX}`,
      content: plan.workState.stateJson,
    });
  }
  if (includeReadOnly && Array.isArray(plan.readOnly?.items)) {
    for (const item of plan.readOnly.items) {
      if (!item || item.hasDuplicateIdConflict || !item.convertedJson) continue;
      outputs.push({
        rel: path.posix.join('readonly', `${item.layerId}.json`),
        content: item.convertedJson,
      });
    }
  }

  if (!outputs.length) {
    return { ok: true, exportDir: targetAbs, written: [], unchanged: [], skippedConflicts: [] };
  }

  await fs.mkdir(targetAbs, { recursive: true });
  if (!samePath(await fs.realpath(targetAbs), canonicalTarget)) {
    return { ok: false, code: 'invalidTarget', written: [], unchanged: [], skippedConflicts: [] };
  }
  const written = [];
  const unchanged = [];
  const skippedConflicts = [];

  for (const out of outputs) {
    const destPath = path.join(canonicalTarget, ...out.rel.split('/'));
    const res = await atomicWriteNewOrVerify(destPath, out.content, canonicalTarget);
    if (res.status === 'written') written.push(destPath);
    else if (res.status === 'unchanged') unchanged.push(destPath);
    else skippedConflicts.push(destPath);
  }

  return {
    ok: true,
    exportDir: targetAbs,
    written,
    unchanged,
    skippedConflicts,
  };
}
