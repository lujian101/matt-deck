import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exportPublic, sourceRelFor } from '../scripts/export-public.mjs';

const ROOT_PUBLIC_FILES = [
  '.gitattributes',
  '.gitignore',
  'CONTRIBUTING.md',
  'GLOSSARY.md',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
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
];

function writeFixtureFile(root, relative, content = `content of ${relative}\n`) {
  const target = path.join(root, ...relative.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function makeSourceFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-export-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sourceRoot = path.join(base, 'source');
  const outDir = path.join(base, 'out');
  fs.mkdirSync(sourceRoot, { recursive: true });

  const expected = new Set(ROOT_PUBLIC_FILES);
  for (const file of ROOT_PUBLIC_FILES) writeFixtureFile(sourceRoot, file);
  // Public root AGENTS.md comes from ruler-compiled build output, never from a literal AGENTS.md source file.
  writeFixtureFile(sourceRoot, '.agents-ruler/build/AGENTS.md', 'PUBLIC COMPILED AGENT GUIDE\n');
  writeFixtureFile(sourceRoot, 'AGENTS.md', 'PRIVATE root AGENTS.md\n');
  expected.add('AGENTS.md');

  const nestedPublic = [
    '.github/workflows/ci.yml',
    '.github/workflows/release.yml',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
    'build/icon.png',
    'build/trayTemplate.png',
    'build/trayTemplate@2x.png',
    'desktop/main.mjs',
    'desktop/preload.cjs',
    'docs/adr/0001-docked-panel-replaces-document-modal.md',
    'docs/agents/issue-tracker.md',
    'public/index.html',
    'public/app.js',
    'public/style.css',
    'public/locales/zh-CN.mjs',
    'scripts/make-icon.mjs',
    'scripts/prepare-build.mjs',
    'test/sample.test.mjs',
    'test/support/sample-project.mjs',
  ];
  for (const file of nestedPublic) {
    writeFixtureFile(sourceRoot, file);
    expected.add(file);
  }

  // Private process directories and machine-local files that must never be exported.
  const decoys = [
    '.agentic-dev/log.md',
    '.agentic-dev/tasks/demo/progress.md',
    '.agents-ruler/sources/01-project/default.md',
    '.scratch/feat/spec.md',
    '.agents/skills/private-skill/SKILL.md',
    '.claude/settings.local.json',
    '.codex/config.toml',
    '.opencode/config.json',
    '.zcode/config.json',
    'AGENTS.md.bak',
    'CLAUDE.md',
    'CLAUDE.md.bak',
    'deck.local.json',
    'deck.local.json.12345.tmp',
    '.desktop-data/deck.json',
    'release/win-unpacked/MattDeck.exe',
    'node_modules/markdown-it/package.json',
    'build/seed-deck.json',
    'build/build-info.json',
    'build/local-preview.png',
    'docs/notes.md.bak',
    'docs/AGENTS.md',
    'public/nested/CLAUDE.md',
    'docs/.DS_Store',
    'docs/__pycache__/helper.cpython-312.pyc',
    'scripts/helper.py.bak',
    'test/.scratch-temp.bak',
    'public/deck.local.json',
    'private-helper.mjs',
    'scratch-note.pyo',
    'tools/helper.pyd',
  ];
  for (const file of decoys) writeFixtureFile(sourceRoot, file, `PRIVATE ${file}\n`);

  // A directory symlink inside a whitelisted directory must never be followed.
  const outsideSecret = path.join(base, 'outside-secret');
  fs.mkdirSync(outsideSecret, { recursive: true });
  writeFixtureFile(outsideSecret, 'secret.txt', 'outside private secret\n');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(outsideSecret, path.join(sourceRoot, 'public', 'linked-secret'), 'junction');
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }

  return { base, sourceRoot, outDir, expected: [...expected].sort(), decoys, symlinkCreated };
}

function snapshotTree(root) {
  const result = {};
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) result[rel] = 'symlink';
      else if (entry.isDirectory()) {
        result[rel] = 'dir';
        walk(full);
      } else {
        result[rel] = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  };
  walk(root);
  return result;
}

function listExportedFiles(outDir) {
  const files = [];
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      assert.equal(entry.isSymbolicLink(), false, `exported tree must not contain symlinks: ${full}`);
      const rel = path.relative(outDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) walk(full);
      else files.push(rel);
    }
  };
  walk(outDir);
  return files.sort();
}

