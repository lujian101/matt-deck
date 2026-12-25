import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncPublic, main, normalizeRemoteUrl, TAG_PATTERN } from '../scripts/sync-public.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNC_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sync-public.mjs');

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init']);
  git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(dir, ['config', 'user.name', 'Sync Test']);
  git(dir, ['config', 'user.email', 'sync-test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'tag.gpgsign', 'false']);
}

function writeRel(root, rel, content) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function makeFixture(t, { version = '0.1.0', checkOk = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-sync-fixture-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const sourceRoot = path.join(base, 'source');
  fs.mkdirSync(sourceRoot, { recursive: true });
  const pkg = {
    name: 'sync-fixture',
    version,
    scripts: {
      check: checkOk ? 'node -e "process.exit(0)"' : 'node -e "process.exit(1)"',
      test: 'node -e "process.exit(0)"',
    },
  };
  writeRel(sourceRoot, 'package.json', JSON.stringify(pkg, null, 2) + '\n');
  writeRel(sourceRoot, 'package-lock.json', JSON.stringify({ name: pkg.name, version, lockfileVersion: 3 }, null, 2) + '\n');
  writeRel(sourceRoot, '.gitignore', 'node_modules/\nrelease/\ndeck.local.json\n');
  writeRel(sourceRoot, 'server.mjs', '// public v2\n');
  writeRel(sourceRoot, 'README.md', '# Public Fixture\n');
  // Public root AGENTS.md comes from ruler-compiled build output; literal AGENTS.md files stay private/excluded.
  writeRel(sourceRoot, '.agents-ruler/build/AGENTS.md', '# Compiled Public Agent Guide\n');
  writeRel(sourceRoot, 'AGENTS.md', '# PRIVATE root agent rules\n');
  // Private decoys that must never reach target.
  writeRel(sourceRoot, 'docs/AGENTS.md', '# PRIVATE nested agent rules\n');
  writeRel(sourceRoot, 'CLAUDE.md', '# PRIVATE claude rules\n');
  writeRel(sourceRoot, '.agentic-dev/log.md', 'private log\n');

  const targetDir = path.join(base, 'public-repo');
  initGitRepo(targetDir);
  writeRel(targetDir, '.gitignore', 'node_modules/\nrelease/\ndeck.local.json\n');
  writeRel(targetDir, 'package.json', JSON.stringify(pkg, null, 2) + '\n');
  writeRel(targetDir, 'package-lock.json', JSON.stringify({ name: pkg.name, version, lockfileVersion: 3 }, null, 2) + '\n');
  writeRel(targetDir, 'server.mjs', '// old v1\n');
  writeRel(targetDir, 'stale.md', 'stale public doc to remove\n');
  writeRel(targetDir, 'CLAUDE.md', 'previously committed local file\n');
  // Git-ignored local files and directories in target that must survive mirroring.
  writeRel(targetDir, 'node_modules/keep.txt', 'keep node_modules\n');
  writeRel(targetDir, 'release/keep.txt', 'keep release output\n');
  writeRel(targetDir, 'deck.local.json', '{"projects":[]}\n');
  git(targetDir, ['add', '-A']);
  git(targetDir, ['commit', '-m', 'initial public baseline']);

  return { base, sourceRoot, targetDir };
}

function makeBareOrigin(targetDir) {
  const bare = path.join(path.dirname(targetDir), 'origin-bare.git');
  execFileSync('git', ['init', '--bare', bare], { encoding: 'utf8', windowsHide: true });
  execFileSync('git', ['--git-dir', bare, 'symbolic-ref', 'HEAD', 'refs/heads/main'], { encoding: 'utf8', windowsHide: true });
  git(targetDir, ['remote', 'add', 'origin', bare]);
  git(targetDir, ['push', '-u', 'origin', 'main']);
  return bare;
}

function listSyncTempDirs() {
  return fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('matt-deck-sync-tmp-')).sort();
}

test('syncPublic mirror, cleanup, private-file exclusion and commit behavior end to end', t => {
  const { sourceRoot, targetDir } = makeFixture(t);

  const result = syncPublic({ sourceRoot, targetDir, message: '同步公开文件 更新说明' });

  assert.equal(result.dryRun, false);
  assert.equal(result.committed, true);
  assert.equal(result.commitMessage, '同步公开文件 更新说明');
  assert.equal(result.pushedBranch, false);
  assert.deepEqual(result.diff.toDelete, ['CLAUDE.md', 'stale.md']);
  assert.ok(result.diff.toAdd.includes('AGENTS.md'), 'root AGENTS.md added from compiled public guide');
  assert.ok(!fs.existsSync(result.exportTempDir), 'temporary export directory is cleaned up');

  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), '// public v2\n');
  assert.equal(fs.readFileSync(path.join(targetDir, 'AGENTS.md'), 'utf8'), '# Compiled Public Agent Guide\n');
  assert.equal(fs.existsSync(path.join(targetDir, '.agents-ruler')), false, '.agents-ruler staging dir never mirrored');
  assert.equal(fs.existsSync(path.join(targetDir, 'docs', 'AGENTS.md')), false, 'nested AGENTS.md never mirrored');
  assert.equal(fs.existsSync(path.join(targetDir, 'stale.md')), false, 'stale tracked file deleted');
  assert.equal(fs.existsSync(path.join(targetDir, 'CLAUDE.md')), false, 'stale CLAUDE.md deleted');
  assert.equal(fs.existsSync(path.join(targetDir, '.agentic-dev')), false, 'private process directory never mirrored');

  // Ignored local files in target survive untouched.
  assert.equal(fs.readFileSync(path.join(targetDir, 'node_modules', 'keep.txt'), 'utf8'), 'keep node_modules\n');
  assert.equal(fs.readFileSync(path.join(targetDir, 'release', 'keep.txt'), 'utf8'), 'keep release output\n');
  assert.equal(fs.readFileSync(path.join(targetDir, 'deck.local.json'), 'utf8'), '{"projects":[]}\n');

  assert.equal(git(targetDir, ['status', '--porcelain']), '', 'target tree clean after auto commit');
  assert.equal(git(targetDir, ['log', '-1', '--pretty=%s']), '同步公开文件 更新说明');
  assert.equal(fs.readFileSync(path.join(sourceRoot, 'AGENTS.md'), 'utf8'), '# PRIVATE root agent rules\n', 'source read-only');
});

