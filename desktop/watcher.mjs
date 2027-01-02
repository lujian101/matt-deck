import fs from 'node:fs';
import path from 'node:path';
import {
  CONFIG_CHECK_FILES,
  DEFAULT_BUGS_DIRS,
  DEFAULT_INBOX_DIRS,
  DEFAULT_KNOWLEDGE_DIRS,
  discoverFeatureWatchDirs,
  expandWildcardPaths,
  fileInside,
  isWildcardPath,
  parseDomainDoc,
  parseIssueTrackerDoc,
  resolveAuthorizedRoots,
  isPathAllowedByRoots,
  slash,
  within,
} from '../catalog.mjs';
import { readConfig } from '../routes.mjs';

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.desktop-data', 'release', 'dist', 'build', 'out', 'target']);
const ACCEPT_TEMP_FILE = /^\.matt-(?:accept|overlay)-.+\.tmp$/;
const WATCH_CONFIG_DOCS = /^(?:.*\/)?agents\/(?:issue-tracker|domain)\.md$/i;

function pathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sameFilename(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function isIgnoredSegment(segment) {
  if (process.platform === 'win32') return IGNORED_DIRS.has(segment.toLowerCase());
  return IGNORED_DIRS.has(segment);
}

function isIgnoredChange(filename) {
  if (filename === null || filename === undefined || filename === '') return false;
  const segments = slash(String(filename)).split('/');
  const base = segments[segments.length - 1] ?? '';
  if (ACCEPT_TEMP_FILE.test(base)) return true;
  return segments.some(isIgnoredSegment);
}

function isWatchConfigDoc(filename) {
  if (filename === null || filename === undefined || filename === '') return false;
  return WATCH_CONFIG_DOCS.test(slash(String(filename)));
}

function normalizeWatchRel(raw) {
  const cleaned = slash(String(raw ?? '').trim()).replace(/\/+$/, '');
  if (!cleaned || cleaned === '.') return null;
  if (path.posix.isAbsolute(cleaned) || /^[a-zA-Z]:/.test(cleaned) || cleaned.startsWith('/')) return null;
  const normalized = path.posix.normalize(cleaned);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null;
  const rel = normalized.replace(/^\.\//, '');
  if (!rel) return null;
  if (rel.split('/').some(segment => !segment || segment === '.' || segment === '..' || isIgnoredSegment(segment))) return null;
  return rel;
}

/**
 * Compute the directories a project watcher should attach to. The project root
 * itself is watched shallowly by the caller; this returns the recursive
 * documentation directories only: tracker roots (`.scratch` and custom
 * `trackerRoots`), `docs` (including `docs/adr` and `docs/agents`) and the
 * resolved inbox/bugs/knowledge directories. Custom per-project `dirs` and
 * task/progress directories are not watched.
 *
 * Pure apart from the injected `isDirectory` predicate: unrelated trees such as
 * `node_modules`, `.git`, `dist` and `build` are never returned, so Linux
 * inotify does not create handles for them.
 */
export function computeWatchTargets({
  root,
  project = {},
  trackerDoc = '',
  domainDoc = '',
  featureDirs = [],
  expandedTrackerRoots = null,
  isDirectory = () => true,
} = {}) {
  if (typeof root !== 'string' || !root.trim()) return { root: '', directories: [] };
  const resolvedRoot = path.resolve(root);
  const existsCache = new Map();
  const isDir = raw => {
    const normalized = normalizeWatchRel(raw);
    if (!normalized) return false;
    if (existsCache.has(normalized)) return existsCache.get(normalized);
    let ok = false;
    try {
      ok = Boolean(isDirectory(path.resolve(resolvedRoot, normalized)));
    } catch {
      ok = false;
    }
    existsCache.set(normalized, ok);
    return ok;
  };

  const declared = parseIssueTrackerDoc(trackerDoc);
  const declaredDirs = declared.dirs ?? {};
  const declaredDomain = parseDomainDoc(domainDoc);

  const candidates = new Set();
  const add = raw => {
    const rel = normalizeWatchRel(raw);
    if (!rel || !isDir(rel)) return;
    candidates.add(rel);
  };

  const configuredRoots = Array.isArray(project?.trackerRoots)
    ? project.trackerRoots.map(normalizeWatchRel).filter(Boolean)
    : [];
  const trackerRoots = configuredRoots.length
    ? (Array.isArray(expandedTrackerRoots) ? expandedTrackerRoots : configuredRoots)
    : ['.scratch', ...(declared.trackerRoots ?? [])];
  for (const rel of trackerRoots) add(rel);
  for (const rel of featureDirs) add(rel === '.' ? 'issues' : rel);
  // A root-level issues directory is never covered by the shallow root watcher.
  add('issues');

  add('docs');
  for (const rel of declaredDomain.adrDirs ?? []) add(rel);
  if (isDir('.matt-deck')) add('.matt-deck');
  else add('.matt-deck/overlays');

  const resolveSingle = (declaredList, defaultList) => {
    for (const raw of [...(declaredList ?? []), ...defaultList]) {
      const rel = normalizeWatchRel(raw);
      if (rel && isDir(rel)) return rel;
    }
    return null;
  };

  add(resolveSingle(declaredDirs.inbox, DEFAULT_INBOX_DIRS));
  add(resolveSingle(declaredDirs.bugs, DEFAULT_BUGS_DIRS));

  const fromTracker = (declaredDirs.knowledge ?? []).map(normalizeWatchRel).filter(Boolean).filter(isDir);
  const knowledge = fromTracker.length
    ? fromTracker
    : DEFAULT_KNOWLEDGE_DIRS.map(normalizeWatchRel).filter(Boolean).filter(isDir);
  for (const rel of knowledge) add(rel);

  const sorted = [...candidates].sort((a, b) => a.length - b.length || a.localeCompare(b));
  const kept = [];
  for (const rel of sorted) {
    if (kept.some(parent => rel === parent || rel.startsWith(parent + '/'))) continue;
    kept.push(rel);
  }
  return { root: resolvedRoot, directories: kept.map(rel => path.resolve(resolvedRoot, rel)) };
}

// A watch-relevant config doc read through the project's authorized boundary:
// a config declared inside an unauthorized external link is not adopted by the
// listener, while one inside a registered mount is read normally. Any failure
// (missing, blocked, unreadable) degrades to "no declaration", matching the
// previous tolerant behavior of the raw read.
async function readWatchConfigDoc(project, key) {
  try {
    const canonical = await fileInside(project.root, CONFIG_CHECK_FILES[key], {
      allowedLinks: Array.isArray(project.allowedLinks) ? project.allowedLinks : [],
    });
    return await fs.promises.readFile(canonical, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Watch registered project documentation directories (recursively) plus a
 * shallow watcher on each project root, and the directory holding the desktop
 * config file. Bursts of changes are debounced into one `onProjectsChanged()`
 * call; config writes re-sync the watched project set and target directories.
 * Missing/unreadable directories and watcher errors are tolerated silently.
 */
/**
 * Canonical signature of config content with `projects` array order normalized.
 * Two configs that differ only in the order of `config.projects` produce the same
 * signature; any project field edit, addition/removal or top-level config change
 * produces a different signature.
 */
export function configContentSignature(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return '';
  const sortedProjects = (Array.isArray(config.projects) ? config.projects : [])
    .map(item => JSON.stringify(item ?? null))
    .sort();
  const rest = { ...config };
  delete rest.projects;
  return JSON.stringify({ rest, projects: sortedProjects });
}

export function createProjectsWatcher({
  configPath,
  appRoot,
  defaultProjectsEnv,
  userOverlaysDir = '',
  onProjectsChanged,
  debounceMs = 600,
  readConfigImpl,
  watchImpl = fs.watch,
} = {}) {
  const loadConfig = readConfigImpl ?? (() => readConfig({ configPath, appRoot, defaultProjectsEnv }));
  const configFile = path.resolve(configPath);
  const configDir = path.dirname(configFile);
  const configBase = path.basename(configFile);
  const projectWatchers = new Map();
  let configWatcher = null;
  let userOverlaysWatcher = null;
  let userOverlaysParentWatcher = null;
  let timer = null;
  let closed = false;
  let syncChain = Promise.resolve();
  let lastConfigSignature = null;

  function scheduleNotify() {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (closed) return;
      try { onProjectsChanged?.(); } catch {}
    }, debounceMs);
  }

  function closeWatcher(watcher) {
    try { watcher.close(); } catch {}
  }

  function closeEntry(entry) {
    for (const watcher of entry.targets.values()) closeWatcher(watcher);
    entry.targets.clear();
  }

  function watchTarget(key, targetPath, recursive) {
    const entry = projectWatchers.get(key);
    if (!entry) return;
    const targetKey = pathKey(targetPath);
    if (entry.targets.has(targetKey)) return;
    let watcher;
    const isCurrent = () => !closed && projectWatchers.get(key)?.targets.get(targetKey) === watcher;
    try {
      watcher = watchImpl(targetPath, { recursive }, (eventType, filename) => {
        if (!isCurrent() || isIgnoredChange(filename)) return;
        const configDoc = recursive && isWatchConfigDoc(filename);
        // Windows recursive fs.watch also emits `change` on ancestor directories
        // whenever a descendant entry changes (including ignored .tmp writes).
        // Directory `change` events carry no independent content change; file
        // edits, renames and deletions still notify through their own event.
        if (eventType === 'change' && filename) {
          fs.stat(path.resolve(targetPath, String(filename)), (error, stat) => {
            if (!isCurrent()) return;
            if (configDoc) void queueSync();
            if (!error && stat.isDirectory()) return;
            scheduleNotify();
          });
          return;
        }
        // New or removed top-level directories change the watched target set;
        // re-resolve so `docs/` or `.scratch/` created after startup is attached.
        if (configDoc || (!recursive && eventType === 'rename')) void queueSync();
        scheduleNotify();
      });
    } catch {
      return;
    }
    watcher.on?.('error', () => {
      const current = projectWatchers.get(key);
      if (current?.targets.get(targetKey) === watcher) current.targets.delete(targetKey);
      closeWatcher(watcher);
    });
    entry.targets.set(targetKey, watcher);
  }

  function watchConfigDir() {
    try {
      configWatcher = watchImpl(configDir, (_eventType, filename) => {
        if (closed) return;
        if (filename !== null && filename !== undefined && filename !== ''
            && !sameFilename(path.basename(String(filename)), configBase)) return;
        // Pure sidebar reorders rewrite deck.json without changing watched
        // targets or catalog data; the renderer already applied the new order
        // locally, so skip the full rescan notification for those writes.
        queueSync().then(result => {
          if (!result?.orderOnlyChange) scheduleNotify();
        }, () => scheduleNotify());
      });
      configWatcher.on?.('error', () => {
        if (configWatcher) closeWatcher(configWatcher);
        configWatcher = null;
      });
    } catch {
      configWatcher = null;
    }
  }

  async function syncProjects() {
    if (closed) return;
    let config;
    try {
      config = await loadConfig();
    } catch {
      return;
    }
    if (closed) return;
    const signature = configContentSignature(config);
    const orderOnlyChange = lastConfigSignature !== null && signature === lastConfigSignature;
    lastConfigSignature = signature;
    const next = new Map();
    for (const project of config?.projects ?? []) {
      if (!project || typeof project.root !== 'string' || !project.root.trim()) continue;
      let real;
      try {
        real = await fs.promises.realpath(path.resolve(project.root.trim()));
        if (!(await fs.promises.stat(real)).isDirectory()) continue;
      } catch {
        continue;
      }
      if (closed) return;
      next.set(pathKey(real), { real, project });
    }
    for (const [key, entry] of projectWatchers) {
      if (next.has(key)) continue;
      projectWatchers.delete(key);
      closeEntry(entry);
    }
    for (const [key, { real, project }] of next) {
      const allowedLinks = Array.isArray(project.allowedLinks) ? project.allowedLinks : [];
      const [trackerDoc, domainDoc] = await Promise.all([
        readWatchConfigDoc(project, 'tracker'),
        readWatchConfigDoc(project, 'domain'),
      ]);
      const configuredRoots = Array.isArray(project.trackerRoots) ? project.trackerRoots.filter(Boolean) : [];
      if (closed) return;
      // The authorization snapshot is resolved once per sync; wildcard tracker
      // expansion and `isDirectory` below share this boundary.
      let boundary = null;
      try {
        boundary = await resolveAuthorizedRoots(real, allowedLinks);
      } catch {
        boundary = null;
      }
      let expandedTrackerRoots = null;
      if (configuredRoots.some(isWildcardPath)) {
        expandedTrackerRoots = [];
        for (const entry of configuredRoots) {
          if (!isWildcardPath(entry)) {
            expandedTrackerRoots.push(entry);
            continue;
          }
          try {
            const { matches } = await expandWildcardPaths(real, [entry], { kind: 'dir', boundary });
            expandedTrackerRoots.push(...matches);
          } catch {}
        }
      }
      const featureDirs = !configuredRoots.length || configuredRoots.includes('.')
        ? await discoverFeatureWatchDirs(real, { allowedLinks }).catch(() => [])
        : [];
      if (closed) return;
      const { root, directories } = computeWatchTargets({
        root: real,
        project,
        trackerDoc,
        domainDoc,
        featureDirs,
        expandedTrackerRoots,
        isDirectory: target => {
          try {
            const canonical = fs.realpathSync(target);
            if (!fs.statSync(canonical).isDirectory()) return false;
            if (within(real, canonical)) return true;
            // A directory link admitted by a registered mount: the logical
            // path sits at or below the mount and the real path stays inside
            // the mount's real root. Sibling links and second-level escapes
            // fall through and stay unwatched.
            const rel = slash(path.relative(real, target));
            if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return false;
            return isPathAllowedByRoots(rel, canonical, boundary, { allowMountItself: true });
          } catch { return false; }
        },
      });
      let entry = projectWatchers.get(key);
      if (!entry) {
        entry = { targets: new Map() };
        projectWatchers.set(key, entry);
      }
      const desired = new Map();
      desired.set(pathKey(root), { target: root, recursive: false });
      for (const dir of directories) {
        const targetKey = pathKey(dir);
        if (targetKey === pathKey(root)) continue;
        desired.set(targetKey, { target: dir, recursive: true });
      }
      for (const [targetKey, watcher] of entry.targets) {
        if (desired.has(targetKey)) continue;
        entry.targets.delete(targetKey);
        closeWatcher(watcher);
      }
      for (const [targetKey, { target, recursive }] of desired) {
        if (entry.targets.has(targetKey)) continue;
        watchTarget(key, target, recursive);
      }
    }
    return { orderOnlyChange };
  }

  function watchUserOverlaysDir() {
    if (!userOverlaysDir || userOverlaysWatcher || closed) return;
    const resolved = path.resolve(userOverlaysDir);
    if (fs.existsSync(resolved)) {
      if (userOverlaysParentWatcher) {
        closeWatcher(userOverlaysParentWatcher);
        userOverlaysParentWatcher = null;
      }
      try {
        userOverlaysWatcher = watchImpl(resolved, { recursive: true }, (_eventType, filename) => {
          if (closed || isIgnoredChange(filename)) return;
          scheduleNotify();
        });
        userOverlaysWatcher.on?.('error', () => {
          if (userOverlaysWatcher) closeWatcher(userOverlaysWatcher);
          userOverlaysWatcher = null;
        });
      } catch {
        userOverlaysWatcher = null;
      }
      return;
    }
    if (userOverlaysParentWatcher) return;
    // Observe only the next missing component, never the entire home tree.
    const meta = path.dirname(resolved);
    const next = fs.existsSync(meta) ? resolved : meta;
    const parent = path.dirname(next);
    const base = path.basename(next);
    if (!parent || parent === resolved || !fs.existsSync(parent)) return;
    try {
      const pending = watchImpl(parent, { recursive: false }, (_eventType, filename) => {
        if (closed || userOverlaysParentWatcher !== pending) return;
        if (filename !== null && filename !== undefined && filename !== ''
            && !sameFilename(path.basename(String(filename)), base)) return;
        userOverlaysParentWatcher = null;
        closeWatcher(pending);
        void queueSync();
        scheduleNotify();
      });
      userOverlaysParentWatcher = pending;
      pending.on?.('error', () => {
        if (userOverlaysParentWatcher !== pending) return;
        closeWatcher(pending);
        userOverlaysParentWatcher = null;
      });
    } catch {
      userOverlaysParentWatcher = null;
    }
  }

  function queueSync() {
    syncChain = syncChain.then(async () => {
      watchUserOverlaysDir();
      return syncProjects();
    }, async () => {
      watchUserOverlaysDir();
      return syncProjects();
    });
    return syncChain;
  }

  // A new feature can appear below an existing, deliberately unwatched
  // parent. Reconcile targets only when the catalog's directory set changes.
  let catalogKey;
  function observeCatalog(projects) {
    const key = JSON.stringify(projects.map(p => [p.id, p.features.map(f => f.id).sort()]));
    if (closed || key === catalogKey) return;
    catalogKey = key;
    return queueSync();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    timer = null;
    for (const entry of projectWatchers.values()) closeEntry(entry);
    projectWatchers.clear();
    if (configWatcher) {
      closeWatcher(configWatcher);
      configWatcher = null;
    }
    if (userOverlaysWatcher) {
      closeWatcher(userOverlaysWatcher);
      userOverlaysWatcher = null;
    }
    if (userOverlaysParentWatcher) {
      closeWatcher(userOverlaysParentWatcher);
      userOverlaysParentWatcher = null;
    }
  }

  watchConfigDir();
  watchUserOverlaysDir();
  const ready = queueSync();
  return { close, refresh: queueSync, observeCatalog, ready };
}