test('exportPublic copies only whitelisted public files, excludes private directories and backups, and never modifies source', t => {
  const { sourceRoot, outDir, expected, decoys, symlinkCreated } = makeSourceFixture(t);
  if (!symlinkCreated) t.diagnostic('directory symlinks unavailable in this environment; other exclusion checks still run');
  const before = snapshotTree(sourceRoot);

  const summary = exportPublic({ sourceRoot, outDir });

  assert.equal(summary.dryRun, false);
  assert.deepEqual(summary.files, expected, 'summary lists the exact expected public files');
  assert.equal(summary.fileCount, expected.length);
  assert.ok(summary.totalBytes > 0);
  assert.deepEqual(listExportedFiles(outDir), expected, 'on-disk exported tree matches the whitelist exactly');

  for (const decoy of decoys) {
    assert.equal(fs.existsSync(path.join(outDir, ...decoy.split('/'))), false, `private item must not be exported: ${decoy}`);
  }
  assert.equal(fs.existsSync(path.join(outDir, 'build')), true, 'explicit build icon files are exported');
  assert.equal(fs.existsSync(path.join(outDir, 'build', 'seed-deck.json')), false, 'local seed is not exported');
  assert.equal(fs.existsSync(path.join(outDir, 'public', 'linked-secret')), false, 'symlinked directory is not followed');
  assert.equal(
    fs.readFileSync(path.join(outDir, 'AGENTS.md'), 'utf8'),
    'PUBLIC COMPILED AGENT GUIDE\n',
    'exported root AGENTS.md is the ruler-compiled public guide, never the private root AGENTS.md decoy',
  );
  assert.equal(fs.existsSync(path.join(outDir, '.agents-ruler')), false, '.agents-ruler directory (including build output) is never exported as a directory');
  assert.equal(fs.existsSync(path.join(outDir, 'docs', 'AGENTS.md')), false, 'nested docs/AGENTS.md decoy stays excluded');

  assert.deepEqual(snapshotTree(sourceRoot), before, 'source repository content is unchanged');
});

test('re-exporting an already-exported public checkout without ruler build dir re-exports root AGENTS.md unchanged (idempotent)', t => {
  const { sourceRoot, outDir } = makeSourceFixture(t);
  // Simulate a public checkout: remove ruler workspace entirely, leave exported root AGENTS.md as public guide.
  fs.rmSync(path.join(sourceRoot, '.agents-ruler'), { recursive: true, force: true });
  writeFixtureFile(sourceRoot, 'AGENTS.md', '# Public Root Guide Already Exported\n');

  assert.equal(sourceRelFor('AGENTS.md', sourceRoot), 'AGENTS.md');
  const summary = exportPublic({ sourceRoot, outDir });
  assert.ok(summary.files.includes('AGENTS.md'));
  assert.equal(fs.readFileSync(path.join(outDir, 'AGENTS.md'), 'utf8'), '# Public Root Guide Already Exported\n');
  assert.equal(fs.existsSync(path.join(outDir, '.agents-ruler')), false);
});

test('dry-run returns the full manifest without creating or touching the target directory', t => {
  const { sourceRoot, outDir, expected } = makeSourceFixture(t);
  const before = snapshotTree(sourceRoot);

  const missingSummary = exportPublic({ sourceRoot, outDir, dryRun: true });
  assert.equal(missingSummary.dryRun, true);
  assert.deepEqual(missingSummary.files, expected);
  assert.equal(fs.existsSync(outDir), false, 'dry-run never creates a missing target directory');

  const emptyTarget = path.join(path.dirname(outDir), 'empty-target');
  fs.mkdirSync(emptyTarget);
  exportPublic({ sourceRoot, outDir: emptyTarget, dryRun: true });
  assert.deepEqual(fs.readdirSync(emptyTarget), [], 'dry-run leaves an existing empty target empty');

  const nonEmptyTarget = path.join(path.dirname(outDir), 'non-empty-target');
  writeFixtureFile(nonEmptyTarget, 'keep-me.txt', 'original sentinel\n');
  writeFixtureFile(nonEmptyTarget, '.scratch/decoy.md', 'existing decoy\n');
  const beforeTarget = snapshotTree(nonEmptyTarget);
  const preview = exportPublic({ sourceRoot, outDir: nonEmptyTarget, dryRun: true, force: true });
  assert.deepEqual(preview.files, expected);
  assert.deepEqual(snapshotTree(nonEmptyTarget), beforeTarget, 'dry-run with force writes and deletes nothing');
  assert.deepEqual(snapshotTree(sourceRoot), before);
});

