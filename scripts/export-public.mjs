import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Default source repository: the parent directory of this scripts/ folder. */
const DEFAULT_SOURCE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Public repository boundary: explicit allow-list only (never "walk everything minus blocklist").
 * Root runtime modules are listed by exact file name; directories are recursed with exclusions below.
 */
const PUBLIC_ROOT_DIRS = Object.freeze(['.github', 'desktop', 'docs', 'public', 'scripts', 'test']);
const PUBLIC_ROOT_FILES = Object.freeze([
  '.gitattributes',
  '.gitignore',
  'CONTRIBUTING.md',
  'GLOSSARY.md',
  'LICENSE',
  'app-update.mjs',
  'catalog.mjs',
  'demo-project.mjs',
  'electron-builder.yml',
  'markdown-renderer.mjs',
  'package-lock.json',
  'package.json',
  'query.mjs',
  'roadmap.md',
  'routes.mjs',
  'server.mjs',
  'skills-upstream.mjs',
  'skills.mjs',
  'start-matt-deck.bat',
  'ticket-assessment.mjs',
  'ticket-overlay.mjs',
  'ticket-overlay-protocol.mjs',
]);

// Only the three tracked icon assets are exported from build/, never local seed or build metadata.
const PUBLIC_BUILD_FILES = Object.freeze([
  'build/icon.png',
  'build/trayTemplate.png',
  'build/trayTemplate@2x.png',
]);

/**
 * Public root AGENTS.md source: compiled by `ruler` from `.agents-ruler/sources-public/`
 * into `.agents-ruler/build/AGENTS.md` via `agents.public.json`. Literal `AGENTS.md` files
 * (including the maintainer's private root `AGENTS.md`) remain excluded from collection.
 */
export const PUBLIC_COMPILED_GUIDE = Object.freeze({
  sourceRel: '.agents-ruler/build/AGENTS.md',
  targetRel: 'AGENTS.md',
});

/**
 * Resolve the source-relative path that produced an exported relative path in sourceRoot.
 * Uses the ruler-compiled public guide when present; falls back to targetRel itself when
 * re-exporting an already-exported public checkout (idempotent export).
 */
export function sourceRelFor(targetRel, sourceRoot = DEFAULT_SOURCE_ROOT) {
  if (targetRel === PUBLIC_COMPILED_GUIDE.targetRel) {
    const compiledAbs = path.join(sourceRoot, ...PUBLIC_COMPILED_GUIDE.sourceRel.split('/'));
    if (fs.existsSync(compiledAbs) && fs.lstatSync(compiledAbs).isFile()) {
      return PUBLIC_COMPILED_GUIDE.sourceRel;
    }
  }
  return targetRel;
}

/** Names that are never exported even if nested inside an allow-listed directory. */
const EXCLUDED_NAMES = new Set([
  '.git',
  '.agentic-dev',
  '.agents-ruler',
  '.scratch',
  '.agents',
  '.claude',
  '.codex',
  '.opencode',
  '.zcode',
  '.desktop-data',
  'node_modules',
  'release',
  '__pycache__',
  'agents.md',
  'claude.md',
  '.ds_store',
  'thumbs.db',
]);

function isExcludedRelative(relPosix) {
  const segments = relPosix.split('/');
  if (segments.some(segment => EXCLUDED_NAMES.has(segment.toLowerCase()))) return true;
  const name = segments[segments.length - 1].toLowerCase();
  if (name === 'deck.local.json' || name.startsWith('deck.local.json.')) return true;
  if (name.endsWith('.bak') || /\.py[cdo]$/.test(name)) return true;
  return false;
}

function isPublicRootFile(name) {
  if (PUBLIC_ROOT_FILES.includes(name)) return true;
  // Ticket allow-list pattern `README*` (README.md, README.zh-CN.md, future localized README files).
  return name === 'README' || name.startsWith('README.');
}

/** Recursively collect regular files from an allow-listed directory without following symlinks. */
function walkDirectory(absDir, relDir, out) {
  if (!fs.existsSync(absDir)) return;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) continue;
    const relPosix = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (isExcludedRelative(relPosix)) continue;
    if (entry.isDirectory()) walkDirectory(path.join(absDir, entry.name), relPosix, out);
    else out.push(relPosix);
  }
}

