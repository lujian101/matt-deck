import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDeckServer } from '../server.mjs';
import {
  DEFAULT_STATUSES,
  buildSearchIndex,
  isMacPlatform,
  renderSearchResults,
  searchCatalog,
  searchShortcutLabel,
  shouldHandleSearchShortcut,
} from '../public/search.mjs';
import { getLocale, setLocale, t } from '../public/i18n.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

function sampleProjects() {
  return [
    {
      id: 'proj-alpha',
      name: '工作台主干',
      root: 'D:/Repos/matt-deck',
      adrs: [
        { path: 'docs/adr/2026-11-30-zero-build-ui.md', name: 'ADR-0001 零构建前端约定', mtime: 5000 },
      ],
      other: [
        { path: 'README.md', name: 'Matt Deck README', mtime: 3000 },
        { path: 'GLOSSARY.md', name: '通用语言表', mtime: 2500 },
        // Duplicate of spec path in other should be deduplicated
        { path: '.scratch/post-v1/spec.md', name: '跨项目票据发现规格', mtime: 4000 },
      ],
      features: [
        {
          id: '.scratch/post-v1',
          sourceRoot: '.scratch',
          name: '跨项目票据发现规格',
          mtime: 6000,
          spec: { path: '.scratch/post-v1/spec.md', name: '跨项目票据发现规格', mtime: 4000 },
          map: null,
          issues: [
            {
              id: '8',
              name: '增加跨项目全局搜索入口',
              path: '.scratch/post-v1/issues/08-search.md',
              mtime: 6000,
              status: 'ready-for-agent',
              kind: 'implementation',
              complete: false,
              cancelled: false,
              active: false,
              ready: true,
              acceptance: false,
              decision: false,
              waiting: [],
              unknown: [],
              unresolvedDependency: false,
              cyclic: false,
              actionable: true,
            },
          ],
        },
      ],
    },
    {
      id: 'proj-beta',
      name: '硬件通信屏',
      root: 'D:/Repos/sample-app',
      adrs: [
        { path: 'docs/adr/2026-11-28-serial-protocol.md', name: 'ADR-0002 串口帧协议', mtime: 4500 },
      ],
      other: [
        { path: 'docs/plan/roadmap.md', name: 'Sample App 路线图', mtime: 4800 },
      ],
      features: [
        {
          id: 'docs/plan/milestone-1',
          sourceRoot: 'docs/plan',
          name: '里程碑一：配网与显示',
          mtime: 5500,
          spec: { path: 'docs/plan/milestone-1/spec.md', name: '配网与显示规格', mtime: 5200 },
          map: { path: 'docs/plan/milestone-1/map.md', name: '配网探索地图', mtime: 5300 },
          issues: [
            {
              id: '16',
              name: '修复本地重配网超时',
              path: 'docs/plan/milestone-1/issues/16-reprovision.md',
              mtime: 5500,
              status: 'awaiting-human-acceptance',
              kind: 'implementation',
              complete: false,
              cancelled: false,
              active: false,
              ready: false,
              acceptance: true,
              decision: false,
              waiting: [],
              unknown: [],
              unresolvedDependency: false,
              cyclic: false,
              actionable: false,
            },
            {
              id: '2',
              name: '串口通信探索',
              path: 'docs/plan/milestone-1/issues/02-serial.md',
              mtime: 4100,
              status: 'done',
              kind: 'exploration',
              complete: true,
              cancelled: false,
              active: false,
              ready: false,
              acceptance: false,
              decision: false,
              waiting: [],
              unknown: [],
              unresolvedDependency: false,
              cyclic: false,
              actionable: false,
            },
          ],
        },
      ],
    },
  ];
}

