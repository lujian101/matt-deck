import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  expandWildcardPaths,
  isWildcardPath,
  normalizeWildcardPattern,
  projectCatalog,
} from '../catalog.mjs';
import { computeWatchTargets } from '../desktop/watcher.mjs';
import { upsertProject } from '../routes.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
beforeEach(() => { setLocale('zh-CN'); });

const tempDirs = [];

async function makeTempDir(prefix = 'matt-deck-wildcard-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

async function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf8');
  }
}

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('single-segment wildcard path normalization', () => {
  it('normalizes one * segment and rejects unsupported wildcard forms', () => {
    assert.equal(isWildcardPath('*/.scratch'), true);
    assert.equal(isWildcardPath('docs/plan'), false);
    assert.equal(normalizeWildcardPattern('./*/.scratch/'), '*/.scratch');
    assert.equal(normalizeWildcardPattern('*/'), '*');
    assert.equal(normalizeWildcardPattern('packages/*/docs/plan'), 'packages/*/docs/plan');
    assert.equal(normalizeWildcardPattern('*/docs/agents/issue-tracker.md', { kind: 'file' }), '*/docs/agents/issue-tracker.md');

    for (const invalid of ['**/.scratch', 'skills*/.scratch', '*/doc*', '../*/x', '/abs/*/x', 'C:/root/*/x']) {
      assert.throws(() => normalizeWildcardPattern(invalid), error => error.code === 'E_PATTERN_INVALID', invalid);
    }
    assert.throws(() => normalizeWildcardPattern('*/notes/guide.txt', { kind: 'file' }), error => error.code === 'E_PATTERN_INVALID');
  });

  it('normalizes file wildcards with in-segment * and rejects ** or non-Markdown targets', () => {
    assert.equal(normalizeWildcardPattern('.agentic-dev/drafts/*.md', { kind: 'file' }), '.agentic-dev/drafts/*.md');
    assert.equal(normalizeWildcardPattern('./drafts/draft-*.MD/', { kind: 'file' }), 'drafts/draft-*.MD');
    assert.equal(normalizeWildcardPattern('*/notes/*.md', { kind: 'file' }), '*/notes/*.md');
    assert.equal(normalizeWildcardPattern('packages/*/docs/guide-*.md', { kind: 'file' }), 'packages/*/docs/guide-*.md');

    for (const invalid of ['**/*.md', 'docs/**/*.md', '.agentic-dev/drafts/*', 'docs/*.txt', '../drafts/*.md', 'C:/drafts/*.md', '/abs/*.md', 'drafts/no-star.md']) {
      assert.throws(() => normalizeWildcardPattern(invalid, { kind: 'file' }), error => error.code === 'E_PATTERN_INVALID', invalid);
    }
    assert.throws(() => normalizeWildcardPattern('.agentic-dev/drafts/*.md'), error => error.code === 'E_PATTERN_INVALID');
  });
});