function collectPublicFiles(sourceRoot) {
  const files = [];
  for (const name of fs.readdirSync(sourceRoot)) {
    const abs = path.join(sourceRoot, name);
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    if (!isPublicRootFile(name) || isExcludedRelative(name)) continue;
    files.push(name);
  }
  for (const dir of PUBLIC_ROOT_DIRS) walkDirectory(path.join(sourceRoot, dir), dir, files);
  for (const rel of PUBLIC_BUILD_FILES) {
    const abs = path.join(sourceRoot, ...rel.split('/'));
    if (fs.existsSync(abs) && fs.lstatSync(abs).isFile()) files.push(rel);
  }
  return [...new Set(files)].sort();
}

/**
 * Resolve a path through symlinks even when the final directory does not exist yet:
 * realpath the deepest existing ancestor, then re-join the not-yet-existing segments.
 */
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

/** Validate that outDir can never overlap a drive root, the user home directory, or the source repo. */
function assertSafeTarget(sourceAbs, targetAbs) {
  const canonicalSource = resolveCanonicalPath(sourceAbs);
  const canonicalTarget = resolveCanonicalPath(targetAbs);

  if (path.parse(canonicalTarget).root === canonicalTarget) {
    throw new Error(`Refusing unsafe target (filesystem root): ${targetAbs}`);
  }
  let canonicalHome = path.resolve(os.homedir());
  try { canonicalHome = resolveCanonicalPath(canonicalHome); } catch { /* fall back to lexical home path */ }
  if (isInsideOrEqual(canonicalHome, canonicalTarget)) {
    throw new Error(`Refusing unsafe target (user home directory or one of its ancestors): ${targetAbs}`);
  }
  if (isInsideOrEqual(canonicalTarget, canonicalSource)) {
    throw new Error(`Refusing to export inside (or equal to) the source repository. Target must be completely separate from the source: ${targetAbs}`);
  }
  if (isInsideOrEqual(canonicalSource, canonicalTarget)) {
    throw new Error(`Refusing to export into an ancestor of the source repository. Target must be completely separate from the source: ${targetAbs}`);
  }
}

/** Folders that must never be wiped by --force cleanup (user special folders, system app-data roots). */
function specialCleanupProtectedDirs() {
  const home = path.resolve(os.homedir());
  const candidates = [
    home,
    path.join(home, 'Desktop'),
    path.join(home, 'Downloads'),
    path.join(home, 'Documents'),
  ];
  for (const envKey of ['APPDATA', 'LOCALAPPDATA']) {
    if (process.env[envKey]) candidates.push(path.resolve(process.env[envKey]));
  }
  const canonical = [];
  for (const dir of candidates) {
    try { canonical.push(resolveCanonicalPath(dir)); } catch { canonical.push(dir); }
  }
  return canonical;
}

function prepareTargetDirectory(targetAbs, force) {
  if (fs.existsSync(targetAbs)) {
    if (fs.lstatSync(targetAbs).isSymbolicLink()) {
      throw new Error(`Refusing to export into a symbolic link / junction target directory: ${targetAbs}`);
    }
    if (!fs.statSync(targetAbs).isDirectory()) {
      throw new Error(`Export target exists and is not a directory: ${targetAbs}`);
    }
    if (force) {
      if (fs.existsSync(path.join(targetAbs, '.git'))) {
        throw new Error(`Refusing to clean a Git repository working tree (.git present) with --force: ${targetAbs}`);
      }
      const canonicalTarget = resolveCanonicalPath(targetAbs);
      if (specialCleanupProtectedDirs().some(dir => path.relative(canonicalTarget, dir) === '')) {
        throw new Error(`Refusing to clean user special or protected folder with --force: ${targetAbs}`);
      }
    }
    const children = fs.readdirSync(targetAbs);
    if (children.length > 0) {
      if (!force) {
        throw new Error(`Target directory is not empty: ${targetAbs}. Choose a new/empty directory or pass --force to rebuild it.`);
      }
      for (const child of children) {
        fs.rmSync(path.join(targetAbs, child), { recursive: true, force: true });
      }
    }
  }
  fs.mkdirSync(targetAbs, { recursive: true });
}