test('buildSearchIndex indexes projects, features, issues, ADRs, and docs with deduplication and structured fields', () => {
  const index = buildSearchIndex(sampleProjects());

  const projects = index.filter(item => item.kind === 'project');
  const features = index.filter(item => item.kind === 'feature');
  const issues = index.filter(item => item.kind === 'issue');
  const adrs = index.filter(item => item.kind === 'adr');
  const docs = index.filter(item => item.kind === 'doc');

  assert.equal(projects.length, 2);
  assert.equal(features.length, 2);
  assert.equal(issues.length, 3);
  assert.equal(adrs.length, 2);
  // 2 specs + 1 map + 3 unique other docs (duplicated spec path skipped) = 6
  assert.equal(docs.length, 6);

  const projBeta = projects.find(item => item.projectId === 'proj-beta');
  assert.equal(projBeta.title, '硬件通信屏');
  assert.equal(projBeta.subtitle, 'D:/Repos/sample-app');
  assert.equal(projBeta.featureId, 'docs/plan/milestone-1');
  assert.equal(projBeta.docPath, null);
  assert.equal(projBeta.badge, '1/2 已完成');

  const issue16 = issues.find(item => item.docPath.endsWith('16-reprovision.md'));
  assert.equal(issue16.projectId, 'proj-beta');
  assert.equal(issue16.featureId, 'docs/plan/milestone-1');
  assert.equal(issue16.badge, '待人工验收');
  assert.match(issue16.subtitle, /硬件通信屏/);
  assert.match(issue16.subtitle, /awaiting-human-acceptance/);

  const adr1 = adrs.find(item => item.projectId === 'proj-alpha');
  assert.equal(adr1.typeLabel, '决策');
  assert.equal(adr1.docPath, 'docs/adr/2026-11-30-zero-build-ui.md');
  assert.equal(adr1.badge, 'ADR · 2026-11-30');
});

test('searchCatalog matches across projects for titles, paths, statuses, ADRs, milestones, and handles empty/no-match queries', () => {
  const index = buildSearchIndex(sampleProjects());

  assert.deepEqual(searchCatalog(index, ''), []);
  assert.deepEqual(searchCatalog(index, '   \t  '), []);
  assert.deepEqual(searchCatalog(index, '不存在的关键词xyz'), []);

  // Cross-project ADR query matches both projects
  const adrMatches = searchCatalog(index, 'ADR');
  assert.equal(new Set(adrMatches.map(item => item.projectId)).size, 2);
  assert.ok(adrMatches.some(item => item.title.includes('零构建前端约定')));
  assert.ok(adrMatches.some(item => item.title.includes('串口帧协议')));

  // Raw status query matches issue
  const statusMatches = searchCatalog(index, 'ready-for-agent');
  assert.equal(statusMatches.length, 1);
  assert.equal(statusMatches[0].kind, 'issue');
  assert.equal(statusMatches[0].projectId, 'proj-alpha');

  // Root path & multi-token query across project + keyword
  const rootMatches = searchCatalog(index, 'sample-app');
  assert.ok(rootMatches.some(item => item.kind === 'project' && item.projectId === 'proj-beta'));

  const multiToken = searchCatalog(index, '硬件通信屏 路线图');
  assert.equal(multiToken.length, 1);
  assert.equal(multiToken[0].kind, 'doc');
  assert.equal(multiToken[0].docPath, 'docs/plan/roadmap.md');

  // Milestone query matches feature
  const featureMatches = searchCatalog(index, '里程碑一');
  assert.equal(featureMatches[0].kind, 'feature');
  assert.equal(featureMatches[0].featureId, 'docs/plan/milestone-1');
  assert.equal(featureMatches[0].docPath, null);
});