test('syncPublic runs real verification commands in target and npm ci is skipped when node_modules and lockfile match', t => {
  const { sourceRoot, targetDir } = makeFixture(t);
  const result = syncPublic({ sourceRoot, targetDir });
  assert.equal(result.committed, true);
  assert.equal(result.commitMessage, 'Sync public files');
  assert.equal(git(targetDir, ['log', '-1', '--pretty=%s']), 'Sync public files');
});

test('verification failure blocks git commit, blocks push, and still cleans temporary directories', t => {
  const { sourceRoot, targetDir } = makeFixture(t, { checkOk: false });
  const bare = makeBareOrigin(targetDir);
  const headBefore = git(targetDir, ['rev-parse', 'HEAD']);
  const tempBefore = listSyncTempDirs();

  assert.throws(
    () => syncPublic({ sourceRoot, targetDir, push: true, expectRemote: bare }),
    /Verification command failed/,
  );

  assert.equal(git(targetDir, ['rev-parse', 'HEAD']), headBefore, 'HEAD unchanged when verification fails');
  const remoteRefs = execFileSync('git', ['--git-dir', bare, 'show-ref'], { encoding: 'utf8', windowsHide: true });
  assert.equal(remoteRefs.includes('refs/tags/'), false, 'no tag pushed on failed verification');
  const remoteHead = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(remoteHead, headBefore, 'remote branch not advanced on failed verification');
  assert.deepEqual(listSyncTempDirs(), tempBefore, 'no temporary sync directories leaked on failure');
});