describe('single-segment wildcard expansion', () => {
  async function wildcardFixture() {
    const base = await makeTempDir();
    const root = path.join(base, 'skills');
    const outside = path.join(base, 'outside');
    await writeTree(root, {
      'skill-a/.scratch/feat-a/spec.md': '# 技能 A\n',
      'skill-a/.scratch/feat-a/issues/01-a.md': '# 实施 A\n\n**Status:** ready-for-agent\n',
      'skill-a/docs/agents/issue-tracker.md': '# 跟踪配置 A\n',
      'skill-a/notes/guide.md': '# 指南 A\n',
      'skill-b/.scratch/feat-b/map.md': '# 技能 B 地图\n',
      'skill-b/.scratch/feat-b/issues/01-b.md': '# 决策 B\n\n**Status:** open\n',
      'skill-b/docs/agents/issue-tracker.md': '# 跟踪配置 B\n',
      'node_modules/pkg/.scratch/noise/spec.md': '# 依赖噪声\n',
      '.hidden/.scratch/noise/spec.md': '# 隐藏目录噪声\n',
      'escape/.scratch/feat-escape/spec.md': '# 外部目标\n',
    });
    await writeTree(outside, { '.scratch/feat-escape/spec.md': '# 外部目标\n' });
    await fs.rm(path.join(root, 'escape'), { recursive: true, force: true });
    await fs.symlink(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    return { root, outside };
  }

  it('matches one directory level, skips ignored or escaped directories, and enforces the match cap', async () => {
    const { root } = await wildcardFixture();
    const dirs = await expandWildcardPaths(root, ['*/.scratch'], { kind: 'dir' });
    assert.deepEqual(dirs.matches, ['skill-a/.scratch', 'skill-b/.scratch']);
    assert.equal(dirs.truncated, false);

    const docs = await expandWildcardPaths(root, ['*/docs/agents/issue-tracker.md'], { kind: 'file' });
    assert.deepEqual(docs.matches, ['skill-a/docs/agents/issue-tracker.md', 'skill-b/docs/agents/issue-tracker.md']);

    const notes = await expandWildcardPaths(root, ['*/notes/guide.md'], { kind: 'file' });
    assert.deepEqual(notes.matches, ['skill-a/notes/guide.md']);

    const missing = await expandWildcardPaths(root, ['*/missing/doc.md'], { kind: 'file' });
    assert.deepEqual(missing, { matches: [], truncated: false });

    const capped = await expandWildcardPaths(root, ['*/.scratch'], { kind: 'dir', maxMatches: 1 });
    assert.deepEqual(capped.matches, ['skill-a/.scratch']);
    assert.equal(capped.truncated, true);
  });

  it('admits a directory link only when the registration authorizes it', async () => {
    const { root } = await wildcardFixture();
    const expanded = await expandWildcardPaths(root, ['*/.scratch'], { kind: 'dir', allowedLinks: ['escape'] });
    assert.ok(expanded.matches.includes('escape/.scratch'));
    assert.ok(expanded.matches.includes('skill-a/.scratch'));
  });
});

describe('file wildcard expansion', () => {
  async function fileWildcardFixture() {
    const base = await makeTempDir();
    const root = path.join(base, 'project');
    const outside = path.join(base, 'outside');
    await writeTree(root, {
      'README.md': '# 首页\n',
      'TOP.md': '# 顶层文档\n',
      '.agentic-dev/drafts/alpha.md': '# 草稿 Alpha\n',
      '.agentic-dev/drafts/beta-note.md': '# 草稿 Beta\n',
      '.agentic-dev/drafts/.hidden.md': '# 隐藏草稿\n',
      '.agentic-dev/drafts/readme.txt': 'plain text',
      '.agentic-dev/drafts/nested/gamma.md': '# 子目录草稿\n',
      'skill-a/notes/guide-intro.md': '# 指南 A\n',
      'skill-b/notes/guide-intro.md': '# 指南 B\n',
      'node_modules/pkg/notes/guide-intro.md': '# 依赖噪声\n',
      '.hidden/notes/guide-intro.md': '# 隐藏目录噪声\n',
    });
    await writeTree(outside, { 'secret.md': '# 外部秘密\n' });
    await fs.mkdir(path.dirname(path.join(root, '.agentic-dev/drafts')), { recursive: true });
    await fs.symlink(outside, path.join(root, '.agentic-dev/drafts/linked-dir'), process.platform === 'win32' ? 'junction' : 'dir');
    return { root, outside };
  }

  it('matches full relative file paths without crossing directories on *', async () => {
    const { root } = await fileWildcardFixture();

    const rootMd = await expandWildcardPaths(root, ['*.md'], { kind: 'file' });
    assert.deepEqual(rootMd, { matches: ['README.md', 'TOP.md'], truncated: false });

    const drafts = await expandWildcardPaths(root, ['.agentic-dev/drafts/*.md'], { kind: 'file' });
    assert.deepEqual(drafts, {
      matches: ['.agentic-dev/drafts/alpha.md', '.agentic-dev/drafts/beta-note.md'],
      truncated: false,
    });

    const partial = await expandWildcardPaths(root, ['.agentic-dev/drafts/*-note.md'], { kind: 'file' });
    assert.deepEqual(partial.matches, ['.agentic-dev/drafts/beta-note.md']);

    const nestedOneLevel = await expandWildcardPaths(root, ['.agentic-dev/drafts/*/*.md'], { kind: 'file' });
    assert.deepEqual(nestedOneLevel.matches, ['.agentic-dev/drafts/nested/gamma.md']);

    const authorizedNested = await expandWildcardPaths(root, ['.agentic-dev/drafts/*/*.md'], {
      kind: 'file',
      allowedLinks: ['.agentic-dev/drafts/linked-dir'],
    });
    assert.deepEqual(authorizedNested.matches, [
      '.agentic-dev/drafts/linked-dir/secret.md',
      '.agentic-dev/drafts/nested/gamma.md',
    ]);

    const multiSegment = await expandWildcardPaths(root, ['*/notes/*.md'], { kind: 'file' });
    assert.deepEqual(multiSegment.matches, ['skill-a/notes/guide-intro.md', 'skill-b/notes/guide-intro.md']);

    const overlapping = await expandWildcardPaths(root, [
      '.agentic-dev/drafts/*.md',
      '.agentic-dev/drafts/beta-*.md',
    ], { kind: 'file' });
    assert.deepEqual(overlapping.matches, ['.agentic-dev/drafts/alpha.md', '.agentic-dev/drafts/beta-note.md']);

    const capped = await expandWildcardPaths(root, ['.agentic-dev/drafts/*.md'], { kind: 'file', maxMatches: 1 });
    assert.deepEqual(capped, { matches: ['.agentic-dev/drafts/alpha.md'], truncated: true });

    const missing = await expandWildcardPaths(root, ['.agentic-dev/missing/*.md'], { kind: 'file' });
    assert.deepEqual(missing, { matches: [], truncated: false });
  });
});

describe('wildcard registration scanning', () => {
  it('scans wildcard tracker roots and extra docs in one project without grouping', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      '.scratch/root-noise/spec.md': '# 根目录噪声\n',
      'skill-a/.scratch/feat-a/spec.md': '# 技能 A 规划\n',
      'skill-a/.scratch/feat-a/issues/01-a.md': '# 完成技能 A 实现\n\n**Status:** ready-for-agent\n',
      'skill-a/docs/agents/issue-tracker.md': '# 技能 A 跟踪配置\n',
      'skill-b/.scratch/feat-b/map.md': '# 技能 B 规划\n',
      'skill-b/.scratch/feat-b/issues/01-b.md': '# 决定技能 B 范围\n\n**Status:** open\n',
      'skill-b/docs/agents/issue-tracker.md': '# 技能 B 跟踪配置\n',
    });

    const catalog = await projectCatalog({
      id: 'skills',
      name: 'skills',
      root,
      trackerRoots: ['*/.scratch'],
      documents: ['*/docs/agents/issue-tracker.md'],
    });
    assert.equal(catalog.error, undefined);
    assert.deepEqual(catalog.features.map(feature => feature.id).sort(), [
      'skill-a/.scratch/feat-a',
      'skill-b/.scratch/feat-b',
    ]);
    assert.equal(catalog.features.find(feature => feature.id === 'skill-a/.scratch/feat-a').sourceRoot, 'skill-a/.scratch');
    assert.deepEqual(
      catalog.other.map(doc => doc.path).filter(item => item.includes('/docs/agents/') || item === 'skill-a/docs/agents/issue-tracker.md').sort(),
      ['skill-a/docs/agents/issue-tracker.md', 'skill-b/docs/agents/issue-tracker.md'],
    );
    const override = catalog.configCheck.groups.find(group => group.id === 'override');
    assert.ok(override.items.some(item => item.message.includes('*/.scratch')));
  });
});