test('shouldHandleSearchShortcut enforces Ctrl+K/Cmd+K and slash input/modal guards', () => {
  assert.equal(shouldHandleSearchShortcut({ key: 'k', ctrlKey: true }), true);
  assert.equal(shouldHandleSearchShortcut({ key: 'K', metaKey: true }), true);
  assert.equal(shouldHandleSearchShortcut({ key: 'k', ctrlKey: true, shiftKey: true }), false);
  assert.equal(shouldHandleSearchShortcut({ key: 'k', ctrlKey: true, altKey: true }), false);
  assert.equal(shouldHandleSearchShortcut({ key: 'k', ctrlKey: true }, { hasOtherModalOpen: true }), false);
  assert.equal(shouldHandleSearchShortcut({ key: 'k', ctrlKey: true, target: { tagName: 'INPUT' } }), true);

  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'BODY' } }), true);
  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'INPUT' } }), false);
  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'TEXTAREA' } }), false);
  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'SELECT' } }), false);
  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'DIV', isContentEditable: true } }), false);
  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'BODY' } }, { isSearchOpen: true }), false);
  assert.equal(shouldHandleSearchShortcut({ key: '/', target: { tagName: 'BODY' } }, { hasOtherModalOpen: true }), false);
});

test('renderSearchResults escapes HTML cleanly and obeys strict CSP without inline handlers or styles', () => {
  const index = buildSearchIndex([
    {
      id: 'xss',
      name: '<script>alert(1)</script>',
      root: 'D:/Demo/"quoted"',
      adrs: [],
      other: [],
      features: [],
    },
  ]);
  const results = searchCatalog(index, 'alert');
  const html = renderSearchResults({
    query: '<img src=x onerror=alert(1)>',
    results,
    activeIndex: 0,
    indexCount: index.length,
    projectCount: 1,
  });

  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!/style\s*=/i.test(html));
  assert.ok(!/\son[a-z]+\s*=/i.test(html));
  assert.match(html, /role="option" aria-selected="true"/);
  assert.match(html, /data-search-index="0"/);

  const emptyHtml = renderSearchResults({ query: '', results: [], indexCount: 5, projectCount: 2 });
  assert.match(emptyHtml, /已索引 <strong>2<\/strong> 个项目共 <strong>5<\/strong> 条目录记录/);

  const noMatchHtml = renderSearchResults({ query: '<bad>', results: [] });
  assert.ok(noMatchHtml.includes('&lt;bad&gt;'));
  assert.match(noMatchHtml, /没有找到/);
});