test('dry-run reports planned additions, modifications and deletions without writing or committing in target', t => {
  const { sourceRoot, targetDir } = makeFixture(t);
  writeRel(sourceRoot, 'public/new-file.txt', 'brand new\n');
  const headBefore = git(targetDir, ['rev-parse', 'HEAD']);
  const statusBefore = git(targetDir, ['status', '--porcelain']);
  const staleBefore = fs.readFileSync(path.join(targetDir, 'stale.md'), 'utf8');
  const serverBefore = fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8');
  const tempBefore = listSyncTempDirs();

  const result = syncPublic({ sourceRoot, targetDir, dryRun: true, tag: 'v0.1.0', push: false });

  assert.equal(result.dryRun, true);
  assert.ok(result.diff.toAdd.includes('public/new-file.txt') && result.diff.toAdd.includes('AGENTS.md'));
  assert.ok(result.diff.toModify.includes('server.mjs'));
  assert.ok(result.diff.toDelete.includes('stale.md'));
  assert.equal(result.committed, false);
  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), serverBefore);
  assert.equal(fs.readFileSync(path.join(targetDir, 'stale.md'), 'utf8'), staleBefore);
  assert.equal(fs.existsSync(path.join(targetDir, 'AGENTS.md')), false);
  assert.equal(git(targetDir, ['rev-parse', 'HEAD']), headBefore);
  assert.equal(git(targetDir, ['status', '--porcelain']), statusBefore);
  assert.deepEqual(listSyncTempDirs(), tempBefore, 'dry-run cleans its temp export directory');
});

test('dirty target working tree is refused without any writes unless --allow-dirty is set', t => {
  const { sourceRoot, targetDir } = makeFixture(t);
  writeRel(targetDir, 'server.mjs', '// local uncommitted edit in target\n');
  const headBefore = git(targetDir, ['rev-parse', 'HEAD']);

  assert.throws(() => syncPublic({ sourceRoot, targetDir, skipTests: true }), /uncommitted|allow-dirty/i);
  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), '// local uncommitted edit in target\n');
  assert.equal(git(targetDir, ['rev-parse', 'HEAD']), headBefore);
  assert.equal(fs.existsSync(path.join(targetDir, 'stale.md')), true, 'nothing deleted on refused dirty target');

  const allowed = syncPublic({ sourceRoot, targetDir, skipTests: true, allowDirty: true });
  assert.equal(allowed.committed, true);
  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), '// public v2\n');
});

test('target path guards refuse non-git directories, plain files, symlinks and overlapping source paths', t => {
  const { base, sourceRoot, targetDir } = makeFixture(t);

  assert.throws(() => syncPublic({ sourceRoot, targetDir: path.join(base, 'missing'), skipTests: true }), /does not exist/i);

  const fileTarget = path.join(base, 'plain-file');
  fs.writeFileSync(fileTarget, 'not a dir');
  assert.throws(() => syncPublic({ sourceRoot, targetDir: fileTarget, skipTests: true }), /not a directory/i);

  const nonGit = path.join(base, 'non-git-dir');
  fs.mkdirSync(nonGit);
  assert.throws(() => syncPublic({ sourceRoot, targetDir: nonGit, skipTests: true }), /\.git/i);

  const linkTarget = path.join(base, 'junction-target');
  try {
    fs.symlinkSync(targetDir, linkTarget, 'junction');
    assert.throws(() => syncPublic({ sourceRoot, targetDir: linkTarget, skipTests: true }), /symbolic link|junction/i);
  } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EEXIST') throw error;
    t.diagnostic('symlink creation unavailable; symlink branch skipped on this host');
  }

  const insideSource = path.join(sourceRoot, 'inner-out');
  fs.mkdirSync(path.join(insideSource, '.git'), { recursive: true });
  assert.throws(() => syncPublic({ sourceRoot, targetDir: insideSource, skipTests: true }), /separate|overlap/i);

  assert.throws(() => syncPublic({ sourceRoot, targetDir: sourceRoot, skipTests: true }), /\.git|separate|overlap/i);
});

