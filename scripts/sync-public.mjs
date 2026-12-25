import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exportPublic } from './export-public.mjs';

/** Default source workspace: parent directory of this scripts/ folder. */
export const DEFAULT_SOURCE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/** Expected public GitHub repository when --expect-remote is not supplied. */
export const DEFAULT_EXPECTED_REMOTE = 'lujian101/matt-deck';
/** Allowed version tag pattern, e.g. v0.1.0 or v1.0.0-beta.1. */
export const TAG_PATTERN = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export const usageText = [
  'Usage: node scripts/sync-public.mjs --target <public-git-dir> [options]',
  '',
  'Options:',
  '  --target <dir>        Existing public Git working tree to sync into (or env MATT_DECK_PUBLIC_DIR)',
  '  --message <msg>       Commit subject (default: "Release <tag>" when --tag is set, else "Sync public files")',
  '  --push                Push current HEAD to origin after committing (and push --tag ref if given)',
  '  --tag <vX.Y.Z>        Tag HEAD; must equal v + package.json version and not exist locally or on origin',
  '  --dry-run             Read-only preview of added/modified/deleted files; never touches target',
  '  --no-commit           Mirror files and run checks only; skip git add/commit/tag/push',
  '  --skip-tests          Skip npm ci / npm run check / npm test verification in target',
  '  --allow-dirty         Allow syncing into a target working tree that already has uncommitted changes',
  '  --expect-remote <url> Override expected origin remote URL instead of the default GitHub repository',
  '  -h, --help            Show this help and exit',
].join('\n');

function toPosix(value) {
  return value.replace(/\\/g, '/');
}

/** Resolve a path through symlinks even when trailing segments do not exist yet. */
function resolveCanonicalPath(absPath) {
  let current = absPath;
  const pending = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    pending.unshift(path.basename(current));
    current = parent;
  }
  const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current;
  return path.resolve(realBase, ...pending);
}