test('server serves /search.mjs and index.html exposes global search trigger and dialog', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-search-'));
  const configPath = path.join(tempDir, 'deck.local.json');
  await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
  const server = createDeckServer({ configPath, appRoot: process.cwd() });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const [htmlRes, jsRes] = await Promise.all([
      fetch(`${base}/`),
      fetch(`${base}/search.mjs`),
    ]);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /id="search-trigger"/);
    assert.match(html, /id="search-dialog"/);

    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type'), /text\/javascript/);
    const jsBody = await jsRes.text();
    assert.match(jsBody, /export function buildSearchIndex/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('buildSearchIndex indexes bug and inbox records for triage deep links', () => {
  const project = {
    id: 'proj-triage',
    name: '分流项目',
    root: 'D:/Demo/triage',
    adrs: [],
    other: [],
    features: [],
    bugs: [
      { title: '登录崩溃', path: '.agentic-dev/bugs/BUG-01.md', mtime: 300, status: 'fixing' },
    ],
    inbox: [
      { title: '待定想法', path: '.agentic-dev/inbox/idea.md', mtime: 200 },
    ],
  };
  const index = buildSearchIndex([project]);

  const bug = index.find(item => item.kind === 'bug');
  assert.equal(bug.typeLabel, '缺陷');
  assert.equal(bug.projectId, 'proj-triage');
  assert.equal(bug.featureId, null);
  assert.equal(bug.docPath, '.agentic-dev/bugs/BUG-01.md');
  assert.equal(bug.badge, 'fixing', 'raw bug status stays visible in the badge');
  assert.match(bug.subtitle, /分流项目/);
  assert.match(bug.subtitle, /状态 fixing/);
  assert.match(bug.subtitle, /BUG-01.md/);
  assert.ok(bug.searchText.includes('缺陷'), 'bug records are findable by their kind label');

  const inbox = index.find(item => item.kind === 'inbox');
  assert.equal(inbox.typeLabel, '收件箱');
  assert.equal(inbox.projectId, 'proj-triage');
  assert.equal(inbox.featureId, null);
  assert.equal(inbox.docPath, '.agentic-dev/inbox/idea.md');
  assert.equal(inbox.badge, '未定稿');
  assert.match(inbox.subtitle, /分流项目/);
  assert.ok(inbox.searchText.includes('收件箱'));

  assert.ok(searchCatalog(index, '崩溃').some(item => item.kind === 'bug'));
  assert.ok(searchCatalog(index, '缺陷').some(item => item.kind === 'bug'));
  assert.ok(searchCatalog(index, 'fixing').some(item => item.kind === 'bug'));
  assert.ok(searchCatalog(index, '待定想法').some(item => item.kind === 'inbox'));
  assert.ok(searchCatalog(index, '收件箱').some(item => item.kind === 'inbox'));

  const rendered = renderSearchResults({ query: '崩溃', results: [bug], activeIndex: 0, indexCount: 1, projectCount: 1 });
  assert.ok(rendered.includes('查看详情 ↗'), 'record results deep-link into the docked panel');
  assert.ok(!rendered.includes('打开原文 ↗'), 'search no longer promises a raw-file dialog');
});

test('buildSearchIndex prefers remapped canonicalStatus over raw status label', () => {
  const projects = [{
    id: 'p1',
    name: 'Test',
    root: 'D:/Test',
    features: [{
      id: 'docs/plan/m1',
      name: 'M1',
      mtime: 100,
      issues: [{
        id: '1',
        name: 'Triage item',
        path: 'docs/plan/m1/issues/01-item.md',
        mtime: 100,
        status: 'open',
        canonicalStatus: 'needs-triage',
        kind: 'implementation',
        complete: false,
        cancelled: false,
        active: false,
        ready: false,
        acceptance: false,
        decision: false,
        waiting: [],
        unknown: [],
        unresolvedDependency: false,
        cyclic: false,
        actionable: false,
      }],
    }],
  }];
  const index = buildSearchIndex(projects);
  const issueEntry = index.find(item => item.kind === 'issue');
  assert.equal(issueEntry.badge, '待分流');
  assert.ok(issueEntry.searchText.includes('待分流'));
});

test('DEFAULT_STATUSES and buildSearchIndex unify ticket completion labels and status tones', () => {
  assert.equal(DEFAULT_STATUSES.closed, '已完成');
  assert.equal(DEFAULT_STATUSES.done, '已完成');
  assert.equal(DEFAULT_STATUSES.completed, '已完成');
  assert.equal(DEFAULT_STATUSES.accepted, '已完成');
  assert.equal(DEFAULT_STATUSES.resolved, '已解决');
  assert.equal(Object.values(DEFAULT_STATUSES).includes('已关闭'), false);

  const projects = [{
    id: 'p1',
    name: '状态校验',
    root: 'D:/Status',
    features: [{
      id: '.scratch/f1',
      name: 'F1',
      mtime: 100,
      issues: [
        {
          id: '1', name: '关闭态实施票', path: '.scratch/f1/issues/01.md', mtime: 100,
          status: 'closed', kind: 'implementation', complete: true,
        },
        {
          id: '2', name: '完成态探索票', path: '.scratch/f1/issues/02.md', mtime: 100,
          status: 'resolved', kind: 'exploration', complete: true,
        },
        {
          id: '3', name: '可开工票', path: '.scratch/f1/issues/03.md', mtime: 100,
          status: 'ready-for-agent', kind: 'implementation', actionable: true,
        },
        {
          id: '4', name: '推进中票', path: '.scratch/f1/issues/04.md', mtime: 100,
          status: 'claimed', kind: 'implementation', active: true,
        },
        {
          id: '5', name: '阻塞票', path: '.scratch/f1/issues/05.md', mtime: 100,
          status: 'open', kind: 'implementation', waiting: ['3'],
        },
      ],
    }],
  }];

  const issues = buildSearchIndex(projects).filter(item => item.kind === 'issue');
  const byPath = new Map(issues.map(item => [item.docPath, item]));

  assert.equal(byPath.get('.scratch/f1/issues/01.md').badge, '已完成');
  assert.equal(byPath.get('.scratch/f1/issues/01.md').badgeTone, 'green');
  assert.equal(byPath.get('.scratch/f1/issues/01.md').searchText.includes('已关闭'), false);
  assert.ok(byPath.get('.scratch/f1/issues/01.md').searchText.includes('已完成'));

  assert.equal(byPath.get('.scratch/f1/issues/02.md').badge, '已解决');
  assert.equal(byPath.get('.scratch/f1/issues/02.md').badgeTone, 'green');

  assert.equal(byPath.get('.scratch/f1/issues/03.md').badge, '可开工');
  assert.equal(byPath.get('.scratch/f1/issues/03.md').badgeTone, 'cyan');

  assert.equal(byPath.get('.scratch/f1/issues/04.md').badge, '已领取');
  assert.equal(byPath.get('.scratch/f1/issues/04.md').badgeTone, 'blue');

  assert.equal(byPath.get('.scratch/f1/issues/05.md').badge, '有阻塞');
  assert.equal(byPath.get('.scratch/f1/issues/05.md').badgeTone, 'red');
});

test('English mode resolves DEFAULT_STATUSES live, indexes English labels, and renders English search dialog states', () => {
  setLocale('en');
  assert.equal(DEFAULT_STATUSES.closed, 'Done');
  assert.equal(DEFAULT_STATUSES.resolved, 'Resolved');
  assert.equal(DEFAULT_STATUSES['ready-for-agent'], 'Ready for agent');
  assert.equal(DEFAULT_STATUSES.wontfix, "Won't fix");
  assert.equal(Object.values(DEFAULT_STATUSES).includes('已关闭'), false);

  const index = buildSearchIndex(sampleProjects());
  const project = index.find(item => item.kind === 'project');
  assert.equal(project.typeLabel, 'Project');
  assert.equal(project.badge, '0/1 done');
  const adr = index.find(item => item.kind === 'adr');
  assert.equal(adr.typeLabel, 'Decision');
  const feature = index.find(item => item.kind === 'feature');
  assert.equal(feature.typeLabel, 'Feature');
  assert.equal(feature.badge, '0/1 done');

  const emptyHtml = renderSearchResults({ query: '', results: [], indexCount: 12, projectCount: 2 });
  assert.match(emptyHtml, /Indexed <strong>2<\/strong> projects · <strong>12<\/strong> catalog entries\./);
  assert.match(renderSearchResults({ query: '', projectCount: 1 }), /Indexed <strong>1<\/strong> project ·/);
  assert.ok(emptyHtml.includes('Use ↑↓ to select, Enter to open, Esc to close.'));
  assert.ok(!/[\u4e00-\u9fff]/.test(emptyHtml));

  const noMatch = renderSearchResults({ query: 'missing-xyz', results: [] });
  assert.ok(noMatch.includes('No records match &quot;<strong>missing-xyz</strong>&quot;.'));
  assert.ok(noMatch.includes('Searches loaded catalog metadata only'));

  const enProjects = [{ id: 'p-en', name: 'English Project', root: 'D:/en', features: [{ id: 'f-en', name: 'Feature One', issues: [{ id: '1', name: 'First ticket', path: 'issues/01.md', status: 'ready-for-agent' }] }] }];
  const enIndex = buildSearchIndex(enProjects);
  const results = searchCatalog(enIndex, 'first ticket');
  const listHtml = renderSearchResults({ query: 'first ticket', results, activeIndex: 0 });
  assert.ok(listHtml.includes('1 result found'));
  assert.ok(renderSearchResults({ query: 'english', results: searchCatalog(enIndex, 'english') }).includes('3 results found'));
  assert.ok(listHtml.includes('↑↓ to navigate · Enter to open'));
  assert.ok(listHtml.includes('aria-label="Global search results"'));
  assert.ok(listHtml.includes('View details ↗'));
  assert.ok(renderSearchResults({ query: 'english', results: searchCatalog(enIndex, 'english') }).includes('Jump to view ↗'));
  assert.ok(!/[\u4e00-\u9fff]/.test(listHtml));

  const ticketResults = searchCatalog(enIndex, '01');
  const ticketHtml = renderSearchResults({ query: '01', results: ticketResults });
  assert.ok(ticketHtml.includes('View details ↗'));

  setLocale('zh-CN');
  assert.equal(DEFAULT_STATUSES.closed, '已完成');
  assert.equal(buildSearchIndex(sampleProjects())[0].badge, '0/1 已完成');
});

test('searchShortcutLabel shows ⌘ K on macOS and Ctrl K elsewhere, trusting userAgentData before the legacy platform', () => {
  assert.equal(searchShortcutLabel({ userAgentData: { platform: 'macOS' }, platform: 'Win32' }), '⌘ K');
  assert.equal(searchShortcutLabel({ platform: 'MacIntel' }), '⌘ K');
  assert.equal(searchShortcutLabel({ userAgentData: { platform: 'Windows' }, platform: 'MacIntel' }), 'Ctrl K');
  assert.equal(searchShortcutLabel({ platform: 'Linux x86_64' }), 'Ctrl K');
  assert.equal(searchShortcutLabel({}), 'Ctrl K', 'an unknown platform keeps the non-mac hint');
  assert.equal(searchShortcutLabel(null), 'Ctrl K');
  assert.equal(isMacPlatform({ userAgentData: { platform: 'macOS' } }), true);
  assert.equal(isMacPlatform({ userAgentData: { platform: 'Linux' } }), false);
});

test('index.html ships the Ctrl K badge statically under strict CSP and app.js swaps it per platform', async () => {
  const [html, app] = await Promise.all([
    fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
  ]);
  assert.match(html, /<kbd class="search-kbd">Ctrl K<\/kbd>/, 'the non-mac default stays readable without script');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, 'strict CSP holds: no inline script or handler');
  const chrome = app.slice(app.indexOf('function applyLocaleChrome()'), app.indexOf('function decisionPage('));
  assert.ok(chrome.includes('searchShortcutLabel()'), 'applyLocaleChrome must set the badge from the detected platform');
  assert.ok(chrome.includes("t('topbar.searchTitleMac')"), 'the macOS tooltip must name ⌘K');
  for (const locale of ['zh-CN', 'en']) assert.notEqual(t('topbar.searchTitleMac', undefined, locale), 'topbar.searchTitleMac');
});