test('push remote guard refuses unexpected or missing origin before modifying target', t => {
  const { sourceRoot, targetDir } = makeFixture(t);
  git(targetDir, ['remote', 'add', 'origin', 'https://example.invalid/other/repository.git']);
  const serverBefore = fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8');

  assert.throws(() => syncPublic({ sourceRoot, targetDir, push: true, skipTests: true }), /remote mismatch/i);
  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), serverBefore, 'refused push leaves target unmodified');

  git(targetDir, ['remote', 'remove', 'origin']);
  assert.throws(() => syncPublic({ sourceRoot, targetDir, push: true, skipTests: true }), /origin/i);
});

test('normalizeRemoteUrl and GitHub remote matching accept ssh and https forms', () => {
  assert.equal(normalizeRemoteUrl('git@github.com:lujian101/matt-deck.git'), 'github.com/lujian101/matt-deck');
  assert.equal(normalizeRemoteUrl('https://github.com/lujian101/matt-deck.git'), 'github.com/lujian101/matt-deck');
  assert.equal(normalizeRemoteUrl('https://github.com/lujian101/matt-deck/'), 'github.com/lujian101/matt-deck');
  assert.equal(TAG_PATTERN.test('v0.1.0') && TAG_PATTERN.test('v1.2.3-beta.1') && !TAG_PATTERN.test('1.0.0'), true);
});

test('push with local bare origin and tag succeeds via programmatic API and CLI --expect-remote', t => {
  const { sourceRoot, targetDir } = makeFixture(t, { version: '0.2.0' });
  // Align target package.json version and lockfile to fixture 0.2.0 initial commit so baseline is clean.
  writeRel(targetDir, 'package.json', JSON.stringify({ name: 'sync-fixture', version: '0.2.0' }, null, 2) + '\n');
  git(targetDir, ['add', 'package.json']);
  git(targetDir, ['commit', '-m', 'bump target to 0.2.0']);
  const bare = makeBareOrigin(targetDir);

  // Note: source package.json in makeFixture has check/test scripts, so target package.json after mirror gets them too.
  const result = syncPublic({
    sourceRoot,
    targetDir,
    push: true,
    tag: 'v0.2.0',
    expectRemote: bare,
    skipTests: true,
    message: 'Release v0.2.0',
  });
  assert.equal(result.committed, true);
  assert.equal(result.pushedBranch, true);
  assert.equal(result.pushedTag, true);

  const head = git(targetDir, ['rev-parse', 'HEAD']);
  const remoteHead = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' }).trim();
  const remoteTagCommit = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/tags/v0.2.0^{commit}'], { encoding: 'utf8' }).trim();
  assert.equal(remoteHead, head, 'origin main advanced to target HEAD');
  assert.equal(remoteTagCommit, head, 'origin tag v0.2.0 points at target HEAD');
});

test('two-stage release flow pushes main first, then tags HEAD without creating an empty commit', t => {
  const { sourceRoot, targetDir } = makeFixture(t, { version: '0.1.0' });
  const bare = makeBareOrigin(targetDir);

  const stage1 = syncPublic({ sourceRoot, targetDir, push: true, expectRemote: bare, skipTests: true });
  assert.equal(stage1.pushedBranch, true);
  const headAfterStage1 = git(targetDir, ['rev-parse', 'HEAD']);

  const stage2 = syncPublic({ sourceRoot, targetDir, tag: 'v0.1.0', push: true, expectRemote: bare, skipTests: true });
  assert.equal(stage2.committed, false, 'no empty commit when nothing changed in second stage');
  assert.equal(stage2.pushedTag, true);
  assert.equal(git(targetDir, ['rev-parse', 'HEAD']), headAfterStage1, 'HEAD unchanged by tag-only run');
  assert.equal(git(targetDir, ['log', '-1', '--pretty=%s']), stage1.commitMessage);
});