/**
 * Export the public whitelist from sourceRoot into outDir.
 * Source files are only read; target directories are created on demand.
 */
export function exportPublic({ sourceRoot = DEFAULT_SOURCE_ROOT, outDir, dryRun = false, force = false } = {}) {
  if (!outDir || typeof outDir !== 'string') throw new Error('outDir is required');
  const sourceAbs = path.resolve(sourceRoot);
  const targetAbs = path.resolve(outDir);
  if (!fs.existsSync(sourceAbs) || !fs.statSync(sourceAbs).isDirectory()) {
    throw new Error(`Source directory does not exist: ${sourceAbs}`);
  }
  assertSafeTarget(sourceAbs, targetAbs);

  const collected = collectPublicFiles(sourceAbs);
  const files = [...collected];
  const guideTargetRel = PUBLIC_COMPILED_GUIDE.targetRel;
  const guideSourceAbs = path.join(sourceAbs, ...sourceRelFor(guideTargetRel, sourceAbs).split('/'));
  if (!files.includes(guideTargetRel) && fs.existsSync(guideSourceAbs) && fs.lstatSync(guideSourceAbs).isFile()) {
    files.push(guideTargetRel);
    files.sort();
  }
  const entries = files.map(rel => {
    const fromRel = sourceRelFor(rel, sourceAbs);
    return {
      rel,
      from: path.join(sourceAbs, ...fromRel.split('/')),
      to: path.join(targetAbs, ...rel.split('/')),
    };
  });
  const totalBytes = entries.reduce((sum, entry) => sum + fs.statSync(entry.from).size, 0);
  const byArea = {};
  for (const rel of files) {
    const slash = rel.indexOf('/');
    const area = slash === -1 ? '(root)' : `${rel.slice(0, slash)}/`;
    byArea[area] = (byArea[area] || 0) + 1;
  }

  if (!dryRun) {
    prepareTargetDirectory(targetAbs, force);
    for (const entry of entries) {
      fs.mkdirSync(path.dirname(entry.to), { recursive: true });
      fs.copyFileSync(entry.from, entry.to);
    }
  }

  return {
    sourceRoot: sourceAbs,
    outDir: targetAbs,
    dryRun: Boolean(dryRun),
    force: Boolean(force),
    fileCount: files.length,
    totalBytes,
    byArea,
    files,
  };
}

export const usageText = `Usage: node scripts/export-public.mjs --out <dir> [--dry-run] [--force] [--source <dir>]`;

export function formatSummary(summary) {
  const lines = [
    summary.dryRun ? 'Dry run: no files were written.' : 'Public export completed.',
    `Source: ${summary.sourceRoot}`,
    `Target: ${summary.outDir}`,
    `Total files: ${summary.fileCount} (${summary.totalBytes} bytes)`,
    'By area:',
    ...Object.entries(summary.byArea)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([area, count]) => `  ${area}: ${count}`),
    summary.dryRun ? 'Planned files:' : 'Exported files:',
    ...summary.files.map(rel => `  ${rel}`),
  ];
  return lines.join('\n');
}

export function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--out' || arg === '--source') {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        console.error(`Missing value for ${arg}: expected a directory path.\n${usageText}`);
        return 1;
      }
      i += 1;
      if (arg === '--out') options.outDir = value;
      else options.sourceRoot = value;
    }
    else if (arg === '--help' || arg === '-h') {
      console.log(usageText);
      return 0;
    } else {
      console.error(`Unknown argument: ${arg}\n${usageText}`);
      return 1;
    }
  }
  if (!options.outDir) {
    console.error(`Missing required --out <dir>.\n${usageText}`);
    return 1;
  }
  try {
    const summary = exportPublic(options);
    console.log(formatSummary(summary));
    return 0;
  } catch (error) {
    console.error(`Export failed: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
