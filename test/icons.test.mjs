import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { buildDocMenuItems, buildProjectMenuItems } from '../public/context-menu.mjs';
import { ICON_NAMES, hasIcon, uiIcon } from '../public/icons.mjs';
import { projectPage } from '../public/app.js';
import { getLocale, setLocale } from '../public/i18n.mjs';
import { createRouter } from '../routes.mjs';

const tempDirs = [];
const previousLocale = getLocale();

async function makeTempDir(prefix = 'matt-deck-icons-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

beforeEach(() => { setLocale('zh-CN'); });

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeProject() {
  return {
    id: 'proj-1',
    name: '示例工作区',
    root: 'C:/Projects/demo',
    adrs: [],
    other: [],
    inbox: [],
    bugs: [],
    features: [
      {
        id: 'feat-1',
        name: '核心特性',
        spec: { name: '核心规格', path: '.scratch/feat/spec.md', mtime: 1000 },
        map: null,
        issues: [
          {
            id: '1',
            name: '实施第一项',
            path: '.scratch/feat/issues/01-first.md',
            mtime: 1000,
            status: 'ready-for-agent',
            kind: 'implementation',
            blockerIds: [],
            blockers: '',
            unresolvedDependency: false,
            complete: false,
            cancelled: false,
            active: false,
            ready: true,
            acceptance: false,
            decision: false,
            waiting: [],
            unknown: [],
            cyclic: false,
            actionable: true,
            criteria: { checked: 0, total: 1 },
          },
        ],
        current: null,
        mapSections: [],
        decisions: [],
        mtime: 1000,
      },
    ],
  };
}

describe('inline SVG icon set', () => {
  it('renders CSP-safe decorative SVGs for every registered icon', () => {
    for (const name of ICON_NAMES) {
      const markup = uiIcon(name);
      assert.match(markup, /^<svg class="ui-icon"/, name);
      assert.match(markup, /aria-hidden="true"/, name);
      assert.match(markup, /focusable="false"/, name);
      assert.equal(/style\s*=/.test(markup), false, name);
      assert.equal(/<script/i.test(markup), false, name);
    }
  });

  it('returns an empty string for unknown icon names', () => {
    assert.equal(uiIcon('does-not-exist'), '');
    assert.equal(uiIcon(''), '');
    assert.equal(uiIcon(undefined), '');
    assert.equal(hasIcon('copy'), true);
    assert.equal(hasIcon('does-not-exist'), false);
  });

  it('provides distinct path-relative and path-absolute linear SVG icons alongside copy and clipboard', () => {
    assert.equal(hasIcon('copy'), true);
    assert.equal(hasIcon('clipboard'), true);
    assert.equal(hasIcon('path-relative'), true);
    assert.equal(hasIcon('path-absolute'), true);

    const rel = uiIcon('path-relative');
    const abs = uiIcon('path-absolute');
    const copy = uiIcon('copy');
    const clipboard = uiIcon('clipboard');

    for (const svg of [rel, abs]) {
      assert.match(svg, /^<svg class="ui-icon" viewBox="0 0 24 24"/);
      assert.match(svg, /stroke="currentColor"/);
      assert.equal(/style\s*=/.test(svg), false);
    }
    assert.notEqual(rel, abs);
    assert.notEqual(rel, copy);
    assert.notEqual(rel, clipboard);
    assert.notEqual(abs, copy);
    assert.notEqual(abs, clipboard);
  });

  it('gives every context menu action a registered icon anchor', () => {
    const project = { id: 'p1', name: '示例项目', root: 'C:/Projects/demo' };
    const menuSets = [
      ...buildProjectMenuItems(project, { isDesktop: false }),
      ...buildProjectMenuItems(project, { isDesktop: true }),
      ...buildProjectMenuItems(project, { isDesktop: false, index: 0, total: 3 }),
      ...buildProjectMenuItems(project, { isDesktop: true, index: 1, total: 3 }),
      ...buildProjectMenuItems(project, { isDesktop: false, index: 2, total: 3 }),
      ...buildDocMenuItems({ project, relPath: 'README.md', isDesktop: false }),
      ...buildDocMenuItems({ project, relPath: 'README.md', isDesktop: true }),
      ...buildDocMenuItems({
        project,
        relPath: '.scratch/demo/spec.md',
        kind: 'spec',
        hasCheckPrompt: true,
        isDesktop: false,
      }),
      ...buildDocMenuItems({ project, relPath: '.scratch/demo/issues/01.md', kind: 'issue', issue: { complete: false, cancelled: false } }),
      ...buildDocMenuItems({ project, relPath: '.scratch/demo/issues/01.md', kind: 'issue', issue: { complete: false, cancelled: false, inProgress: { state: 'in-progress' } } }),
    ].filter(item => item.type !== 'separator');
    for (const item of menuSets) {
      assert.ok(item.icon, 'menu item ' + item.id + ' is missing an icon');
      assert.equal(hasIcon(item.icon), true, 'menu item ' + item.id + ' uses unknown icon ' + item.icon);
    }

    const docItems = buildDocMenuItems({ project, relPath: '.scratch/demo/spec.md', kind: 'spec', isDesktop: false });
    assert.equal(docItems.find(item => item.id === 'copy-rel')?.icon, 'path-relative');
    assert.equal(docItems.find(item => item.id === 'copy-abs')?.icon, 'path-absolute');
  });

  it('renders icon-only graph toolbar controls with accessible labels', () => {
    const html = projectPage(makeProject(), 'feat-1', { mode: 'graph' });
    assert.match(html, /data-graph-zoom="out"[^>]*aria-label="缩小画布"[^>]*><svg class="ui-icon"/);
    assert.match(html, /data-graph-zoom="in"[^>]*aria-label="放大画布"[^>]*><svg class="ui-icon"/);
    assert.match(html, /data-graph-zoom="fit"[^>]*aria-label="适配全图"[^>]*><svg class="ui-icon"/);
    assert.match(html, /data-graph-reset-layout="true"[^>]*aria-label="重置布局"[^>]*><svg class="ui-icon"/);
    assert.match(html, /data-graph-unlock="true"[^>]*aria-label="取消锁定"[^>]*><svg class="ui-icon"/);
    assert.match(html, /data-graph-expand="true"[^>]*aria-label="全屏展开依赖图"[^>]*><svg class="ui-icon"/);
    assert.equal(html.includes('适配全图</button>'), false);
    assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
  });

  it('serves /icons.mjs via the router static asset whitelist', async () => {
    const root = await makeTempDir();
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const route = createRouter({ configPath, skillRoot: path.join(root, 'skills'), handoffDir: path.join(root, 'handoffs') });
    const res = await route({ method: 'GET', pathname: '/icons.mjs' });
    assert.equal(res.status, 200);
    assert.match(res.headers['Content-Type'], /text\/javascript/);
    assert.match(res.body, /uiIcon/);
  });
});