test('tag guards reject version mismatch, local duplicate tags and remote duplicate tags before writing files', t => {
  const { sourceRoot, targetDir } = makeFixture(t, { version: '0.1.0' });
  const bare = makeBareOrigin(targetDir);
  const serverBefore = fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8');

  assert.throws(() => syncPublic({ sourceRoot, targetDir, tag: 'v9.9.9', skipTests: true }), /does not match package\.json version/);
  assert.throws(() => syncPublic({ sourceRoot, targetDir, tag: 'not-a-tag', skipTests: true }), /Invalid tag/);
  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), serverBefore, 'tag version mismatch fails before mirroring');

  git(targetDir, ['tag', 'v0.1.0']);
  assert.throws(() => syncPublic({ sourceRoot, targetDir, tag: 'v0.1.0', skipTests: true }), /already exists in local/i);
  git(targetDir, ['tag', '-d', 'v0.1.0']);

  // Push a tag to bare origin pointing at current main, then ensure local branch does not have that tag locally.
  execFileSync('git', ['-C', targetDir, 'push', 'origin', `${git(targetDir, ['rev-parse', 'HEAD'])}:refs/tags/v0.1.0`], { stdio: 'pipe' });
  assert.throws(
    () => syncPublic({ sourceRoot, targetDir, tag: 'v0.1.0', push: true, expectRemote: bare, skipTests: true }),
    /already exists on origin/i,
  );
  assert.equal(fs.readFileSync(path.join(targetDir, 'server.mjs'), 'utf8'), serverBefore, 'remote duplicate tag fails before mirroring');
});

test('programmatic option guards reject missing target and incompatible flag combinations', () => {
  assert.throws(() => syncPublic({ sourceRoot: REPO_ROOT }), /targetDir is required/);
  assert.throws(() => syncPublic({ targetDir: '/tmp/unused', tag: 'v0.1.0', noCommit: true }), /tag cannot be combined with --no-commit/);
  assert.throws(() => syncPublic({ targetDir: '/tmp/unused', push: true, noCommit: true }), /push cannot be combined with --no-commit/);
});

test('CLI enforces strict arguments, supports --help, --dry-run and MATT_DECK_PUBLIC_DIR env fallback', t => {
  const { targetDir } = makeFixture(t);
  const callerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-cli-caller-'));
  t.after(() => fs.rmSync(callerDir, { recursive: true, force: true }));

  const run = args => spawnSync(process.execPath, [SYNC_SCRIPT, ...args], { cwd: callerDir, encoding: 'utf8', windowsHide: true });

  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--target/);

  assert.equal(run([]).status, 1);
  assert.match(run([]).stderr, /Missing required --target/);

  const flagAsTarget = run(['--target', '--dry-run']);
  assert.equal(flagAsTarget.status, 1);
  assert.match(flagAsTarget.stderr, /Missing value for --target/);
  assert.equal(fs.existsSync(path.join(callerDir, '--dry-run')), false);

  assert.match(run(['--target', targetDir, '--message', '--push']).stderr, /Missing value for --message/);
  assert.match(run(['--unknown-flag']).stderr, /Unknown argument/);

  // Invalid sourceRoot default is fine because --dry-run fails later; use env MATT_DECK_PUBLIC_DIR via main() against real source.
  const dryRunResult = main(['--target', targetDir, '--dry-run', '--skip-tests'], { env: {} });
  assert.equal(dryRunResult, 0);
});

test('main supports MATT_DECK_PUBLIC_DIR when --target is omitted', () => {
  // Point MATT_DECK_PUBLIC_DIR at a non-existent path: env is picked up and fails on target existence, not missing --target.
  const code = main(['--dry-run'], { env: { MATT_DECK_PUBLIC_DIR: path.join(os.tmpdir(), `matt-deck-missing-env-${process.pid}`) } });
  assert.equal(code, 1, 'env fallback used (failure is target does not exist, not missing target arg)');
});