test('buildSearchIndex indexes .out-of-scope entries under decisions routing with localized amber badge', () => {
  setLocale('zh-CN');
  const index = buildSearchIndex([
    {
      id: 'proj-oos',
      name: '示例工程',
      root: 'D:/Demo',
      adrs: [],
      outOfScope: [{ name: '团队异步信箱协议硬编码', path: '.out-of-scope/team-inbox.md', mtime: 5000 }],
      other: [],
      features: [],
    },
  ]);
  const hits = searchCatalog(index, '超出范围');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, 'adr');
  assert.equal(hits[0].docPath, '.out-of-scope/team-inbox.md');
  assert.equal(hits[0].badge, '超出范围');
  assert.equal(hits[0].badgeTone, 'amber');

  setLocale('en');
  const enIndex = buildSearchIndex([
    {
      id: 'proj-oos',
      name: 'Demo',
      root: 'D:/Demo',
      adrs: [],
      outOfScope: [{ name: 'Hardcoded mailbox protocol', path: '.out-of-scope/team-inbox.md', mtime: 5000 }],
      other: [],
      features: [],
    },
  ]);
  const enHits = searchCatalog(enIndex, 'out-of-scope');
  assert.equal(enHits.length, 1);
  assert.equal(enHits[0].badge, 'Out of scope');
  setLocale('zh-CN');
});