test('non-empty target is refused by default and clean-rebuilt only with explicit force', t => {
  const { sourceRoot, outDir, expected } = makeSourceFixture(t);

  // A repeat export into the same directory refuses by default and keeps existing bytes intact.
  exportPublic({ sourceRoot, outDir });
  writeFixtureFile(outDir, '.scratch/stale-decoy.md', 'stale decoy\n');
  writeFixtureFile(outDir, 'stale-local-note.txt', 'user note\n');
  const populatedSnapshot = snapshotTree(outDir);
  assert.throws(() => exportPublic({ sourceRoot, outDir }), /not empty/i);
  assert.deepEqual(snapshotTree(outDir), populatedSnapshot, 'refused export must not write or delete anything');

  // With explicit force on an already-safe target, rebuild produces the exact public tree.
  const forced = exportPublic({ sourceRoot, outDir, force: true });
  assert.deepEqual(forced.files, expected);
  assert.deepEqual(listExportedFiles(outDir), expected, 'force removes stale files so no decoys survive');
  assert.equal(fs.existsSync(path.join(outDir, '.scratch')), false);

  // Existing non-directory target is refused even with force.
  const fileTarget = path.join(path.dirname(outDir), 'plain-file');
  fs.writeFileSync(fileTarget, 'not a directory');
  assert.throws(() => exportPublic({ sourceRoot, outDir: fileTarget, force: true }), /not a directory|file/i);
  assert.equal(fs.readFileSync(fileTarget, 'utf8'), 'not a directory');
});

test('target safety guards reject overlapping paths, drive roots, and home directories before any write', t => {
  const { sourceRoot, outDir } = makeSourceFixture(t);
  const base = path.dirname(sourceRoot);
  const sourceBefore = snapshotTree(sourceRoot);

  const forbiddenTargets = [
    sourceRoot,                               // same as source
    path.join(sourceRoot, 'public-export'),   // inside source
    base,                                     // ancestor of source (contains source dir)
    path.parse(sourceRoot).root,              // filesystem / drive root
    os.homedir(),                             // user home directory
  ];
  for (const target of forbiddenTargets) {
    for (const force of [false, true]) {
      assert.throws(
        () => exportPublic({ sourceRoot, outDir: target, force }),
        /separate|source|unsafe|refus/i,
        `must refuse target=${target} force=${force}`,
      );
    }
  }

  assert.deepEqual(snapshotTree(sourceRoot), sourceBefore, 'refused overlapping targets leave source untouched');
  assert.equal(fs.existsSync(outDir), false, 'normal export target in fixture base was never created by refusals');
});

test('overlap guards resolve real paths so symlinked ancestors cannot disguise source overlap', t => {
  const { base, sourceRoot } = makeSourceFixture(t);
  const aliasParent = path.join(base, 'alias-to-source-parent');
  try {
    fs.symlinkSync(base, aliasParent, 'junction');
  } catch {
    t.skip('directory links are unavailable in this environment');
    return;
  }
  const disguisedInside = path.join(aliasParent, 'source', 'nested-out');
  assert.throws(() => exportPublic({ sourceRoot, outDir: disguisedInside, dryRun: true }), /separate|source|refus/i);
});

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'export-public.mjs');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], { encoding: 'utf8', ...options });
}