describe('wildcard registration validation', () => {
  async function validationFixture() {
    const root = await makeTempDir();
    await writeTree(root, {
      'skill-a/.scratch/feat-a/spec.md': '# 技能 A\n',
      'skill-a/docs/agents/issue-tracker.md': '# 跟踪配置 A\n',
    });
    return root;
  }

  it('saves matching wildcard tracker roots and documents as patterns', async () => {
    const root = await validationFixture();
    const config = { projects: [], handoffs: [] };
    const created = await upsertProject(config, {
      root,
      name: 'skills',
      trackerRoots: '*/.scratch',
      documents: '*/docs/agents/issue-tracker.md',
    });
    assert.deepEqual(created.trackerRoots, ['*/.scratch']);
    assert.deepEqual(created.documents, ['*/docs/agents/issue-tracker.md']);
  });

  it('saves and expands extra-document file wildcards and rejects invalid ones', async () => {
    const root = await validationFixture();
    await writeTree(root, {
      '.agentic-dev/drafts/one.md': '# 草稿一\n',
      '.agentic-dev/drafts/two.md': '# 草稿二\n',
    });
    const config = { projects: [], handoffs: [] };
    const created = await upsertProject(config, {
      root,
      name: 'skills',
      documents: '.agentic-dev/drafts/*.md',
    });
    assert.deepEqual(created.documents, ['.agentic-dev/drafts/*.md']);

    const catalog = await projectCatalog(created);
    assert.equal(catalog.error, undefined);
    const draftDocs = catalog.other
      .filter(doc => doc.path.startsWith('.agentic-dev/drafts/'))
      .map(doc => ({ path: doc.path, name: doc.name }));
    assert.deepEqual(draftDocs, [
      { path: '.agentic-dev/drafts/one.md', name: '草稿一' },
      { path: '.agentic-dev/drafts/two.md', name: '草稿二' },
    ]);

    const save = documents => upsertProject({ projects: [], handoffs: [] }, { root, name: 'skills', documents });
    await assert.rejects(() => save(['.agentic-dev/drafts/*.txt']), /通配路径/);
    await assert.rejects(() => save(['.agentic-dev/drafts/**/*.md']), /通配路径/);
    const zeroMatch = await save(['.agentic-dev/drafts/missing-*.md']);
    assert.deepEqual(zeroMatch.documents, ['.agentic-dev/drafts/missing-*.md']);
  });

  it('allows pre-configuring extra-document wildcards before matching folders or files exist', async () => {
    const root = await makeTempDir();
    const config = { projects: [], handoffs: [] };
    const patterns = ['.agentic-dev/drafts/*.md', 'future-docs/*/notes-*.md'];
    const created = await upsertProject(config, { root, name: 'early', documents: patterns });
    assert.deepEqual(created.documents, patterns);

    const emptyCatalog = await projectCatalog(created);
    assert.equal(emptyCatalog.error, undefined);
    assert.equal(emptyCatalog.other.some(doc => doc.path.endsWith('.md') && (doc.path.startsWith('.agentic-dev/drafts/') || doc.path.startsWith('future-docs/'))), false);

    await writeTree(root, {
      '.agentic-dev/drafts/later.md': '# 后补草稿\n',
      'future-docs/a/notes-1.md': '# 后补笔记一\n',
      'future-docs/a/notes-2.md': '# 后补笔记二\n',
    });
    const filledCatalog = await projectCatalog(created);
    const laterPaths = filledCatalog.other.map(doc => doc.path).filter(item =>
      item.startsWith('.agentic-dev/drafts/') || item.startsWith('future-docs/')).sort();
    assert.deepEqual(laterPaths, [
      '.agentic-dev/drafts/later.md',
      'future-docs/a/notes-1.md',
      'future-docs/a/notes-2.md',
    ]);
  });

  it('rejects malformed or non-Markdown wildcard entries and zero-match tracker roots', async () => {
    const root = await validationFixture();
    const save = payload => upsertProject({ projects: [], handoffs: [] }, { root, name: 'skills', ...payload });
    for (const bad of ['**/.scratch', '*/notes/*', '../*/x']) {
      await assert.rejects(() => save({ trackerRoots: [bad] }), /通配路径/);
    }
    await assert.rejects(() => save({ documents: ['*/docs/agents/issue-tracker.txt'] }), /通配路径/);
    await assert.rejects(() => save({ trackerRoots: ['*/missing'] }), /没有匹配/);
    const zeroMatchDocs = await save({ documents: ['*/missing.md'] });
    assert.deepEqual(zeroMatchDocs.documents, ['*/missing.md']);
  });
});

describe('wildcard watch targets', () => {
  it('watches expanded wildcard tracker roots instead of falling back to the default root', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, '.scratch'), { recursive: true });
    await fs.mkdir(path.join(root, 'skill-a', '.scratch'), { recursive: true });
    const isDirectory = target => {
      try {
        return statSync(target).isDirectory();
      } catch {
        return false;
      }
    };
    const result = computeWatchTargets({
      root,
      project: { trackerRoots: ['*/.scratch'] },
      expandedTrackerRoots: ['skill-a/.scratch'],
      isDirectory,
    });
    const relative = result.directories.map(dir => path.relative(root, dir).split(path.sep).join('/'));
    assert.ok(relative.includes('skill-a/.scratch'));
    assert.equal(relative.includes('.scratch'), false);
  });
});