function isInsideOrEqual(candidate, container) {
  const rel = path.relative(container, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function assertSafeTargetPath(sourceAbs, targetAbs) {
  if (!fs.existsSync(targetAbs)) {
    throw new Error(`Target directory does not exist: ${targetAbs}`);
  }
  if (fs.lstatSync(targetAbs).isSymbolicLink()) {
    throw new Error(`Refusing symbolic link / junction target directory: ${targetAbs}`);
  }
  if (!fs.statSync(targetAbs).isDirectory()) {
    throw new Error(`Target exists and is not a directory: ${targetAbs}`);
  }
  if (!fs.existsSync(path.join(targetAbs, '.git'))) {
    throw new Error(`Target is not a Git working tree (.git missing): ${targetAbs}`);
  }

  const canonicalSource = resolveCanonicalPath(sourceAbs);
  const canonicalTarget = resolveCanonicalPath(targetAbs);
  if (isInsideOrEqual(canonicalTarget, canonicalSource) || isInsideOrEqual(canonicalSource, canonicalTarget)) {
    throw new Error(`Target and source repositories must be separate and non-overlapping: target=${targetAbs} source=${sourceAbs}`);
  }
  const driveRoot = path.parse(canonicalTarget).root;
  if (driveRoot === canonicalTarget) {
    throw new Error(`Refusing filesystem root as target: ${targetAbs}`);
  }
}

/**
 * Normalize a remote URL for comparison:
 * - scp-style git@host:owner/repo.git, ssh://, https://, git:// -> host/owner/repo (lowercase, no .git)
 * - local filesystem path -> resolved absolute posix path (lowercased on Windows)
 */
export function normalizeRemoteUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  const scpMatch = value.match(/^[^@/\s]+@([^:/\s]+):(.+)$/);
  if (scpMatch) {
    const rest = scpMatch[2].replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
    return `${scpMatch[1].toLowerCase()}/${rest.toLowerCase()}`;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const rest = decodeURIComponent(url.pathname).replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
      return `${url.hostname.toLowerCase()}/${rest.toLowerCase()}`;
    } catch {
      return value.toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '');
    }
  }
  if (/^(?!\.)(?!.*:)[^/\\\s]+\/[^/\\\s]+(?:\.git)?$/.test(value) && !fs.existsSync(value)) {
    // owner/repo shorthand (not an existing local directory)
    return value.replace(/\.git$/, '').toLowerCase();
  }
  const resolved = toPosix(path.resolve(value)).replace(/\/+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function remoteMatches(actualUrl, expectedUrl) {
  const actual = normalizeRemoteUrl(actualUrl);
  const expected = normalizeRemoteUrl(expectedUrl);
  if (!actual || !expected) return false;
  if (actual === expected) return true;
  // Default GitHub repo shorthand also accepts full github.com/<owner>/<repo> normalization and vice versa.
  const bareExpected = expected.startsWith('github.com/') ? expected.slice('github.com/'.length) : expected;
  const bareActual = actual.startsWith('github.com/') ? actual.slice('github.com/'.length) : actual;
  return actual.startsWith('github.com/') || expected.startsWith('github.com/') ? bareActual === bareExpected : false;
}

function runGit(target, args, { allowFail = false } = {}) {
  const result = spawnSync('git', ['-C', target, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0 && !allowFail) {
    const detail = String(result.stderr || result.stdout || result.error?.message || '').trim();
    throw new Error(`git ${args.join(' ')} failed (exit ${result.status ?? 'unknown'}): ${detail}`);
  }
  return result;
}

function getOriginUrl(target) {
  const result = runGit(target, ['remote', 'get-url', 'origin'], { allowFail: true });
  if (result.status !== 0) return null;
  return String(result.stdout || '').trim() || null;
}

function assertRemoteAllowed({ target, push, expectRemote }) {
  if (!push && !expectRemote) return;
  const actual = getOriginUrl(target);
  if (!actual) {
    throw new Error(`Target repository has no 'origin' remote; configure origin before --push / --expect-remote: ${target}`);
  }
  const expected = expectRemote || DEFAULT_EXPECTED_REMOTE;
  if (!remoteMatches(actual, expected)) {
    throw new Error(`Refusing remote mismatch: origin is "${actual}", expected "${expected}". Pass --expect-remote to override deliberately.`);
  }
}

function assertTagAvailable(target, tag, expectedVersion, { checkRemote = false } = {}) {
  if (!TAG_PATTERN.test(tag)) {
    throw new Error(`Invalid tag "${tag}": expected semantic version tag like v0.1.0`);
  }
  const expectedTag = `v${expectedVersion}`;
  if (tag !== expectedTag) {
    throw new Error(`Tag "${tag}" does not match package.json version ${expectedVersion} (expected "${expectedTag}"). Bump package.json version first.`);
  }
  const local = runGit(target, ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true });
  if (local.status === 0) {
    throw new Error(`Tag ${tag} already exists in local repository`);
  }
  if (checkRemote && getOriginUrl(target)) {
    const remote = runGit(target, ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { allowFail: true });
    if (remote.status !== 0) {
      throw new Error(`Could not verify tag ${tag} on origin: ${String(remote.stderr || '').trim()}`);
    }
    if (String(remote.stdout || '').trim()) {
      throw new Error(`Tag ${tag} already exists on origin`);
    }
  }
}

function sha256FileOrNull(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** List tracked and untracked non-ignored files in target via git (respects target .gitignore). */
export function listTargetFiles(target) {
  const result = runGit(target, ['ls-files', '-co', '--exclude-standard', '-z']);
  return String(result.stdout || '')
    .split('\0')
    .filter(Boolean)
    .map(toPosix)
    .sort();
}

/** Compute added/modified/deleted relative posix paths between export manifest and target files. */
export function computeMirrorDiff({ target, exportDir, manifestFiles }) {
  const manifestSet = new Set(manifestFiles);
  const existingFiles = listTargetFiles(target);
  const existingSet = new Set(existingFiles);

  const toDelete = existingFiles.filter(rel => !manifestSet.has(rel)).sort();
  const toAdd = [];
  const toModify = [];
  for (const rel of manifestFiles) {
    const targetFile = path.join(target, ...rel.split('/'));
    if (!existingSet.has(rel) || !fs.existsSync(targetFile)) {
      toAdd.push(rel);
      continue;
    }
    const srcBuf = fs.readFileSync(path.join(exportDir, ...rel.split('/')));
    const dstBuf = fs.readFileSync(targetFile);
    if (!srcBuf.equals(dstBuf)) toModify.push(rel);
  }
  toAdd.sort();
  toModify.sort();
  return { toAdd, toModify, toDelete };
}

function pruneEmptyDirsUpwards(startDir, stopDir) {
  let current = startDir;
  const stop = path.resolve(stopDir);
  while (path.resolve(current) !== stop && isInsideOrEqual(current, stop)) {
    try {
      if (fs.readdirSync(current).length !== 0) break;
      fs.rmdirSync(current);
    } catch {
      break;
    }
    current = path.dirname(current);
  }
}

function applyMirror({ target, exportDir, manifestFiles, diff }) {
  for (const rel of diff.toDelete) {
    const abs = path.join(target, ...rel.split('/'));
    fs.rmSync(abs, { force: true });
    pruneEmptyDirsUpwards(path.dirname(abs), target);
  }
  for (const rel of manifestFiles) {
    const src = path.join(exportDir, ...rel.split('/'));
    const dst = path.join(target, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function runShellScript(command, cwd) {
  // Fixed command literals only ('npm ci', 'npm run check', 'npm test') — never interpolate user input.
  const result = spawnSync(command, { cwd, shell: true, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`Verification command failed in ${cwd}: ${command} (exit code ${result.status ?? 'unknown'})`);
  }
}

function runTargetVerification(target, needsInstall) {
  if (needsInstall) runShellScript('npm ci', target);
  runShellScript('npm run check', target);
  runShellScript('npm test', target);
}

function commitAndRelease({ target, message, push, tag }) {
  runGit(target, ['add', '-A']);
  const staged = runGit(target, ['diff', '--cached', '--quiet'], { allowFail: true });
  if (staged.status !== 0 && staged.status !== 1) {
    throw new Error(`git diff --cached --quiet failed: ${String(staged.stderr || '').trim()}`);
  }
  const hasChanges = staged.status === 1;
  const commitMessage = message || (tag ? `Release ${tag}` : 'Sync public files');
  if (hasChanges) {
    runGit(target, ['-c', 'commit.gpgsign=false', 'commit', '-m', commitMessage]);
  }
  if (tag) {
    runGit(target, ['-c', 'tag.gpgsign=false', 'tag', tag]);
  }
  let pushedBranch = false;
  let pushedTag = false;
  if (push) {
    runGit(target, ['push', 'origin', 'HEAD']);
    pushedBranch = true;
    if (tag) {
      runGit(target, ['push', 'origin', `refs/tags/${tag}`]);
      pushedTag = true;
    }
  }
  return { committed: hasChanges, commitMessage: hasChanges ? commitMessage : null, pushedBranch, pushedTag };
}

/**
 * One-way sync public allow-list files from sourceRoot into an existing public Git working tree.
 * Never writes to sourceRoot, never touches target .git, and preserves git-ignored target files.
 */
export function syncPublic({
  sourceRoot = DEFAULT_SOURCE_ROOT,
  targetDir,
  target,
  message,
  push = false,
  tag = null,
  dryRun = false,
  noCommit = false,
  skipTests = false,
  allowDirty = false,
  expectRemote,
} = {}) {
  const rawTarget = targetDir || target;
  if (!rawTarget || typeof rawTarget !== 'string' || !rawTarget.trim()) {
    throw new Error('targetDir is required (pass --target <dir>)');
  }
  if (tag && noCommit) {
    throw new Error('--tag cannot be combined with --no-commit');
  }
  if (push && noCommit) {
    throw new Error('--push cannot be combined with --no-commit');
  }

  const sourceAbs = path.resolve(sourceRoot);
  const targetAbs = path.resolve(rawTarget);
  if (!fs.existsSync(sourceAbs) || !fs.statSync(sourceAbs).isDirectory()) {
    throw new Error(`Source directory does not exist: ${sourceAbs}`);
  }
  assertSafeTargetPath(sourceAbs, targetAbs);

  const dirty = String(runGit(targetAbs, ['status', '--porcelain']).stdout || '').trim().length > 0;
  if (dirty && !allowDirty && !dryRun) {
    throw new Error(`Target working tree has uncommitted changes: ${targetAbs}. Commit/stash them first or pass --allow-dirty deliberately.`);
  }

  assertRemoteAllowed({ target: targetAbs, push: Boolean(push), expectRemote });

  const sourcePkg = JSON.parse(fs.readFileSync(path.join(sourceAbs, 'package.json'), 'utf8'));
  if (tag && !dryRun) {
    assertTagAvailable(targetAbs, tag, sourcePkg.version, { checkRemote: Boolean(push) });
  } else if (tag) {
    if (!TAG_PATTERN.test(tag)) throw new Error(`Invalid tag "${tag}": expected semantic version tag like v0.1.0`);
    if (tag !== `v${sourcePkg.version}`) {
      throw new Error(`Tag "${tag}" does not match package.json version ${sourcePkg.version} (expected "v${sourcePkg.version}")`);
    }
  }

  const lockBefore = sha256FileOrNull(path.join(targetAbs, 'package-lock.json'));
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-sync-tmp-'));
  const exportOut = path.join(tmpRoot, 'export');

  try {
    const summary = exportPublic({ sourceRoot: sourceAbs, outDir: exportOut });
    const diff = computeMirrorDiff({ target: targetAbs, exportDir: exportOut, manifestFiles: summary.files });

    if (dryRun) {
      return {
        dryRun: true,
        sourceRoot: sourceAbs,
        targetDir: targetAbs,
        dirtyTarget: dirty,
        fileCount: summary.fileCount,
        diff,
        committed: false,
        pushedBranch: false,
        pushedTag: false,
        tag: tag || null,
        exportTempDir: exportOut,
      };
    }

    applyMirror({ target: targetAbs, exportDir: exportOut, manifestFiles: summary.files, diff });

    if (!skipTests) {
      const lockAfter = sha256FileOrNull(path.join(targetAbs, 'package-lock.json'));
      const needsInstall = !fs.existsSync(path.join(targetAbs, 'node_modules')) || lockBefore !== lockAfter;
      runTargetVerification(targetAbs, needsInstall);
    }

    const outcome = noCommit
      ? { committed: false, commitMessage: null, pushedBranch: false, pushedTag: false }
      : commitAndRelease({ target: targetAbs, message, push: Boolean(push), tag: tag || null });

    return {
      dryRun: false,
      sourceRoot: sourceAbs,
      targetDir: targetAbs,
      dirtyTarget: dirty,
      fileCount: summary.fileCount,
      diff,
      ...outcome,
      tag: tag || null,
      exportTempDir: exportOut,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function formatSyncSummary(result) {
  const { diff } = result;
  if (result.dryRun) {
    return [
      'Dry run: no files were written in target.',
      `Source: ${result.sourceRoot}`,
      `Target: ${result.targetDir}`,
      result.dirtyTarget ? 'Note: target working tree currently has uncommitted changes (real sync requires --allow-dirty).' : 'Target working tree is clean.',
      `Manifest files: ${result.fileCount}`,
      `Planned additions: ${diff.toAdd.length}`,
      ...diff.toAdd.map(rel => `  + ${rel}`),
      `Planned modifications: ${diff.toModify.length}`,
      ...diff.toModify.map(rel => `  ~ ${rel}`),
      `Planned deletions: ${diff.toDelete.length}`,
      ...diff.toDelete.map(rel => `  - ${rel}`),
      result.tag ? `Planned tag: ${result.tag}` : 'Planned tag: (none)',
    ].join('\n');
  }
  return [
    'Public sync completed.',
    `Target: ${result.targetDir}`,
    `Manifest files: ${result.fileCount}`,
    `Changes — added: ${diff.toAdd.length}, modified: ${diff.toModify.length}, deleted: ${diff.toDelete.length}`,
    result.committed ? `Committed: ${result.commitMessage}` : 'Committed: (no new commit)',
    result.pushedBranch ? 'Pushed HEAD to origin' : 'Pushed HEAD to origin: (not requested)',
    result.tag ? `Tag: ${result.tag} (pushed: ${result.pushedTag ? 'yes' : 'no'})` : 'Tag: (none)',
  ].join('\n');
}

export function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  const valueFlags = new Map([
    ['--target', 'targetDir'],
    ['--message', 'message'],
    ['--tag', 'tag'],
    ['--expect-remote', 'expectRemote'],
  ]);
  const boolFlags = new Map([
    ['--push', 'push'],
    ['--dry-run', 'dryRun'],
    ['--no-commit', 'noCommit'],
    ['--skip-tests', 'skipTests'],
    ['--allow-dirty', 'allowDirty'],
  ]);

  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(usageText);
      return 0;
    }
    if (boolFlags.has(arg)) {
      options[boolFlags.get(arg)] = true;
      continue;
    }
    if (valueFlags.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        console.error(`Missing value for ${arg}: expected a non-empty value not starting with --.\n${usageText}`);
        return 1;
      }
      options[valueFlags.get(arg)] = value;
      i += 1;
      continue;
    }
    console.error(`Unknown argument: ${arg}\n${usageText}`);
    return 1;
  }

  if (!options.targetDir && env.MATT_DECK_PUBLIC_DIR) options.targetDir = env.MATT_DECK_PUBLIC_DIR;
  if (!options.targetDir) {
    console.error(`Missing required --target <dir> (or MATT_DECK_PUBLIC_DIR).\n${usageText}`);
    return 1;
  }

  try {
    const result = syncPublic(options);
    console.log(formatSyncSummary(result));
    return 0;
  } catch (error) {
    console.error(`Sync failed: ${error?.message || String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
