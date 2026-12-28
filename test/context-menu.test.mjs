import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  buildDocMenuItems,
  buildProjectMenuItems,
  buildSkillCommand,
  clampMenuPosition,
  inferDocKind,
  joinAbsPath,
  normalizeRelPath,
  toProjectRelativeDir,
} from '../public/context-menu.mjs';
import { projectPage } from '../public/app.js';
import { hasIcon } from '../public/icons.mjs';
import { getLocale, setLocale, t } from '../public/i18n.mjs';
import { createRouter } from '../routes.mjs';

const tempDirs = [];
const previousLocale = getLocale();

async function makeTempDir(prefix = 'matt-deck-ctx-') {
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

describe('context-menu path and command helpers', () => {
  it('normalizes relative paths and joins absolute paths cleanly', () => {
    assert.equal(normalizeRelPath('.\\docs\\spec.md'), 'docs/spec.md');
    assert.equal(normalizeRelPath('./.scratch/demo/issues/01.md'), '.scratch/demo/issues/01.md');
    assert.equal(joinAbsPath('C:\\Projects\\matt-deck\\', '.scratch\\demo\\spec.md'), 'C:/Projects/matt-deck/.scratch/demo/spec.md');
    assert.equal(joinAbsPath('C:/Projects/matt-deck/', ''), 'C:/Projects/matt-deck');
  });

  it('converts selected folder paths to project-relative dirs with strict boundary checks', () => {
    assert.equal(toProjectRelativeDir('D:\\Projects\\Demo\\', 'd:/projects/demo/Docs/Research/'), 'Docs/Research');
    assert.equal(toProjectRelativeDir('D:/proj', 'D:/proj'), '.');
    assert.equal(toProjectRelativeDir('D:/proj/', 'd:\\proj\\'), '.');
    assert.equal(toProjectRelativeDir('D:/proj', 'D:/proj-2'), null);
    assert.equal(toProjectRelativeDir('D:/proj', 'D:/proj-2/sub'), null);
    assert.equal(toProjectRelativeDir('D:/proj', 'D:/proj/../other'), null);
    assert.equal(toProjectRelativeDir('D:/proj', '../outside'), null);
    assert.equal(toProjectRelativeDir('D:/proj', 'C:/proj/sub'), null);
    assert.equal(toProjectRelativeDir('/home/user/proj', '/home/user/proj/Docs/Sub/'), 'Docs/Sub');
    assert.equal(toProjectRelativeDir('/home/user/proj', '/home/user/proj'), '.');
    assert.equal(toProjectRelativeDir('/home/user/proj', '/Home/user/proj/sub'), null);
    assert.equal(toProjectRelativeDir('/home/user/proj', '/home/user/proj-2/sub'), null);
    assert.equal(toProjectRelativeDir('', 'D:/proj/sub'), null);
    assert.equal(toProjectRelativeDir('D:/proj', ''), null);
    assert.equal(toProjectRelativeDir(null, undefined), null);
  });

  it('infers bug and inbox kinds for common directories, custom resolvedDirs, and avoids root over-matching', () => {
    assert.equal(inferDocKind('bugs/BUG-1.md'), 'bug');
    assert.equal(inferDocKind('docs/bugs/BUG-2.md'), 'bug');
    assert.equal(inferDocKind('inbox/idea.md'), 'inbox');
    assert.equal(inferDocKind('docs/inbox/idea-2.md'), 'inbox');

    const customDirs = { bugs: 'qa/defects/', inbox: 'ideas/raw' };
    assert.equal(inferDocKind('qa/defects/crash.md', '', customDirs), 'bug');
    assert.equal(inferDocKind('ideas/raw/feature.md', '', customDirs), 'inbox');
    assert.equal(inferDocKind('docs/guide.md', '', customDirs), 'doc');

    // dir === '.' or empty must never classify arbitrary root docs as bug or inbox
    const rootDirs = { bugs: '.', inbox: '' };
    assert.equal(inferDocKind('README.md', '', rootDirs), 'doc');
    assert.equal(inferDocKind('docs/guide.md', '', rootDirs), 'doc');
  });

  it('builds /triage commands in buildDocMenuItems for external and custom resolvedDirs', () => {
    const externalProject = {
      id: 'ext',
      name: '外部项目',
      root: 'D:/Projects/ext',
    };
    const extInboxItems = buildDocMenuItems({ project: externalProject, relPath: 'inbox/idea.md' });
    assert.equal(extInboxItems.some(i => i.id === 'cmd-triage' && i.payload === '/triage inbox/idea.md'), true);
    const extBugItems = buildDocMenuItems({ project: externalProject, relPath: 'docs/bugs/crash.md' });
    assert.equal(extBugItems.some(i => i.id === 'cmd-triage' && i.payload === '/triage docs/bugs/crash.md'), true);

    const customProject = {
      id: 'custom',
      name: '自定义目录项目',
      root: 'D:/Projects/custom',
      resolvedDirs: { inbox: 'notes/inbox', bugs: 'tracker/defects' },
    };
    const customInboxItems = buildDocMenuItems({ project: customProject, relPath: 'notes/inbox/new-idea.md' });
    assert.equal(customInboxItems.some(i => i.id === 'cmd-triage' && i.payload === '/triage notes/inbox/new-idea.md'), true);
    const customBugItems = buildDocMenuItems({ project: customProject, relPath: 'tracker/defects/issue-1.md' });
    assert.equal(customBugItems.some(i => i.id === 'cmd-triage' && i.payload === '/triage tracker/defects/issue-1.md'), true);
  });

  it('infers document kinds and builds matching Matt skill commands', () => {
    assert.equal(inferDocKind('.scratch/demo/spec.md'), 'spec');
    assert.equal(inferDocKind('.scratch/demo/map.md'), 'map');
    assert.equal(inferDocKind('.scratch/demo/issues/01-a.md'), 'issue');
    assert.equal(inferDocKind('.agentic-dev/bugs/BUG-1.md'), 'bug');
    assert.equal(inferDocKind('.agentic-dev/inbox/idea.md'), 'inbox');
    assert.equal(inferDocKind('README.md'), 'doc');
    assert.equal(inferDocKind('custom/spec.md', 'doc'), 'doc');

    const specCmds = buildSkillCommand('spec', { relPath: '.scratch/demo/spec.md' });
    assert.deepEqual(specCmds.map(c => c.value), [
      '/to-tickets .scratch/demo/spec.md',
      '/implement-spec .scratch/demo/spec.md',
      '/code-review main .scratch/demo/spec.md',
    ]);

    const implCmds = buildSkillCommand('issue', { relPath: '.scratch/demo/issues/01.md', issueKind: 'implementation' });
    assert.deepEqual(implCmds.map(c => c.value), ['/implement .scratch/demo/issues/01.md']);

    const expCmds = buildSkillCommand('issue', {
      relPath: '.scratch/demo/issues/02.md',
      issueKind: 'exploration',
      mapPath: '.scratch/demo/map.md',
    });
    assert.deepEqual(expCmds.map(c => c.value), ['/wayfinder .scratch/demo/map.md .scratch/demo/issues/02.md']);

    const mapCmds = buildSkillCommand('map', { relPath: '.scratch/demo/map.md' });
    assert.deepEqual(mapCmds.map(c => c.value), ['/wayfinder .scratch/demo/map.md']);

    const bugCmds = buildSkillCommand('bug', { relPath: '.agentic-dev/bugs/BUG-1.md' });
    assert.deepEqual(bugCmds.map(c => c.value), ['/triage .agentic-dev/bugs/BUG-1.md']);

    const inboxCmds = buildSkillCommand('inbox', { relPath: '.agentic-dev/inbox/idea.md' });
    assert.deepEqual(inboxCmds.map(c => c.value), ['/triage .agentic-dev/inbox/idea.md']);

    assert.deepEqual(buildSkillCommand('doc', { relPath: 'README.md' }), []);
  });

  it('builds different menu items for browser mode vs desktop mode', () => {
    const project = { id: 'p1', name: '示例项目', root: 'C:/Projects/demo' };

    const webProjectItems = buildProjectMenuItems(project, { isDesktop: false });
    assert.equal(webProjectItems.some(i => i.action === 'open-folder' || i.action === 'open-terminal'), false);
    assert.equal(webProjectItems.some(i => i.action === 'copy' && i.payload === 'C:/Projects/demo'), true);
    assert.equal(webProjectItems.some(i => i.action === 'remove-project' && i.danger), true);

    const desktopProjectItems = buildProjectMenuItems(project, { isDesktop: true });
    assert.equal(desktopProjectItems.some(i => i.action === 'open-folder'), true);
    assert.equal(desktopProjectItems.some(i => i.action === 'open-terminal'), true);

    const webDocItems = buildDocMenuItems({
      project,
      relPath: '.scratch/demo/issues/01.md',
      kind: 'issue',
      issueKind: 'implementation',
      hasCheckPrompt: true,
      isDesktop: false,
    });
    assert.equal(webDocItems.some(i => i.action === 'reveal-file' || i.action === 'open-file'), false);
    assert.equal(webDocItems[0].type, 'path', 'the menu opens with a visible path row');
    assert.equal(webDocItems[0].label, '.scratch/demo/issues/01.md');
    assert.equal(webDocItems[0].abs, 'C:/Projects/demo/.scratch/demo/issues/01.md');
    assert.equal(webDocItems.some(i => i.action === 'copy' && i.payload === '.scratch/demo/issues/01.md'), true);
    assert.equal(webDocItems.some(i => i.action === 'copy' && i.payload === 'C:/Projects/demo/.scratch/demo/issues/01.md'), true);
    assert.equal(webDocItems.some(i => i.action === 'check'), true);

    const desktopDocItems = buildDocMenuItems({
      project,
      relPath: '.scratch/demo/spec.md',
      kind: 'spec',
      isDesktop: true,
    });
    assert.equal(desktopDocItems.some(i => i.action === 'reveal-file' && i.payload === 'C:/Projects/demo/.scratch/demo/spec.md'), true);
    assert.equal(desktopDocItems.some(i => i.action === 'open-file' && i.payload === 'C:/Projects/demo/.scratch/demo/spec.md'), true);
  });

  it('clamps context-menu coordinates within viewport margins', () => {
    assert.deepEqual(clampMenuPosition(950, 750, 220, 180, 1000, 800, 8), { left: 772, top: 612 });
    assert.deepEqual(clampMenuPosition(-10, 2, 220, 180, 1000, 800, 8), { left: 8, top: 8 });
  });
});

describe('projectPage graph and context-menu markup', () => {
  it('renders dual-layer graph canvases, toolbar controls, and data-ctx attributes without inline styles', () => {
    const project = {
      id: 'proj-1',
      name: '示例工作区',
      root: 'C:/Projects/demo',
      adrs: [],
      other: [{ name: '路线图', path: 'roadmap.md', mtime: 1000 }],
      inbox: [{ title: '待评估想法', path: '.agentic-dev/inbox/idea.md', mtime: 1000 }],
      bugs: [{ title: '示例缺陷', path: '.agentic-dev/bugs/bug.md', status: 'open', mtime: 1000 }],
      features: [
        {
          id: 'feat-1',
          name: '核心特性',
          spec: { name: '核心规格', path: '.scratch/feat/spec.md', mtime: 1000 },
          map: { name: '探索地图', path: '.scratch/feat/map.md', mtime: 1000 },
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

    const graphHtml = projectPage(project, 'feat-1', { mode: 'graph' });
    assert.match(graphHtml, /class="graph-stage"/);
    assert.match(graphHtml, /data-graph-expand="true"/);
    assert.match(graphHtml, /data-graph-unlock="true"/);
    assert.match(graphHtml, /class="graph-lines graph-lines-base"/);
    assert.match(graphHtml, /class="graph-lines graph-lines-overlay"/);
    assert.match(graphHtml, /data-ctx-doc="\.scratch\/feat\/issues\/01-first\.md"/);
    assert.match(graphHtml, /data-ctx-doc="\.scratch\/feat\/spec\.md"/);
    assert.doesNotMatch(graphHtml, /\sstyle=/i);

    const triageHtml = projectPage(project, 'feat-1', { mode: 'triage' });
    assert.match(triageHtml, /data-ctx-doc="\.agentic-dev\/inbox\/idea\.md"[^>]*data-ctx-kind="inbox"/);
    assert.match(triageHtml, /data-ctx-doc="\.agentic-dev\/bugs\/bug\.md"[^>]*data-ctx-kind="bug"/);
    assert.doesNotMatch(triageHtml, /\sstyle=/i);
  });

  it('serves /context-menu.mjs via the router static asset whitelist', async () => {
    const root = await makeTempDir();
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const route = createRouter({ configPath, skillRoot: path.join(root, 'skills'), handoffDir: path.join(root, 'handoffs') });
    const res = await route({ method: 'GET', pathname: '/context-menu.mjs' });
    assert.equal(res.status, 200);
    assert.match(res.headers['Content-Type'], /text\/javascript/);
    assert.match(res.body, /buildProjectMenuItems/);
  });
});

describe('context-menu English locale', () => {
  it('localizes menu labels while keeping skill command payloads and paths identical', () => {
    setLocale('en');
    const specCmds = buildSkillCommand('spec', { relPath: '.scratch/demo/spec.md' });
    assert.deepEqual(specCmds.map(c => [c.label, c.value]), [
      ['Copy /to-tickets command', '/to-tickets .scratch/demo/spec.md'],
      ['Copy /implement-spec command', '/implement-spec .scratch/demo/spec.md'],
      ['Copy /code-review command', '/code-review main .scratch/demo/spec.md'],
    ]);
    assert.equal(buildSkillCommand('issue', { relPath: 'a.md', issueKind: 'exploration', mapPath: 'map.md' })[0].label, 'Copy /wayfinder command');
    assert.equal(buildSkillCommand('issue', { relPath: 'a.md' })[0].label, 'Copy /implement command');
    assert.equal(buildSkillCommand('map', { relPath: 'map.md' })[0].label, 'Copy /wayfinder command');
    assert.equal(buildSkillCommand('bug', { relPath: 'bugs/a.md' })[0].label, 'Copy /triage command');

    const project = { id: 'p1', name: 'Demo', root: 'D:/Projects/demo' };
    const projectItems = buildProjectMenuItems(project, { isDesktop: true });
    assert.deepEqual(projectItems.filter(i => i.label).map(i => i.label), [
      'Open containing folder', 'Open terminal', 'Copy project path', 'Refresh project', 'Manage registration', 'Remove registration',
    ]);
    const docItems = buildDocMenuItems({ project, relPath: '.scratch/demo/spec.md', kind: 'spec', hasCheckPrompt: true, isDesktop: true });
    const labels = docItems.filter(i => i.label && i.type !== 'path').map(i => i.label);
    for (const label of ['Copy relative path', 'Copy absolute path', 'Copy check prompt', 'Reveal file', 'Open with default app']) {
      assert.ok(labels.includes(label), 'missing English menu item ' + label);
    }
    assert.ok(!labels.some(label => /[\u4e00-\u9fff]/.test(label)));

    setLocale('zh-CN');
    assert.equal(buildProjectMenuItems(project)[0].label, '复制项目路径');
  });
});

describe('project ordering menu items', () => {
  const project = { id: 'p2', name: '乙项目', root: 'D:/Projects/p2' };

  it('omits ordering actions when index/total is not supplied or there is only one project', () => {
    for (const options of [{}, { isDesktop: true }, { index: 0, total: 1 }]) {
      const items = buildProjectMenuItems(project, options);
      assert.equal(items.some(item => item.action?.startsWith('move-project') || item.action === 'sort-projects-name'), false);
    }
  });

  it('offers move-to-top, move-down and name sort on the first project, without move-up', () => {
    const items = buildProjectMenuItems(project, { isDesktop: true, index: 0, total: 3 });
    const actions = items.map(item => item.action).filter(Boolean);
    assert.ok(actions.includes('move-project-top'));
    assert.equal(actions.includes('move-project-up'), false);
    assert.ok(actions.includes('move-project-down'));
    assert.ok(actions.includes('sort-projects-name'));
    assert.deepEqual([items[2]?.label, items[3]?.type, items[4]?.action], [
      '复制项目路径',
      'separator',
      'move-project-top',
    ]);
  });

  it('offers all four actions on a middle project and omits move-down on the last project', () => {
    const middle = buildProjectMenuItems(project, { index: 1, total: 3 });
    const middleActions = middle.map(item => item.action).filter(Boolean);
    for (const action of ['move-project-top', 'move-project-up', 'move-project-down', 'sort-projects-name']) {
      assert.ok(middleActions.includes(action), 'middle item offers ' + action);
    }

    const last = buildProjectMenuItems(project, { index: 2, total: 3 });
    const lastActions = last.map(item => item.action).filter(Boolean);
    assert.ok(lastActions.includes('move-project-top'));
    assert.ok(lastActions.includes('move-project-up'));
    assert.equal(lastActions.includes('move-project-down'), false);

    for (const items of [middle, last]) {
      assert.notEqual(items[0].type, 'separator', 'menu never starts with a bare separator');
      for (let i = 1; i < items.length; i++) {
        assert.ok(!(items[i].type === 'separator' && items[i - 1].type === 'separator'), 'no adjacent separators');
      }
      assert.notEqual(items.at(-1).type, 'separator', 'menu never ends with a separator');
      assert.equal(items.find(item => item.action === 'move-project-top')?.label, '置顶此项目（移到最前）');
      assert.equal(items.find(item => item.action === 'sort-projects-name')?.label, '按名称排列全部项目');
    }
  });
});

describe('ticket in-progress menu items', () => {
  const project = { id: 'p3', name: '丙项目', root: 'D:/Projects/p3' };
  const rel = '.scratch/demo/issues/01-first.md';
  const marked = { state: 'in-progress', note: 'ZCode 会话', updatedAt: '2026-12-26T04:00:00.000Z', source: 'manual' };
  const workItems = (issue, options = {}) => buildDocMenuItems({ project, relPath: rel, kind: 'issue', issue, ...options })
    .filter(item => String(item.action ?? '').startsWith('ticket-work-'));

  it('offers marking an open ticket, and editing the note or clearing a marked one, for implementation and exploration tickets alike', () => {
    const target = { projectId: 'p3', path: rel };
    for (const kind of ['implementation', 'exploration']) {
      assert.deepEqual(workItems({ kind }).map(item => [item.id, item.label, item.action, item.payload]), [
        ['ticket-work-set', '标记为开发中', 'ticket-work-set', target],
      ]);
      assert.deepEqual(workItems({ kind, inProgress: marked }).map(item => [item.id, item.label, item.action, item.payload]), [
        ['ticket-work-note', '编辑开发备注', 'ticket-work-note', target],
        ['ticket-work-clear', '取消开发中', 'ticket-work-clear', target],
      ]);
      // A ticket waiting for human acceptance is still open: it keeps the toggle.
      const waiting = { kind, status: 'awaiting-human-acceptance', acceptance: true, requiresHumanAcceptance: true };
      assert.deepEqual(workItems(waiting).map(item => item.action), ['ticket-work-set']);
      assert.deepEqual(workItems({ ...waiting, inProgress: marked }).map(item => item.action), ['ticket-work-note', 'ticket-work-clear']);
    }
  });

  it('offers neither item on settled tickets, on other documents or without a ticket record', () => {
    assert.deepEqual(workItems({ complete: true }), []);
    assert.deepEqual(workItems({ cancelled: true }), []);
    assert.deepEqual(workItems({ complete: true, inProgress: marked }), []);
    assert.deepEqual(workItems(null), []);
    const issue = { complete: false, cancelled: false };
    for (const doc of [
      { relPath: '.scratch/demo/spec.md', kind: 'spec' },
      { relPath: '.scratch/demo/map.md', kind: 'map' },
      { relPath: '.agentic-dev/bugs/BUG-1.md', kind: 'bug' },
      { relPath: 'README.md' },
    ]) {
      assert.deepEqual(
        buildDocMenuItems({ project, issue, ...doc }).filter(item => String(item.action ?? '').startsWith('ticket-work-')),
        [],
        doc.relPath,
      );
    }
  });

  it('places the toggle in its own group after the skill commands with registered icons, in both languages', () => {
    const open = { complete: false, cancelled: false };
    const items = buildDocMenuItems({ project, relPath: rel, kind: 'issue', issue: open, hasCheckPrompt: true, isDesktop: true });
    assert.deepEqual(items.map(item => item.id ?? item.type), [
      'path', 'copy-rel', 'copy-abs', 'separator', 'cmd-implement', 'copy-check', 'separator', 'ticket-work-set', 'separator', 'reveal-file', 'open-file',
    ]);
    const web = buildDocMenuItems({ project, relPath: rel, kind: 'issue', issue: { ...open, inProgress: marked } });
    assert.deepEqual(web.slice(-2).map(item => item.action), ['ticket-work-note', 'ticket-work-clear'], 'a marked ticket offers the note editor before the clearing');
    assert.equal(web.at(-1).action, 'ticket-work-clear', 'the group also ends the menu when no desktop actions follow');
    for (const item of [...items, ...web]) {
      if (item.icon) assert.equal(hasIcon(item.icon), true, item.id + ' uses a registered icon');
    }

    const previous = getLocale();
    try {
      setLocale('en');
      assert.deepEqual(workItems(open).map(item => item.label), ['Mark as in progress']);
      assert.deepEqual(workItems({ ...open, inProgress: marked }).map(item => item.label), ['Edit work note', 'Clear in progress']);
      assert.equal(t('ticketInProgress.badge', undefined, 'en'), 'In progress');
    } finally {
      setLocale(previous);
    }
  });
});