test('CLI supports --out, --dry-run, --force, --source and reports a readable summary', t => {
  const { sourceRoot, outDir, expected } = makeSourceFixture(t);

  const dry = runCli(['--source', sourceRoot, '--out', outDir, '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: no files were written\./);
  assert.ok(dry.stdout.includes(`Total files: ${expected.length} (`));
  for (const rel of ['server.mjs', 'markdown-renderer.mjs', 'ticket-assessment.mjs', 'public/index.html', 'build/icon.png']) {
    assert.ok(dry.stdout.includes(`  ${rel}\n`), `summary lists ${rel}`);
  }
  assert.equal(fs.existsSync(outDir), false, 'CLI dry-run leaves no target directory');

  const first = runCli(['--source', sourceRoot, '--out', outDir]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Public export completed\./);
  assert.deepEqual(listExportedFiles(outDir), expected);

  // Repeat without --force refuses via non-zero exit code; with --force it rebuilds cleanly.
  writeFixtureFile(outDir, 'AGENTS.md.bak', 'stale backup');
  const refused = runCli(['--source', sourceRoot, '--out', outDir]);
  assert.notEqual(refused.status, 0, 'repeat export into non-empty target exits non-zero');
  assert.match(refused.stderr, /not empty/i);

  const forced = runCli(['--source', sourceRoot, '--out', outDir, '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(fs.existsSync(path.join(outDir, 'AGENTS.md.bak')), false);

  // Overlap and missing --out fail with non-zero exit code and clear message.
  const overlap = runCli(['--source', sourceRoot, '--out', path.join(sourceRoot, 'out'), '--force']);
  assert.notEqual(overlap.status, 0);
  assert.match(overlap.stderr, /Refusing/);

  const missingOut = runCli(['--dry-run']);
  assert.notEqual(missingOut.status, 0);
  assert.match(missingOut.stderr, /Missing required --out/);
});

test('real repository export contains every check/build/import target and no private paths, and runs test suites without private dirs', async t => {
  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-real-export-'));
  t.after(() => fs.rmSync(tempBase, { recursive: true, force: true }));
  const outDir = path.join(tempBase, 'public-repo');

  const rootEntriesBefore = fs.readdirSync(REPO_ROOT).sort();
  const summary = exportPublic({ sourceRoot: REPO_ROOT, outDir });
  assert.equal(fs.existsSync(path.join(outDir, '.git')), false, 'export never copies .git');
  assert.deepEqual(fs.readdirSync(REPO_ROOT).sort(), rootEntriesBefore, 'export creates no entries in source repository root');
  for (const rel of summary.files) {
    const srcBuf = fs.readFileSync(path.join(REPO_ROOT, ...sourceRelFor(rel, REPO_ROOT).split('/')));
    const outBuf = fs.readFileSync(path.join(outDir, ...rel.split('/')));
    assert.ok(srcBuf.equals(outBuf), `exported bytes match source for ${rel} (source read-only)`);
  }
  const exported = new Set(listExportedFiles(outDir));
  assert.deepEqual([...exported].sort(), summary.files);

  // Every path in package.json check + main must exist in the exported set.
  const pkg = JSON.parse(fs.readFileSync(path.join(outDir, 'package.json'), 'utf8'));
  assert.ok(exported.has(pkg.main), `package.json main ${pkg.main} is exported`);
  const checkTargets = [...pkg.scripts.check.matchAll(/node --check ([^\s&]+)/g)].map(m => m[1]);
  assert.ok(checkTargets.length >= 30, 'check script lists many modules');
  for (const rel of checkTargets) {
    assert.ok(exported.has(rel), `check target must be exported: ${rel}`);
  }
  assert.ok(exported.has('scripts/export-public.mjs'), 'export script itself is in check and exported');

  // public infrastructure files must all be exported verbatim
  for (const required of [
    'AGENTS.md',
    'CONTRIBUTING.md',
    'LICENSE',
    'README.md',
    'README.zh-CN.md',
    'GLOSSARY.md',
    'roadmap.md',
    '.gitattributes',
    '.gitignore',
    'docs/deployment.md',
    'docs/deployment.zh-CN.md',
    'scripts/sync-public.mjs',
    '.github/workflows/ci.yml',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
    '.github/ISSUE_TEMPLATE/feature_request.yml',
  ]) {
    assert.ok(exported.has(required), `public infrastructure file must be exported: ${required}`);
  }

  // electron-builder.yml literal files entries (excluding generated build/seed and build/build-info) must be present.
  const builderConfig = fs.readFileSync(path.join(outDir, 'electron-builder.yml'), 'utf8').replace(/\r\n?/g, '\n');
  const filesBlock = builderConfig.split(/^files:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
  const fileEntries = [...filesBlock.matchAll(/^\s*-\s*([^\s#]+)\s*$/gm)].map(m => m[1]);
  assert.ok(fileEntries.length >= 10, `electron-builder files list parsed (${fileEntries.length} entries)`);
  for (const entry of fileEntries) {
    if (entry.includes('*') || entry === 'build/seed-deck.json' || entry === 'build/build-info.json') continue;
    assert.ok(exported.has(entry), `electron-builder files entry must be exported: ${entry}`);
  }

  // All top-level relative static imports in exported JS/MJS/CJS files must resolve inside the exported set.
  const importRes = [
    /^[ \t]*import[ \t]+[^'"\n]+[ \t]from[ \t]*['"]([^'"]+)['"]/gm,
    /^[ \t]*import[ \t]*['"]([^'"]+)['"]/gm,
    /^[ \t]*export[ \t]+[^'"\n]+[ \t]from[ \t]*['"]([^'"]+)['"]/gm,
    /\brequire\(\s*['"](\.[^'"]+)['"]\s*\)/g,
  ];
  let checkedImports = 0;
  for (const rel of exported) {
    if (!/\.(?:mjs|js|cjs)$/.test(rel)) continue;
    const content = fs.readFileSync(path.join(outDir, ...rel.split('/')), 'utf8');
    for (const re of importRes) {
      for (const match of content.matchAll(re)) {
        const spec = match[1];
        if (!spec.startsWith('.')) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
        checkedImports += 1;
        assert.ok(exported.has(resolved), `relative import ${spec} in ${rel} resolves to exported file ${resolved}`);
      }
    }
  }
  assert.ok(checkedImports >= 50, `relative import graph was actually traversed (${checkedImports} imports)`);

  // No private process directory, local config, backup file, or build seed survives anywhere in the tree.
  for (const rel of exported) {
    assert.equal(
      /(^|\/)(\.git|\.agentic-dev|\.agents-ruler|\.scratch|\.agents|\.claude|\.codex|\.opencode|\.zcode|node_modules|release|\.desktop-data)(\/|$)/.test(rel),
      false,
      `no private/agent directory in exported path: ${rel}`,
    );
    assert.doesNotMatch(rel, /(^|\/)CLAUDE\.md$|(^|\/)deck\.local\.json|\.bak$/i, `no private config or backup: ${rel}`);
    if (rel !== 'AGENTS.md') {
      assert.doesNotMatch(rel, /(^|\/)AGENTS\.md$/i, `only canonical root AGENTS.md may be exported: ${rel}`);
    }
  }
  assert.equal(fs.existsSync(path.join(outDir, 'AGENTS.md')), true, 'public root AGENTS.md exists on disk');
  assert.equal(fs.existsSync(path.join(outDir, '.agents-ruler')), false, '.agents-ruler is excluded from exported tree');
  assert.doesNotMatch(
    fs.readFileSync(path.join(outDir, 'AGENTS.md'), 'utf8'),
    /修改规范须知|localdev/i,
    'exported AGENTS.md is public guide content, not maintainer private rules',
  );
  assert.equal(fs.existsSync(path.join(outDir, 'build', 'seed-deck.json')), false);
  assert.equal(fs.existsSync(path.join(outDir, 'build', 'build-info.json')), false);
  assert.ok(fs.existsSync(path.join(outDir, 'build', 'icon.png')));

  // Source repo is not modified by export.
  assert.deepEqual(fs.readdirSync(REPO_ROOT).sort(), rootEntriesBefore, 'source root unchanged after nested test runs');

  // Two test files with historical repo-local asset dependencies behave deterministically inside the clean export:
  // - icon-assets.test.mjs finds tracked build/*.png icons
  // - project-manager-skill.test.mjs exits 0 without .agents/ (skips cleanly instead of failing ENOENT)
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.NODE_OPTIONS;
  for (const [relTest, expectedSkips] of [['test/icon-assets.test.mjs', 0], ['test/project-manager-skill.test.mjs', 1]]) {
    // Pin TAP reporter explicitly: Node 23+ defaults non-TTY output to spec (ℹ fail 0) while Node 22 defaults to TAP (# fail 0).
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', relTest], { cwd: outDir, encoding: 'utf8', env: childEnv });
    assert.equal(run.status, 0, `${relTest} must exit 0 in clean export:\n${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /# fail 0\b/, `${relTest} reports zero failures:\n${run.stdout}`);
    assert.match(run.stdout, new RegExp(`# skipped ${expectedSkips}\\b`), `${relTest} reports expected skips:\n${run.stdout}`);
  }
});

test('--force cleanup refuses git work trees, symlink targets and user special folders; home subdirectories remain allowed', t => {
  const { sourceRoot, outDir } = makeSourceFixture(t);
  const parent = path.dirname(outDir);

  const gitTarget = path.join(parent, 'git-worktree-target');
  writeFixtureFile(gitTarget, '.git/HEAD', 'ref: refs/heads/main\n');
  writeFixtureFile(gitTarget, 'user-work.txt', 'uncommitted user work\n');
  const gitBefore = snapshotTree(gitTarget);
  assert.throws(() => exportPublic({ sourceRoot, outDir: gitTarget, force: true }), /\.git|repository|work tree/i);
  assert.deepEqual(snapshotTree(gitTarget), gitBefore, 'refused --force never touches a git work tree');

  const realTarget = path.join(parent, 'real-target');
  writeFixtureFile(realTarget, 'keep.txt', 'do not delete');
  let linkTarget = path.join(parent, 'link-target');
  try {
    fs.symlinkSync(realTarget, linkTarget, 'junction');
  } catch {
    linkTarget = null;
  }
  if (linkTarget) {
    assert.throws(() => exportPublic({ sourceRoot, outDir: linkTarget, force: true }), /symbolic link|symlink/i);
    assert.equal(fs.readFileSync(path.join(realTarget, 'keep.txt'), 'utf8'), 'do not delete');
  } else {
    t.diagnostic('directory symlinks unavailable; symlink target refusal not exercised');
  }

  // Home directory itself and its parent (ancestor of home) are refused (use real D: repo root so source-ancestor guard is disjoint).
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.throws(() => exportPublic({ sourceRoot: repoRoot, outDir: os.homedir(), dryRun: true }), /home/i);
  assert.throws(() => exportPublic({ sourceRoot: repoRoot, outDir: path.dirname(os.homedir()), dryRun: true }), /home|unsafe/i);

  // A non-existent subdirectory inside home is allowed (dry-run touches nothing on disk).
  const homeSubdir = path.join(os.homedir(), `matt-deck-export-nonexistent-${process.pid}`, 'sub');
  const homePreview = exportPublic({ sourceRoot, outDir: homeSubdir, dryRun: true });
  assert.ok(homePreview.fileCount > 0);
  assert.equal(fs.existsSync(homeSubdir), false, 'dry-run into a home subdirectory does not create it');

  // Special user folders (e.g. Desktop) refuse destructive --force cleanup before touching anything.
  const desktopDir = path.join(os.homedir(), 'Desktop');
  if (fs.existsSync(desktopDir)) {
    assert.throws(() => exportPublic({ sourceRoot, outDir: desktopDir, force: true }), /special|refus/i);
  }
});

test('CLI rejects option-like or missing values for --out and --source without side effects', t => {
  const { sourceRoot, outDir } = makeSourceFixture(t);
  const isolatedCwd = path.join(path.dirname(sourceRoot), 'caller-cwd');
  fs.mkdirSync(isolatedCwd, { recursive: true });

  // "--out --dry-run" must not treat the next flag as a directory name, even from a cwd outside source.
  const flagAsOut = spawnSync(process.execPath, [SCRIPT_PATH, '--source', sourceRoot, '--out', '--dry-run'], {
    cwd: isolatedCwd,
    encoding: 'utf8',
  });
  assert.notEqual(flagAsOut.status, 0, 'option-like --out value exits non-zero');
  assert.match(flagAsOut.stderr, /--out.*value|requires.*value|Missing value/i);
  assert.equal(fs.existsSync(path.join(isolatedCwd, '--dry-run')), false, 'no directory named --dry-run is created');

  // Missing value at end of argv must fail explicitly rather than falling back to defaults.
  const missingSourceValue = runCli(['--out', outDir, '--source']);
  assert.notEqual(missingSourceValue.status, 0, '--source without a value exits non-zero');
  assert.match(missingSourceValue.stderr, /--source.*value|requires.*value|Missing value/i);
  assert.equal(fs.existsSync(outDir), false, 'invalid --source writes nothing to target');

  const missingOutValue = runCli(['--out']);
  assert.notEqual(missingOutValue.status, 0);
  assert.match(missingOutValue.stderr, /--out.*value|requires.*value|Missing value|Missing required --out/i);
});

test('unit test sources never read private process directories from the repository root', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const repoParentPatterns = [
    /['"]\.\.\/(?:\.agentic-dev|\.agents-ruler|\.scratch|\.agents)(?:\/|['"])/,
    /['"]\.\.['"]\s*,\s*['"](?:\.agentic-dev|\.agents-ruler|\.scratch|\.agents)['"]/,
  ];
  for (const name of fs.readdirSync(testDir).filter(file => file.endsWith('.test.mjs'))) {
    const content = fs.readFileSync(path.join(testDir, name), 'utf8');
    for (const pattern of repoParentPatterns) {
      const match = content.match(pattern);
      if (!match) continue;
      assert.equal(name, 'project-manager-skill.test.mjs', `${name} must not read private repo files via ${match[0]}`);
      assert.match(content, /t\.skip\(/, 'project-manager-skill.test.mjs skips cleanly when .agents/ is absent');
    }
  }
});
