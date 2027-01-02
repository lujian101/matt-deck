import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { uiIcon } from '../public/icons.mjs';
import {
  LEGACY_ASSESSMENT_STORAGE_KEY,
  OVERLAY_CARD_MAX_BADGES,
  OVERLAY_PREFS_STORAGE_KEY,
  readOverlayPrefs,
  resolveIssueOverlays,
  writeOverlayPrefs,
} from '../public/overlays.mjs';
import {
  ISSUE_FILTERS,
  applyIssueFilter,
  bindNavigationMenu,
  buildAuthorizeLinkPayload,
  buildCheckPrompt,
  buildRegistrationPayload,
  computeTreeDropIndex,
  configDockMarkup,
  createSilentRefresher,
  decisionPage,
  dockAcceptanceEditing,
  featureOptionLabel,
  featureState,
  glossaryView,
  handoffAgeLabel,
  handoffRow,
  isRegistrationForm,
  issueCardClickTarget,
  issueFilterTags,
  knowledgeView,
  matchesIssueFilter,
  mainViewKey,
  mergeAllowedLinks,
  moveProjectIds,
  navMarkup,
  normalizeAllowedLinkValue,
  orderProjectIds,
  projectPage,
  projectTreeMarkup,
  registrationFormMarkup,
  renderCapabilityMap,
  renderFeatureOptions,
  renderOverview,
  revealScrollLeft,
  shouldRepaintOnHashChange,
  skillPage,
  skillInstallCommand,
  skillUpdateCommand,
  sliceAttention,
  globalSettingsFormMarkup,
  specSummaryMarkup,
} from '../public/app.js';
import { docQuickActionsMarkup } from '../public/dock.mjs';
import { formatDate, getLocale, setLocale } from '../public/i18n.mjs';
import { createHandoffUnread } from '../public/unread.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

const publicFile = name => fs.readFile(new URL('../public/' + name, import.meta.url), 'utf8');

test('three-column skeleton keeps #dock aside and drops the #document dialog', async () => {
  const html = await publicFile('index.html');
  assert.match(html, /<aside id="dock" aria-label="详情面板" data-i18n-aria="common\.dockLabel"><\/aside>/, 'dock aside lives in the workspace');
  assert.ok(!html.includes('id="document"'), 'document dialog removed from the skeleton');
  assert.ok(!html.includes('docHistory'), 'no dialog history wiring left in the skeleton');

  const appSource = await publicFile('app.js');
  assert.ok(!appSource.includes("#document"), 'no #document call sites left in app.js');
  assert.ok(!appSource.includes('docHistory'), 'docHistory stack fully removed');
  assert.ok(appSource.includes("from './dock.mjs'"), 'app wires the dock module');
});

test('navigation keeps the wide preference separate from the narrow drawer', () => {
  const narrow = Object.assign(new EventTarget(), { matches: false });
  const attributes = new Map();
  const drawerClasses = new Set();
  const button = Object.assign(new EventTarget(), {
    setAttribute: (name, value) => attributes.set(name, value),
    focus: () => { ownerDocument.activeElement = button; },
  });
  const ownerDocument = { activeElement: button };
  const link = { focus: () => { ownerDocument.activeElement = link; } };
  const sidebar = Object.assign(new EventTarget(), {
    ownerDocument,
    contains: element => element === link,
    querySelector: selector => selector === 'a' ? link : null,
    classList: { toggle: (name, active) => active ? drawerClasses.add(name) : drawerClasses.delete(name) },
  });
  let redraws = 0;
  const closeDrawer = bindNavigationMenu(sidebar, button, narrow, () => { redraws++; });

  function expectMenu({ expanded, hidden = false, drawer = false }) {
    assert.equal(attributes.get('aria-expanded'), String(expanded));
    assert.equal(attributes.get('aria-label'), expanded ? '收起左侧导航' : '展开左侧导航');
    assert.equal(sidebar.hidden, hidden);
    assert.equal(sidebar.inert, !expanded);
    assert.equal(drawerClasses.has('open'), drawer);
  }
  const clickToggle = () => button.dispatchEvent(new Event('click'));
  const resize = matches => {
    narrow.matches = matches;
    narrow.dispatchEvent(new Event('change'));
  };

  closeDrawer();
  expectMenu({ expanded: true });
  clickToggle();
  expectMenu({ expanded: false, hidden: true });
  resize(true);
  expectMenu({ expanded: false });
  clickToggle();
  expectMenu({ expanded: true, drawer: true });
  assert.equal(ownerDocument.activeElement, link);
  resize(false);
  expectMenu({ expanded: false, hidden: true });
  assert.equal(ownerDocument.activeElement, button);

  clickToggle();
  resize(true);
  expectMenu({ expanded: false });
  clickToggle();
  closeDrawer();
  expectMenu({ expanded: false });
  assert.equal(ownerDocument.activeElement, button);
  resize(false);
  expectMenu({ expanded: true });
  assert.equal(redraws, 2);
});

function makeIssue(overrides = {}) {
  return {
    id: '1',
    name: '默认票据',
    path: '.scratch/demo/issues/01-default.md',
    mtime: 1000,
    status: 'ready-for-agent',
    type: '',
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
    criteria: { checked: 0, total: 2 },
    ...overrides,
  };
}

function makeProject(issues, extra = {}) {
  return {
    id: 'proj-1',
    name: '测试项目',
    root: 'D:/Demo/proj-1',
    adrs: [],
    other: [],
    features: [
      {
        id: 'feat-1',
        name: '示例特性',
        spec: null,
        map: null,
        issues,
        current: null,
        mapSections: [],
        decisions: [],
        mtime: 1000,
      },
    ],
    ...extra,
  };
}

test('project page removes specialized assessment summary, checkpoints and 4-dropdown filter bar in favor of generic overlay menu', () => {
  const withStars = (id, stars) => makeIssue({ id, assessment: { difficulty: { stars }, risk: 'low', visibility: 'direct', checkpoint: 'recommended' } });
  const project = makeProject([
    withStars('1', 1), withStars('2', 3),
    makeIssue({ id: '4', assessmentStale: true }),
    { ...withStars('6', 5), kind: 'exploration' },
  ]);
  project.features[0].assessment = { status: 'valid', assessedAt: '2026-12-22T10:00:00Z' };
  for (const locale of ['zh-CN', 'en']) {
    setLocale(locale);
    const html = projectPage(project, 'feat-1', { mode: 'tickets', overlayMenuOpen: true });
    assert.ok(!html.includes('id="assessment-summary"'), `${locale}: no assessment summary card`);
    assert.ok(!html.includes('id="assessment-checkpoints"'), `${locale}: no pause recommendations card`);
    assert.ok(!html.includes('assessment-filter-bar'), `${locale}: no 4-dropdown assessment filter bar`);
    assert.ok(!html.includes('data-assessment-toggle'), `${locale}: no dedicated assessment toggle button`);
    assert.ok(!html.includes('data-assessment-clear'), `${locale}: no clear assessment filters button`);
    assert.match(html, /data-overlay-menu-toggle="true"[^>]* aria-expanded="true"/);
    assert.doesNotMatch(html, /data-overlay-layer-toggle="in-progress"/);
    assert.doesNotMatch(html, /data-overlay-manage-states/);
    assert.match(html, /data-overlay-layer-toggle="assessment"/);
    assert.match(html, /data-overlay-custom-guide="true"/);
  }
});

test('ticket keyword search matches enabled overlay active and badge labels and drops disabled layers', () => {
  const assessed = makeIssue({
    id: '1',
    name: '原生任务甲',
    assessment: { difficulty: { stars: 4 }, risk: 'critical', visibility: 'scenario', checkpoint: 'none' },
    overlays: {
      focus: { active: { label: '本周重点', tone: 'info' } },
    },
  });
  const plain = makeIssue({ id: '2', name: '原生任务乙' });
  const project = makeProject([assessed, plain]);
  project.features[0].assessment = { status: 'valid', assessedAt: '2026-12-22T10:00:00Z' };
  project.overlayLayers = [
    { id: 'assessment', label: '票据评估', defaultEnabled: true, kind: 'companion-readonly', source: 'builtin' },
    { id: 'focus', label: '关注', defaultEnabled: true, kind: 'custom', source: 'project' },
  ];

  const parseCards = html => (html.match(/<article class="panel issue[^"]*"[^>]*>[\s\S]*?<\/article>/g) ?? []).map(card => {
    const attr = key => card.match(new RegExp(`data-${key}="([^"]*)"`))?.[1] ?? '';
    return {
      dataset: { issue: attr('issue'), filters: attr('filters'), overlaySearch: attr('overlay-search') },
      textContent: card.slice(card.indexOf('>') + 1).split('</article>')[0].replace(/<[^>]+>/g, ' '),
    };
  });

  setLocale('zh-CN');
  const enabledHtml = projectPage(project, 'feat-1', { mode: 'tickets' });
  const enabledCards = parseCards(enabledHtml);
  const scopeEnabled = { querySelector: selector => selector === '.issue-grid' ? { querySelectorAll: () => enabledCards } : null };
  applyIssueFilter(scopeEnabled, { issueQuery: '本周重点' });
  assert.deepEqual(enabledCards.filter(c => !c.hidden).map(c => c.dataset.issue), ['1']);

  const disabledFocusHtml = projectPage(project, 'feat-1', { mode: 'tickets', overlayPrefs: { focus: false } });
  const disabledFocusCards = parseCards(disabledFocusHtml);
  const scopeDisabled = { querySelector: selector => selector === '.issue-grid' ? { querySelectorAll: () => disabledFocusCards } : null };
  applyIssueFilter(scopeDisabled, { issueQuery: '本周重点' });
  assert.deepEqual(disabledFocusCards.filter(c => !c.hidden).map(c => c.dataset.issue), []);
});

test('overlay preferences persist per layer and migrate legacy matt-show-assessment preference', () => {
  const backing = new Map([[LEGACY_ASSESSMENT_STORAGE_KEY, 'false']]);
  const storage = {
    getItem: key => backing.get(key) ?? null,
    setItem: (key, value) => backing.set(key, String(value)),
  };
  assert.deepEqual(readOverlayPrefs(storage), { assessment: false });
  writeOverlayPrefs(storage, { assessment: true, 'in-progress': false });
  assert.deepEqual(JSON.parse(backing.get(OVERLAY_PREFS_STORAGE_KEY)), { assessment: true, 'in-progress': false });
  assert.deepEqual(readOverlayPrefs(storage), { assessment: true, 'in-progress': false });
});

test('resolveIssueOverlays enforces 1 active slot in layer order and round-robin max 3 badges with overflow', () => {
  const issue = makeIssue({
    id: '1',
    overlays: {
      'layer-a': {
        active: { label: '活跃甲', tone: 'info' },
        badges: [{ label: '徽章一', tone: 'neutral' }, { label: '徽章二', tone: 'info' }],
        tooltipLines: ['提示甲'],
      },
      'layer-b': {
        active: { label: '活跃乙（应忽略）', tone: 'warn' },
        badges: [{ label: '徽章三', tone: 'warn' }, { label: '徽章四（超上限）', tone: 'danger' }],
        tooltipLines: ['提示乙'],
      },
    },
  });
  const layers = [
    { id: 'layer-a', label: '层甲', defaultEnabled: true },
    { id: 'layer-b', label: '层乙', defaultEnabled: true },
  ];
  const resolved = resolveIssueOverlays(issue, { prefs: {}, layers });
  assert.equal(resolved.active.label, '活跃甲');
  assert.equal(resolved.activeLayerId, 'layer-a');
  assert.equal(resolved.badges.length, OVERLAY_CARD_MAX_BADGES);
  assert.deepEqual(resolved.badges.map(b => b.label), ['徽章一', '徽章三', '徽章二']);
  assert.equal(resolved.overflowCount, 1);
  assert.ok(resolved.tooltipLines.some(line => line.includes('徽章四（超上限）')));
  assert.ok(resolved.searchText.includes('徽章四（超上限）'));
});

test('sliceAttention caps at 6 when collapsed and expands all when toggled', () => {
  const items = Array.from({ length: 8 }, (_, index) => ({ id: index + 1 }));
  const collapsed = sliceAttention(items, false);
  assert.equal(collapsed.total, 8);
  assert.equal(collapsed.hasMore, true);
  assert.equal(collapsed.expanded, false);
  assert.deepEqual(collapsed.visible.map(item => item.id), [1, 2, 3, 4, 5, 6]);

  const expanded = sliceAttention(items, true);
  assert.equal(expanded.total, 8);
  assert.equal(expanded.hasMore, true);
  assert.equal(expanded.expanded, true);
  assert.deepEqual(expanded.visible.map(item => item.id), [1, 2, 3, 4, 5, 6, 7, 8]);

  const small = sliceAttention(items.slice(0, 4), true);
  assert.equal(small.total, 4);
  assert.equal(small.hasMore, false);
  assert.equal(small.expanded, false);
  assert.equal(small.visible.length, 4);
});

test('renderOverview 等人处理 metric counts every human-waiting ticket and opens the full list', () => {
  const issues = Array.from({ length: 8 }, (_, index) =>
    makeIssue({
      id: String(index + 1),
      name: `待处理事项 ${index + 1}`,
      path: `.scratch/demo/issues/0${index + 1}.md`,
      acceptance: index % 3 === 0,
      decision: index % 3 === 1,
      status: index % 3 === 2 ? 'ready-for-human' : 'ready-for-agent',
      canonicalStatus: index % 3 === 2 ? 'ready-for-human' : 'ready-for-agent',
      actionable: false,
    }),
  );
  const projects = [makeProject(issues)];

  const closedHtml = renderOverview({ projects });
  assert.match(closedHtml, /<button type="button" class="panel metric metric-button" data-human-toggle aria-expanded="false" aria-controls="human-section"><span class="row-icon purple">☝<\/span><div><small>等人处理<\/small><strong>8<\/strong>/,
    'the metric counts all three human-waiting kinds: 待人工验收、待拍板、待人工处理');
  assert.ok(!closedHtml.includes('id="human-section"'), 'the list stays hidden until opened');

  const openHtml = renderOverview({ projects, humanOpen: true });
  assert.match(openHtml, /<h2>等人处理<\/h2><span class="badge">8<\/span>/, 'the opened list matches the metric count');
  for (const label of ['待人工验收', '待拍板', '待人工处理']) {
    assert.ok(openHtml.includes('>' + label + '</span>'), 'the list marks ' + label + ' in words');
  }
  assert.ok(openHtml.includes('待处理事项 1'));
  assert.ok(openHtml.includes('待处理事项 8'), 'the full list renders without slicing');
});

test('renderOverview actionable metric opens a list of actionable tickets with reason and scope', () => {
  const ready = makeIssue({ id: '1', name: '可以开工的票', path: '.scratch/demo/issues/01-ready.md' });
  const human = makeIssue({ id: '2', name: '待人工的票', status: 'ready-for-human', canonicalStatus: 'ready-for-human', path: '.scratch/demo/issues/02-human.md' });
  const waiting = makeIssue({ id: '3', name: '等前置的票', blockerIds: ['1'], waiting: ['1'], path: '.scratch/demo/issues/03-waiting.md' });
  const claimed = makeIssue({ id: '4', name: '已领取的票', status: 'in-progress', canonicalStatus: 'in-progress', active: true, ready: false, path: '.scratch/demo/issues/04-claimed.md' });
  const projects = [makeProject([ready, human, waiting, claimed])];

  const closedHtml = renderOverview({ projects, actionableOpen: false });
  assert.match(closedHtml, /<button type="button" class="panel metric metric-button" data-actionable-toggle aria-expanded="false" aria-controls="actionable-section">/, 'the metric is a keyboard-reachable button while closed');
  assert.match(closedHtml, /<strong>1<\/strong>/, 'the metric counts exactly the actionable ticket');
  assert.ok(!closedHtml.includes('id="actionable-section"'), 'the list stays hidden until opened');

  const openHtml = renderOverview({ projects, actionableOpen: true });
  assert.match(openHtml, /data-actionable-toggle aria-expanded="true"/, 'the button reports the expanded state');
  assert.match(openHtml, /<h2>可开工票据<\/h2><span class="badge">1<\/span>/, 'the opened list header matches the metric count');
  assert.ok(openHtml.includes('可以开工的票'), 'the list names the actionable ticket');
  assert.ok(openHtml.includes('class="row-group-head"'), 'rows sit under a project group head');
  assert.ok(openHtml.includes('<strong>测试项目</strong>'), 'the group head names the project');
  assert.ok(openHtml.includes('<small>示例特性</small>'), 'the entry shows its feature scope');
  assert.ok(!openHtml.includes('测试项目 · 示例特性'), 'the project name no longer repeats inside each row');
  assert.match(openHtml, /<small class="row-reason">前置均已满足，可直接开工<\/small>/, 'the entry shows the short reason on its own line');
  assert.match(openHtml, /<div class="actions"><span class="badge cyan">可开工<\/span><\/div>/, 'the entry shows the current action badge');
  assert.ok(openHtml.includes('data-detail-type="issue"'), 'the entry opens the issue detail');
  assert.ok(!openHtml.includes('待人工的票'), 'human-waiting tickets stay out of the list');
  assert.ok(!openHtml.includes('等前置的票'), 'blocked tickets stay out of the list');
  assert.ok(!openHtml.includes('已领取的票'), 'claimed tickets stay out of the list');
});

test('renderOverview tracked lists group tickets by project with per-project heads', () => {
  const first = makeProject([
    makeIssue({ id: '1', name: '甲项目可开工一', path: '.scratch/demo/issues/01-a.md' }),
    makeIssue({ id: '2', name: '甲项目可开工二', path: '.scratch/demo/issues/02-a.md' }),
  ]);
  const second = makeProject([
    makeIssue({ id: '3', name: '乙项目可开工一', path: '.scratch/demo/issues/03-b.md' }),
  ], { id: 'proj-2', name: '乙项目', root: 'D:/Demo/proj-2' });
  const projects = [first, second];

  const openHtml = renderOverview({ projects, actionableOpen: true });
  assert.match(openHtml, /<h2>可开工票据<\/h2><span class="badge">3<\/span>/, 'the section header counts every actionable ticket');
  const headA = openHtml.indexOf('<strong>测试项目</strong>');
  const headB = openHtml.indexOf('<strong>乙项目</strong>');
  assert.ok(headA !== -1 && headB !== -1 && headA < headB, 'both project heads render in catalog order');
  assert.match(openHtml, /<strong>测试项目<\/strong><span class="badge">2<\/span>/, 'the first head carries its own ticket count');
  assert.match(openHtml, /<strong>乙项目<\/strong><span class="badge">1<\/span>/, 'the second head carries its own ticket count');
  const rowA1 = openHtml.indexOf('甲项目可开工一');
  const rowA2 = openHtml.indexOf('甲项目可开工二');
  const rowB1 = openHtml.indexOf('乙项目可开工一');
  assert.ok(headA < rowA1 && rowA1 < rowA2 && rowA2 < headB && headB < rowB1,
    'every row sits under its own project head, so cross-project tickets stay distinguishable');
});

test('renderOverview waiting and checking metrics open lists that name each blocker and doubt', () => {
  const blocker = makeIssue({ id: '1', name: '补齐导入管线', status: 'in-progress', canonicalStatus: 'in-progress', active: true, ready: false, path: '.scratch/demo/issues/01-pipeline.md' });
  const waiting = makeIssue({ id: '2', name: '等前置的票', blockerIds: ['1'], waiting: ['1'], path: '.scratch/demo/issues/02-waiting.md' });
  const doubtful = makeIssue({ id: '3', name: '依赖成环的票', cyclic: true, blockers: 'Blocked by: 旧票（09）', path: '.scratch/demo/issues/03-cycle.md' });
  const ready = makeIssue({ id: '4', name: '可开工的票', path: '.scratch/demo/issues/04-ready.md' });
  const projects = [makeProject([blocker, waiting, doubtful, ready])];

  const closedHtml = renderOverview({ projects });
  assert.match(closedHtml, /<button type="button" class="panel metric metric-button" data-waiting-toggle aria-expanded="false" aria-controls="waiting-section"><span class="row-icon red">◷<\/span><div><small>等前置<\/small><strong>1<\/strong>/, 'the waiting metric is a closed button with its count');
  assert.match(closedHtml, /data-checking-toggle aria-expanded="false" aria-controls="checking-section"><span class="row-icon amber">⚠<\/span><div><small>依赖待核对<\/small><strong>1<\/strong>/, 'the checking metric is a closed button with its count');

  const openHtml = renderOverview({ projects, waitingOpen: true, checkingOpen: true });
  assert.match(openHtml, /<h2>等前置<\/h2><span class="badge">1<\/span>/, 'the waiting list header matches its metric');
  assert.match(openHtml, /<h2>依赖待核对<\/h2><span class="badge">1<\/span>/, 'the checking list header matches its metric');
  assert.match(openHtml, /原始状态 可交给 Agent/, 'rows show the recorded ticket status next to the judgment');
  assert.match(openHtml, /等待前置 #1「补齐导入管线」当前为「已领取」/, 'a waiting row names the blocker title and its current state');
  assert.match(openHtml, /前置依赖形成循环/, 'a checking row explains the cycle doubt');
  assert.match(openHtml, /<div class="actions"><span class="badge red">等前置<\/span><\/div>/, 'waiting rows carry the 等前置 badge');
  assert.match(openHtml, /<div class="actions"><span class="badge amber">依赖待核对<\/span><\/div>/, 'checking rows carry the 依赖待核对 badge');
  assert.ok(!openHtml.includes('<h2>可开工票据</h2>'), 'closed entries stay hidden');
  // The same judgment feeds the query command: waiting and actionable never mix.
  const waitingOnly = renderOverview({ projects, waitingOpen: true });
  assert.ok(waitingOnly.includes('等前置的票'));
  assert.ok(!waitingOnly.includes('04-ready.md'), 'the waiting list excludes actionable tickets');
  const checkingOnly = renderOverview({ projects, checkingOpen: true });
  assert.ok(!checkingOnly.includes('02-waiting.md'), 'the checking list excludes waiting tickets');
  assert.ok(!checkingOnly.includes('04-ready.md'), 'the checking list excludes actionable tickets');
});

test('renderOverview waiting and checking entries show distinct empty results', () => {
  const projects = [makeProject([makeIssue({ complete: true, ready: false, status: 'resolved' })])];
  const html = renderOverview({ projects, waitingOpen: true, checkingOpen: true });
  assert.match(html, /当前没有等待前置的票据/, 'an empty waiting list says so in words');
  assert.match(html, /当前没有依赖待核对的票据/, 'an empty checking list says so in words');
});

test('renderOverview actionable entry distinguishes an empty result from a read error', () => {
  const emptyProjects = [makeProject([makeIssue({ waiting: ['9'], blockerIds: ['9'] })])];
  const emptyHtml = renderOverview({ projects: emptyProjects, actionableOpen: true });
  assert.match(emptyHtml, /当前没有可开工的票据/, 'an empty actionable list says so in words');
  assert.match(emptyHtml, /<strong>0<\/strong>/, 'the metric shows zero');

  const errored = { ...makeProject([]), error: '当前设备无法访问该项目目录' };
  const errorHtml = renderOverview({ projects: [errored], actionableOpen: true });
  assert.match(errorHtml, /1 个项目记录读取异常（测试项目）/, 'a read error is called out next to the list');
  assert.match(errorHtml, /<strong>0<\/strong>/, 'an unreadable project contributes no count');
});

test('renderOverview empty state presents onboarding with document conventions and both entry actions', async () => {
  const html = renderOverview({ projects: [] });
  assert.match(html, /<section[^>]*class="[^"]*onboarding[^"]*"[^>]*aria-label="开箱引导"/, 'the empty overview renders a structured onboarding card');
  assert.match(html, /<button[^>]*data-add="project"[^>]*>登记本地项目<\/button>/, 'the onboarding offers registering a local project');
  assert.match(html, /<button[^>]*data-demo-project[^>]*>加载示例项目<\/button>/, 'the onboarding offers loading the demo project');
  for (const path of ['.scratch/*/spec.md', '.scratch/*/map.md', '.scratch/*/issues/', 'docs/adr/', 'GLOSSARY.md', 'inbox/ · bugs/ · docs/research/']) {
    assert.ok(html.includes(path), 'the onboarding explains the ' + path + ' convention');
  }
  assert.ok(!html.includes('.agentic-dev/'), 'the onboarding does not hardcode .agentic-dev/');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, 'strict CSP holds in the onboarding markup');
  assert.ok(!html.includes('data-actionable-toggle'), 'empty state replaces the zero-value metric dashboard');

  const appSource = await publicFile('app.js');
  assert.match(appSource, /mutate\('projects\/demo'/, 'loading the demo calls the dedicated endpoint');
  const css = await publicFile('style.css');
  assert.match(css, /\.onboarding\s*\{/, 'the onboarding card owns its layout styles');
  assert.match(css, /\.onboarding-path\s*\{/, 'document convention items own their styles');
  const start = css.indexOf('.onboarding');
  const nextComment = css.indexOf('/*', start);
  const onboardingCss = css.slice(start, nextComment > start ? nextComment : undefined);
  assert.match(onboardingCss, /var\(--/, 'onboarding colors come from theme variables');
});

test('issueFilterTags and matchesIssueFilter compose status chips with text query', () => {
  const actionable = makeIssue({ id: '1', name: '可开工票', actionable: true, ready: true });
  const blockedIssue = makeIssue({ id: '2', name: '被阻塞票', actionable: false, waiting: ['1'] });
  const attentionIssue = makeIssue({ id: '3', name: '待验收票', actionable: false, acceptance: true, status: 'awaiting-human-acceptance' });
  const activeIssue = makeIssue({ id: '4', name: '推进中票', actionable: false, ready: false, active: true, status: 'claimed' });
  const doneIssue = makeIssue({ id: '5', name: '已完成票', actionable: false, ready: false, complete: true, status: 'done' });

  assert.deepEqual(issueFilterTags(actionable), ['all', 'incomplete', 'actionable']);
  assert.deepEqual(issueFilterTags(blockedIssue), ['all', 'incomplete', 'blocked']);
  assert.deepEqual(issueFilterTags(attentionIssue), ['all', 'incomplete', 'attention']);
  assert.deepEqual(issueFilterTags(activeIssue), ['all', 'incomplete']);
  assert.deepEqual(issueFilterTags(doneIssue), ['all']);

  assert.equal(matchesIssueFilter(issueFilterTags(actionable), '可开工票', 'actionable', '可开工'), true);
  assert.equal(matchesIssueFilter(issueFilterTags(actionable), '可开工票', 'actionable', '阻塞'), false);
  assert.equal(matchesIssueFilter(issueFilterTags(blockedIssue), '被阻塞票', 'actionable', '阻塞'), false);
  assert.equal(matchesIssueFilter(issueFilterTags(blockedIssue), '被阻塞票', 'blocked', '阻塞'), true);
  assert.equal(matchesIssueFilter(issueFilterTags(doneIssue), '已完成票', 'incomplete', '已完成'), false);

  const recorded = makeIssue({ id: '6', name: '已实施待回写', status: 'open', actionable: false, hasImplementationRecord: true });
  assert.deepEqual(issueFilterTags(recorded), ['all', 'incomplete', 'attention']);
});

test('projectPage renders status quick-filter chips with counts and preserves active filter', () => {
  const project = makeProject([
    makeIssue({ id: '1', name: 'A 可开工', actionable: true }),
    makeIssue({ id: '2', name: 'B 阻塞', actionable: false, waiting: ['1'] }),
    makeIssue({ id: '3', name: 'C 待拍板', actionable: false, decision: true }),
    makeIssue({ id: '4', name: 'D 已关闭', actionable: false, ready: false, complete: true, status: 'done' }),
  ]);

  const html = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'blocked', issueQuery: '阻塞' });
  for (const [id, label] of ISSUE_FILTERS) {
    assert.ok(html.includes(`data-issue-filter="${id}"`), `missing filter chip ${id}`);
    assert.ok(html.includes(label), `missing filter label ${label}`);
  }
  assert.match(html, /data-issue-filter="blocked" aria-pressed="true"/);
  assert.match(html, /value="阻塞"/);
  assert.match(html, /data-filters="all incomplete blocked"/);
});

test('list and graph overlay cards retain stars, critical risk and visibility with generic overlay layer toggle', () => {
  const issue = { ...makeIssue({ id: '1', name: 'Long ticket title' }), assessment: { difficulty: { stars: 1 }, risk: 'critical', visibility: 'scenario' } };
  const project = makeProject([issue]);
  project.features[0].assessment = { status: 'valid', assessedAt: '2026-12-22T10:00:00Z' };
  for (const mode of ['tickets', 'graph']) {
    for (const locale of ['zh-CN', 'en']) {
      setLocale(locale);
      const html = projectPage(project, 'feat-1', { mode });
      const names = locale === 'zh-CN' ? ['1 星', '严重风险', '操作后可见'] : ['1 star', 'Critical risk', 'Visible after action'];
      for (const name of names) assert.ok(html.includes(name), `${mode} ${locale}: ${name}`);
      assert.match(html, /aria-checked="true"[^>]*data-overlay-layer-toggle="assessment"/);
      assert.match(html, /Long ticket title/);
      const hidden = projectPage(project, 'feat-1', { mode, overlayPrefs: { assessment: false } });
      assert.ok(!hidden.includes('issue-overlays'));
      assert.match(hidden, /aria-checked="false"[^>]*data-overlay-layer-toggle="assessment"/);
      assert.match(hidden, /Long ticket title/);
    }
  }
});

test('research filter matches only actionable research exploration tickets, syncs its chip count, and keeps type names text-searchable', () => {
  const researchReady = makeIssue({ id: '1', name: '调研提醒时机', type: 'Research', kind: 'exploration' });
  const researchBlocked = makeIssue({ id: '2', name: '受阻的调研', type: 'research', kind: 'exploration', actionable: false, waiting: ['1'] });
  const researchDone = makeIssue({ id: '3', name: '已完成的调研', type: 'research', kind: 'exploration', actionable: false, ready: false, complete: true, status: 'resolved' });
  const grillingReady = makeIssue({ id: '4', name: '推敲提醒渠道', type: 'grilling', kind: 'exploration' });
  const taskReady = makeIssue({ id: '5', name: '申请发送权限', type: 'task', kind: 'exploration' });
  const customReady = makeIssue({ id: '6', name: '自定义类型票', type: 'implementation', kind: 'implementation' });
  const untypedReady = makeIssue({ id: '7', name: '无类型票', type: '' });

  assert.deepEqual(issueFilterTags(researchReady), ['all', 'incomplete', 'actionable', 'research']);
  for (const issue of [researchBlocked, researchDone, grillingReady, taskReady, customReady, untypedReady]) {
    assert.equal(matchesIssueFilter(issueFilterTags(issue), issue.name, 'research', ''), false, `${issue.name} stays out of the research filter`);
  }
  assert.equal(matchesIssueFilter(issueFilterTags(researchReady), '调研提醒时机', 'research', ''), true);

  // A research ticket whose status resolves to `ready-for-human` waits for a person: it stays
  // out of both the startable filter and the background-research filter.
  const researchHuman = [
    makeIssue({ id: '8', name: '待人工处理的调研票（状态词已映射）', type: 'research', kind: 'exploration', status: 'ready-human', canonicalStatus: 'ready-for-human' }),
    makeIssue({ id: '9', name: '待人工处理的调研票（原始状态直接写待人工）', type: 'research', kind: 'exploration', status: 'ready-for-human' }),
    makeIssue({ id: '10', name: '待人工处理的调研票（带括号附注）', type: 'research', kind: 'exploration', status: ' Ready-for-human（等负责人确认）' }),
  ];
  for (const issue of researchHuman) {
    const tags = issueFilterTags(issue);
    assert.equal(tags.includes('research'), false, `${issue.name} stays out of the research filter`);
    assert.equal(tags.includes('actionable'), false, `${issue.name} no longer counts as startable`);
    assert.equal(matchesIssueFilter(tags, issue.name, 'research', ''), false, `${issue.name} is not listed under the research filter`);
  }

  const html = projectPage(
    makeProject([researchReady, researchBlocked, researchDone, grillingReady, taskReady, customReady, untypedReady]),
    'feat-1',
    { mode: 'tickets', issueFilter: 'research', issueQuery: '' },
  );
  assert.ok(
    html.includes('<button type="button" class="chip" data-issue-filter="research" aria-pressed="true">可后台调研 <span class="chip-count">1</span></button>'),
    'the research chip reports one match and shows as pressed',
  );

  const withHumanTickets = projectPage(
    makeProject([researchReady, ...researchHuman]),
    'feat-1',
    { mode: 'tickets', issueFilter: 'research', issueQuery: '' },
  );
  assert.ok(
    withHumanTickets.includes('<button type="button" class="chip" data-issue-filter="research" aria-pressed="true">可后台调研 <span class="chip-count">1</span></button>'),
    'human-pending research tickets leave the research chip count at one',
  );
  assert.ok(
    withHumanTickets.includes('<button type="button" class="chip" data-issue-filter="actionable" aria-pressed="false">可开工 <span class="chip-count">1</span></button>'),
    'human-pending research tickets leave the startable chip at one',
  );

  // The page filter runs against each card's text content and filter tags; the card slice
  // opens with the tail of the article tag, which textContent would not include.
  const cardText = card => card.slice(card.indexOf('>') + 1).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const cardTags = card => card.match(/data-filters="([^"]*)"/)[1].split(' ');
  const search = query => issueCards(html)
    .filter(card => matchesIssueFilter(cardTags(card), cardText(card), 'all', query))
    .map(card => card.match(/ data-issue="(\d+)"/)[1]);
  for (const [query, expected] of [
    ['可后台并发', ['1', '2', '3']],
    ['需人工参与', ['4']],
    ['前置事务', ['5']],
    ['视情况', ['5']],
    ['其他类型', ['6']],
    ['implementation', ['6']],
  ]) {
    assert.deepEqual(search(query), expected, `text filter finds tickets by "${query}"`);
  }
});

test('refreshes assessment display without replacing a draft or losing a deferred ticket update', async () => {
  let draft = true;
  let result = { projects: [{ id: 'old' }] };
  const applied = [];
  const refresh = createSilentRefresher({
    fetchDeck: async () => result, cooldownMs: 0,
    deferDeck: () => draft, applyAssessment: data => applied.push(['assessment', data]),
    applyDeck: data => applied.push(['deck', data]),
  });
  const old = result;
  refresh.record(old);
  const changed = result = { projects: [{ id: 'new' }] };
  await refresh.trigger();
  await refresh.trigger();
  result = old;
  await refresh.trigger();
  assert.deepEqual(applied, [['assessment', changed], ['assessment', old]]);
  result = changed;
  draft = false;
  await refresh.trigger();
  assert.deepEqual(applied.at(-1), ['deck', changed]);
});

test('createSilentRefresher onScan advances handoff stability on unchanged payloads and repaints once on flip', async () => {
  let clock = 100_000;
  let payload = { projects: [], handoffs: [{ id: 'auto:stock.md', mtimeMs: 100, exists: true }] };
  let applyCount = 0;
  let blockNow = false;
  let blockNextPostFetch = false;
  let scanCalls = 0;
  const handoffUnread = createHandoffUnread();

  const refresher = createSilentRefresher({
    cooldownMs: 3000,
    now: () => clock,
    isBlocked: () => blockNow,
    fetchDeck: async () => {
      blockNow = blockNextPostFetch;
      blockNextPostFetch = false;
      return payload;
    },
    applyDeck: () => { applyCount++; },
    onScan: result => { scanCalls++; return handoffUnread.scan(result.handoffs ?? []); },
  });
  refresher.record(payload);

  // Baseline scan on unchanged payload stays read and unchanged.
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'unchanged');
  assert.equal(handoffUnread.has('auto:stock.md'), false);
  assert.equal(applyCount, 0);

  // New handoff arrives -> snapshot changes and applies once, but no dot yet.
  payload = { projects: [], handoffs: [...payload.handoffs, { id: 'auto:new.md', mtimeMs: 200, exists: true }] };
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'updated');
  assert.equal(handoffUnread.has('auto:new.md'), false);
  assert.equal(applyCount, 1);

  // Same payload again -> onScan still runs, stability flips unread, triggers one repaint.
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'updated');
  assert.equal(handoffUnread.has('auto:new.md'), true);
  assert.equal(applyCount, 2);
  assert.equal(scanCalls, 3, 'three fetches produced exactly three scans (repaint does not scan twice)');

  // Further unchanged scans do not repaint again.
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'unchanged');
  assert.equal(applyCount, 2);
  assert.equal(scanCalls, 4);

  // Unread flip during a post-fetch block defers repaint until an unblocked tick.
  payload = { projects: [], handoffs: [...payload.handoffs, { id: 'auto:third.md', mtimeMs: 300, exists: true }] };
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'updated');
  assert.equal(applyCount, 3);

  blockNextPostFetch = true;
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'blocked');
  assert.equal(handoffUnread.has('auto:third.md'), true, 'scan still advances state while blocked');
  assert.equal(applyCount, 3, 'blocked tick does not repaint');

  blockNow = false; // dialog closed before the next poll
  clock += 10_000;
  assert.equal((await refresher.trigger()).status, 'updated');
  assert.equal(applyCount, 4, 'deferred unread repaint fires once after unblock');
});

test('createSilentRefresher throttles, guards blocked state, skips unchanged data, and recovers on error', async () => {
  let clock = 10_000;
  let blocked = false;
  let fetchCount = 0;
  let applyCount = 0;
  let nextPayload = { projects: [{ id: 'p1', status: 'open' }], handoffs: [] };
  let shouldFail = false;

  const refresher = createSilentRefresher({
    cooldownMs: 3000,
    now: () => clock,
    isBlocked: () => blocked,
    fetchDeck: async () => {
      fetchCount++;
      if (shouldFail) throw new Error('network error');
      return structuredClone(nextPayload);
    },
    applyDeck: () => {
      applyCount++;
    },
  });

  refresher.record(nextPayload);

  // Within cooldown -> throttled
  clock += 1000;
  assert.equal((await refresher.trigger()).status, 'throttled');
  assert.equal(fetchCount, 0);

  // Past cooldown, unchanged payload -> fetched, not applied
  clock += 2500;
  assert.equal((await refresher.trigger()).status, 'unchanged');
  assert.equal(fetchCount, 1);
  assert.equal(applyCount, 0);

  // Blocked (e.g. #editor.open or document hidden) -> skipped
  clock += 4000;
  blocked = true;
  assert.equal((await refresher.trigger()).status, 'blocked');
  assert.equal(fetchCount, 1);

  // Unblocked with changed payload -> applied
  blocked = false;
  nextPayload = { projects: [{ id: 'p1', status: 'done' }], handoffs: [] };
  assert.equal((await refresher.trigger()).status, 'updated');
  assert.equal(fetchCount, 2);
  assert.equal(applyCount, 1);

  // Error on silent refresh -> swallowed, no apply, recovers next cycle
  clock += 4000;
  shouldFail = true;
  assert.equal((await refresher.trigger()).status, 'error');
  assert.equal(applyCount, 1);

  clock += 4000;
  shouldFail = false;
  nextPayload = { projects: [{ id: 'p1', status: 'closed' }], handoffs: [] };
  assert.equal((await refresher.trigger()).status, 'updated');
  assert.equal(applyCount, 2);
});

test('createSilentRefresher discards stale in-flight response when manual record() supersedes it', async () => {
  let resolveFetch;
  let applyCount = 0;
  const refresher = createSilentRefresher({
    cooldownMs: 0,
    fetchDeck: () => new Promise(resolve => { resolveFetch = resolve; }),
    applyDeck: () => { applyCount++; },
  });

  const pending = refresher.trigger();
  refresher.record({ projects: [{ id: 'p1', status: 'manual-newer' }], handoffs: [] });
  resolveFetch({ projects: [{ id: 'p1', status: 'stale-older' }], handoffs: [] });
  const outcome = await pending;
  assert.equal(outcome.status, 'stale');
  assert.equal(applyCount, 0);
});

test('dockAcceptanceEditing blocks the refresh while the confirm bar, focus or unsaved edits are active', () => {
  assert.equal(dockAcceptanceEditing(null), false, 'no document means nothing to protect');
  const calm = { querySelector: () => null, activeElement: null };
  assert.equal(dockAcceptanceEditing(calm), false);

  const openConfirm = {
    querySelector: selector => (selector === '#dock .dock-action-confirm:not([hidden])' ? {} : null),
    activeElement: null,
  };
  assert.equal(dockAcceptanceEditing(openConfirm), true, 'an open confirm bar holds the refresh');

  const focusedNote = {
    querySelector: () => null,
    activeElement: {
      closest: selector => (selector === '#dock' ? {} : null),
      matches: selector => selector.includes('data-action-note'),
    },
  };
  assert.equal(dockAcceptanceEditing(focusedNote), true, 'focus inside the dock reason input holds the refresh');

  const focusOutsideDock = {
    querySelector: () => null,
    activeElement: { closest: () => null, matches: () => true },
  };
  assert.equal(dockAcceptanceEditing(focusOutsideDock), false, 'focus outside the dock keeps the refresh alive');

  const dirtyEditor = {
    querySelector: selector => (selector === '#dock .dock-acceptance-editor[data-dirty="true"]' ? {} : null),
    activeElement: null,
  };
  assert.equal(dockAcceptanceEditing(dirtyEditor), true, 'unsaved acceptance edits hold the refresh');
});

test('app removes dedicated work-state handlers while keeping acceptance wiring and overlay guide', async () => {
  const appSource = await publicFile('app.js');
  for (const legacy of ['/api/ticket-in-progress', '/api/work-states', 'data-overlay-manage-states', 'workStatesDialogMarkup', 'ticket-work-set']) {
    assert.ok(!appSource.includes(legacy), 'legacy reference removed: ' + legacy);
  }
  assert.ok(appSource.includes('customOverlayGuideDialogMarkup'), 'onboarding guide stays wired');
  assert.ok(!appSource.includes('window.prompt'), 'no window.prompt anywhere in the app');
});

test('app wires acceptance saving, the inline confirm, refresh blocking and project-change subscription', async () => {
  const appSource = await publicFile('app.js');
  const delegation = appSource.slice(appSource.indexOf("document.addEventListener('click'"), appSource.indexOf("main.addEventListener('click'"));
  for (const attribute of ['[data-accept-ticket]', '[data-save-human-acceptance]', '[data-confirm-accept-action]', '[data-cancel-accept-action]']) {
    assert.ok(delegation.includes(attribute), 'the click delegation knows ' + attribute);
  }
  assert.ok(delegation.includes('desktop.setHumanAcceptance('), 'saving the acceptance editor calls the desktop bridge');
  assert.ok(appSource.includes("desktop.acceptTicket({ projectId, path: detail.path, sourceRevision: record.sourceRevision, action, note })"), 'the confirmed action carries its note');
  assert.ok(delegation.includes("openAcceptConfirm(action)"), 'reject and wontfix open the inline confirm bar instead of submitting');
  assert.ok(!appSource.includes('window.prompt'), 'no window.prompt anywhere in the app');

  const isBlockedSource = appSource.slice(appSource.indexOf('const refresher = createSilentRefresher'), appSource.indexOf('let acceptingTicket'));
  assert.ok(isBlockedSource.includes('dockAcceptanceEditing()'), 'the silent refresher waits while dock acceptance editing is in progress');
  assert.ok(appSource.includes("desktop.onProjectsChanged(() => refresher.trigger())"), 'project file changes nudge the silent refresher');
  assert.ok(appSource.includes("editor.dataset.dirty = 'true'"), 'typing in the acceptance editor marks it dirty');
});

test('isRegistrationForm survives a form control named id shadowing the form id property', () => {
  const shadowed = { id: { name: 'id' }, getAttribute: name => (name === 'id' ? 'registration' : null) };
  assert.equal(isRegistrationForm(shadowed), true);
  assert.equal(isRegistrationForm({ id: 'registration', getAttribute: () => 'other' }), false);
  assert.equal(isRegistrationForm(null), false);
});

test('projectPage graph mode renders zoom controls, canvas wrappers, drag handles, and reset button under strict CSP while tickets mode omits drag handles', () => {
  const project = makeProject([
    makeIssue({ id: '1', name: '前置票', actionable: true }),
    makeIssue({ id: '2', name: '后续票', blockerIds: ['1'], waiting: ['1'], actionable: false }),
  ]);

  const graphHtml = projectPage(project, 'feat-1', { mode: 'graph' });
  for (const zoomAction of ['out', 'reset', 'in', 'fit']) {
    assert.ok(graphHtml.includes(`data-graph-zoom="${zoomAction}"`), `missing zoom action ${zoomAction}`);
  }
  assert.ok(graphHtml.includes('data-graph-reset-layout="true"'));
  assert.ok(graphHtml.includes('class="graph-canvas-sizer"'));
  assert.ok(graphHtml.includes('class="graph-canvas"'));
  assert.ok(graphHtml.includes('data-graph-drag-handle="true"'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(graphHtml), false);

  const ticketsHtml = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.equal(ticketsHtml.includes('data-graph-drag-handle'), false);
});

test('graph cards expose ticket identity for single-click dock selection', () => {
  const project = makeProject([
    makeIssue({ id: '1', name: '前置票', path: '.scratch/demo/issues/01-pre.md', actionable: true }),
    makeIssue({ id: '2', name: '后续票', path: '.scratch/demo/issues/02-next.md', blockerIds: ['1'], waiting: ['1'], actionable: false }),
  ]);
  const html = projectPage(project, 'feat-1', { mode: 'graph' });
  assert.ok(html.includes('data-ctx-doc=".scratch/demo/issues/01-pre.md"'), 'graph card carries the ticket path');
  assert.ok(html.includes('data-ctx-project="proj-1"'), 'graph card carries the project id');
  assert.ok(html.includes('data-ctx-kind="issue"'), 'graph card identifies the issue kind');
  assert.ok(
    html.includes('data-doc=".scratch/demo/issues/01-pre.md" data-project="proj-1" data-detail-type="issue"'),
    'card title selects the issue detail in the dock',
  );
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, 'strict CSP holds on graph cards');
});

test('ticket, bug, and inbox entries carry detail-type selection attributes', () => {
  const project = makeProject(
    [
      makeIssue({ id: '1', name: '前置票', actionable: true }),
      makeIssue({ id: '2', name: '后续票', blockerIds: ['1'], waiting: ['1'], actionable: false }),
    ],
    {
      inbox: [{ title: '待定想法', path: '.agentic-dev/inbox/idea.md', mtime: 1000 }],
      bugs: [{ title: '登录崩溃', path: '.agentic-dev/bugs/crash.md', mtime: 1000, status: 'open' }],
    },
  );

  const tickets = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(tickets.includes('data-detail-type="issue"'), 'ticket titles select the issue detail');

  const triage = projectPage(project, 'feat-1', { mode: 'triage' });
  assert.ok(triage.includes('data-detail-type="inbox"'), 'inbox rows select the inbox detail');
  assert.ok(triage.includes('data-detail-type="bug"'), 'bug rows select the bug detail');

  const attention = renderOverview({
    projects: [makeProject([makeIssue({ acceptance: true, actionable: false })])],
    humanOpen: true,
  });
  assert.ok(attention.includes('data-detail-type="issue"'), 'human-waiting rows select the issue detail');
});

test('app closes search, follows the target view, and highlights the matching list entry', async () => {
  const appSource = await publicFile('app.js');
  const searchStart = appSource.indexOf('async function selectSearchResult');
  const searchFn = appSource.slice(searchStart, appSource.indexOf('if (hasDom)', searchStart));
  assert.ok(searchFn.indexOf("$('#search-dialog')?.close()") < searchFn.indexOf('resolveSearchTarget(item, state.projects)'),
    'the search dialog closes before the deep link is resolved');
  for (const marker of [
    'resolveSearchTarget(item, state.projects)',
    'state.decisionFilter = target.decisionFilter',
    'state.mode = target.mode',
    'state.feature = target.featureKey',
    'revealSelectedEntry()',
  ]) {
    assert.ok(searchFn.includes(marker), 'missing search landing step: ' + marker);
  }
  for (const marker of ['syncListSelection(detail)', 'matchesDetailSelection(detail, entry.dataset, projectId)']) {
    assert.ok(appSource.includes(marker), 'missing list highlight wiring: ' + marker);
  }
  const dockSource = await publicFile('dock.mjs');
  for (const marker of ['export function resolveSearchTarget', 'export function matchesDetailSelection']) {
    assert.ok(dockSource.includes(marker), 'dock module owns ' + marker);
  }

  const css = await publicFile('style.css');
  assert.match(css, /\.row\.is-selected\s*\{[^}]*box-shadow:\s*inset 3px 0 0 var\(--accent\)/, 'rows show the selected edge');
  assert.match(css, /\.issue-grid \.issue\.is-selected/, 'ticket cards show the selected ring');
  assert.match(css, /\.decision\.is-selected/, 'decision cards show the selected ring');

  const project = makeProject(
    [makeIssue({ id: '1', name: '可开工票', actionable: true })],
    {
      other: [{ name: '项目说明', path: 'README.md', mtime: 1000 }],
      inbox: [{ title: '待定想法', path: '.agentic-dev/inbox/idea.md', mtime: 1000 }],
      bugs: [{ title: '登录崩溃', path: '.agentic-dev/bugs/BUG-01.md', mtime: 1000, status: 'fixing' }],
    },
  );

  const tickets = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(tickets.includes('data-ctx-doc=".scratch/demo/issues/01-default.md" data-ctx-project="proj-1"'),
    'ticket cards expose the highlight identity');
  const triage = projectPage(project, 'feat-1', { mode: 'triage' });
  assert.ok(triage.includes('data-ctx-doc=".agentic-dev/inbox/idea.md" data-ctx-project="proj-1"'),
    'inbox rows expose the highlight identity');
  assert.ok(triage.includes('data-ctx-doc=".agentic-dev/bugs/BUG-01.md" data-ctx-project="proj-1"'),
    'bug rows expose the highlight identity');
  const docs = projectPage(project, 'feat-1', { mode: 'docs' });
  assert.ok(docs.includes('data-ctx-doc="README.md" data-ctx-project="proj-1"'),
    'document rows expose the highlight identity');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(tickets + triage + docs), false, 'strict CSP holds');
});

test('app wires ticket, bug, and inbox details into the dock', async () => {
  const appSource = await publicFile('app.js');
  for (const marker of ['loadRecordIntoDock', 'issueDetailMarkup', 'bugDetailMarkup', 'inboxDetailMarkup', 'dockTypeBadge', 'selectDetail']) {
    assert.ok(appSource.includes(marker), 'missing dock wiring: ' + marker);
  }
  const dockSource = await publicFile('dock.mjs');
  assert.ok(dockSource.includes('data-detail-type'), 'dock templates emit detail-type selection attributes');
});

test('projectPage shows the config check entry in the page header, worded by the report levels', () => {
  const report = (error, info) => ({ summary: { error, info, ok: 10 }, configFiles: [], groups: [] });
  const render = (extra, viewState = { mode: 'docs' }) => projectPage(makeProject([], extra), 'feat-1', viewState);

  const defective = render({ configCheck: report(2, 3) });
  assert.ok(
    defective.includes('<button type="button" class="button config-check has-error" data-config-check="proj-1" aria-pressed="false">配置体检 · <span class="config-check-count">2 异常 · 3 提示</span></button>'),
    'errors and hints are counted on the entry',
  );
  const hinted = render({ configCheck: report(0, 1) });
  assert.ok(
    hinted.includes('class="button config-check has-info" data-config-check="proj-1" aria-pressed="false">配置体检 · <span class="config-check-count">1 提示</span>'),
    'a report with hints only names the hint count',
  );
  const healthy = render({ configCheck: report(0, 0) });
  assert.ok(
    healthy.includes('class="button config-check" data-config-check="proj-1" aria-pressed="false">配置正常</button>'),
    'an all-normal report reads as healthy',
  );

  // The entry sits in the page header next to the registration button.
  const headerStart = defective.indexOf('<div class="intro">');
  const headerEnd = defective.indexOf('<div class="controls">');
  const entryIndex = defective.indexOf('data-config-check="proj-1"');
  const manageIndex = defective.indexOf('data-manage="proj-1"');
  assert.ok(headerStart !== -1 && headerEnd !== -1, 'the page has a header and tab controls');
  assert.ok(headerStart < entryIndex && entryIndex < headerEnd, 'the entry lives in the page header');
  assert.ok(headerStart < manageIndex && manageIndex < headerEnd, 'the registration button stays beside it');

  // No entry for an unreachable project directory or for a scan record without a report.
  assert.ok(!render({ error: '当前设备无法访问该项目目录', configCheck: report(1, 0) }).includes('data-config-check'));
  assert.ok(!render({}).includes('data-config-check'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(defective + hinted + healthy), false);
});

test('configDockMarkup renders the report from the scan record and explains an unavailable one', () => {
  const configCheck = {
    summary: { ok: 1, info: 1, error: 0 },
    configFiles: ['docs/agents/issue-tracker.md'],
    groups: [{
      id: 'override',
      label: '工作台侧覆盖',
      items: [
        { level: 'ok', message: '项目登记未手动指定跟踪目录，以配置文件的目录声明为准', files: [] },
        { level: 'info', message: '入口规范没有「Agent skills」段', files: ['AGENTS.md'] },
      ],
    }],
  };
  const html = configDockMarkup({ project: makeProject([], { configCheck }) });
  assert.match(html, /<span class="badge cyan">配置体检<\/span><h2 class="dock-title">测试项目<\/h2>/, 'the header names the type and the project');
  assert.ok(html.includes('<h3>工作台侧覆盖</h3>'), 'the report body is rendered');
  assert.ok(html.includes('data-doc="AGENTS.md" data-project="proj-1"'), 'related files open inside the owning project');
  assert.ok(html.includes('data-copy="请对项目「测试项目」运行 setup-matt-pocock-skills'), 'the repair prompt targets the project');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);

  assert.ok(configDockMarkup({ project: null }).includes('找不到该项目登记'), 'unknown project');
  assert.ok(
    configDockMarkup({ project: { id: 'x', name: '失联项目', error: '当前设备无法访问该项目目录' } }).includes('当前设备无法访问该项目目录'),
    'unreachable project directory',
  );
  assert.ok(
    configDockMarkup({ project: { id: 'x', name: '旧记录' } }).includes('暂时无法读取配置体检报告'),
    'scan record without a report',
  );
});

test('app routes the config check entry through the detail route and mirrors the selection onto it', async () => {
  const appSource = await publicFile('app.js');
  const handler = appSource.slice(appSource.indexOf("document.addEventListener('click'"));
  assert.ok(handler.includes('[data-config-check]'), 'the click delegation knows the entry attribute');
  assert.ok(handler.includes("selectDetail('config', data.configCheck, data.configCheck)"), 'the entry selects the config detail by project id');

  // Same-view hash changes skip the main repaint, so the selection pass updates the entry in place.
  const syncStart = appSource.indexOf('function syncListSelection');
  const sync = appSource.slice(syncStart, appSource.indexOf('\n}\n', syncStart));
  assert.ok(sync.includes('[data-config-check]'), 'the selection pass mirrors the open report onto the entry');

  const dockDispatch = appSource.slice(appSource.indexOf('function renderDock()'), appSource.indexOf('function findDockRecord'));
  assert.ok(dockDispatch.includes("detail.type === 'config'"), 'the dock dispatches config selections');
  assert.ok(!dockDispatch.includes('/api/doc'), 'the report is rendered from the scan record without a document request');

  const dockSource = await publicFile('dock.mjs');
  assert.ok(dockSource.includes('export function configCheckDetailMarkup'), 'the dock module owns the report template');
  assert.ok(dockSource.includes("'config'"), 'the config detail type is registered for the hash codec');
});

test('config check styles live in the stylesheet', async () => {
  const css = await publicFile('style.css');
  for (const selector of ['.config-check', '.config-check-count', '.config-group', '.config-item', '.config-file', '.config-actions', '.cap-check-summary']) {
    assert.ok(css.includes(selector), 'missing stylesheet rule: ' + selector);
  }
});

test('capability nodes and installed skill cards carry skill-detail selection wiring', () => {
  const projects = [
    {
      id: 'proj-1',
      name: '示例工程',
      adrs: [],
      other: [],
      inbox: [],
      bugs: [],
      features: [
        {
          id: 'feat-1',
          spec: { path: '.scratch/feat-1/spec.md', name: '特性一' },
          map: null,
          decisions: [],
          issues: [{ id: '1', kind: 'implementation', complete: true, criteria: { checked: 1, total: 1 } }],
        },
      ],
    },
  ];
  const skills = [
    { id: 'to-spec', name: '整理交付规格', scope: 'global', presence: 'installed', installed: true, version: null, file: 'C:/skills/to-spec/SKILL.md', description: '规格技能', upstreamPath: 'engineering/to-spec', state: 'current', userInvoked: true },
    { id: 'triage', name: '分流外部问题', scope: 'global', presence: 'installed', installed: true, version: null, file: 'C:/skills/triage/SKILL.md', description: '分流技能', upstreamPath: 'engineering/triage', state: 'update-available', userInvoked: false, argumentHint: 'Issue to triage' },
    { id: 'wizard', name: '运行向导式问答', scope: 'global', presence: 'missing', installed: false, file: null, description: null, upstreamPath: 'engineering/wizard' },
    { id: 'leftover', name: '历史残留', scope: 'global', presence: 'extra', installed: true, version: null, file: 'C:/skills/leftover/SKILL.md', description: '来源不明' },
  ];
  const upstream = { reachable: true, stale: false, error: null, commit: 'abc123def456', committedAt: '2026-12-01T00:00:00Z', fetchedAt: '2026-12-10T00:00:00Z', baselineAt: null, baselineCommit: null };

  const mapHtml = renderCapabilityMap({ projects, skills, handoffs: [], filter: 'all', selectedId: 'to-spec' });
  assert.ok(mapHtml.includes('data-capability-node="to-spec"'), 'capability nodes stay clickable');
  assert.match(mapHtml, /data-capability-node="to-spec" aria-pressed="true"/, 'selected node mirrors the dock selection');
  assert.ok(!mapHtml.includes('cap-detail'), 'in-page quick-reference card is retired');
  assert.ok(!mapHtml.includes('一键复制触发模板'), 'trigger template moved into the dock');

  const installedHtml = skillPage({ projects, skills, skillsUpstream: upstream, handoffs: [], skillsTab: 'installed', selectedCapabilityId: 'C:/skills/to-spec/SKILL.md' });
  assert.ok(installedHtml.includes('data-skill-select="C:/skills/to-spec/SKILL.md"'), 'global skill card selects its document detail');
  assert.match(installedHtml, /class="panel issue skill skill-presence-installed skill-state-current is-selected" data-skill-select="C:\/skills\/to-spec\/SKILL\.md"/, 'selected card is highlighted and carries state classes');
  assert.ok(installedHtml.includes('skill-state-update-available'), 'update-available card gets its tint class');
  assert.ok(installedHtml.includes('skill-presence-missing'), 'missing card gets its tint class');
  assert.ok(installedHtml.includes('skill-presence-extra'), 'extra card gets its tint class');
  assert.ok(!installedHtml.includes('skill-pager'), 'pager hides below the page size');
  assert.ok(installedHtml.includes('主动调用'), 'user-invoked skill carries the trigger badge');
  assert.ok(installedHtml.includes('模型自主'), 'model-auto skill carries the trigger badge');
  assert.ok(installedHtml.includes('调用参数：Issue to triage'), 'argument hint renders on the card');
  assert.ok(installedHtml.includes('已安装技能'), 'installed section renders');
  assert.ok(installedHtml.includes('未安装的上游技能'), 'missing section renders');
  assert.ok(installedHtml.includes('本地多余目录'), 'extra section renders');
  assert.ok(installedHtml.includes('与上游一致'), 'current state badge renders');
  assert.ok(installedHtml.includes('上游有更新'), 'update-available state badge renders');
  assert.ok(installedHtml.includes('复制更新指令'), 'update command copy button renders');
  assert.ok(installedHtml.includes('复制补装指令'), 'install command copy button renders');
  assert.ok(installedHtml.includes('npx skills@latest add mattpocock/skills -s wizard -g -y'), 'install command targets the missing skill id');
  assert.ok(installedHtml.includes('abc123d'), 'upstream commit short id renders');
  assert.ok(installedHtml.includes('data-skills-refresh="1"'), 'upstream refresh button renders');
  assert.ok(installedHtml.includes('data-skills-baseline="1"'), 'baseline button renders while upstream reachable');
  const selectCount = installedHtml.split('data-skill-select="').length - 1;
  assert.equal(selectCount, 6, 'only file-backed cards are selectable (article + name button each)');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(mapHtml + installedHtml), false);
});

test('skill sections paginate independently and clamp out-of-range pages', () => {
  const skills = [];
  for (let i = 0; i < 13; i += 1) {
    skills.push({ id: 'skill-' + i, name: '技能 ' + i, scope: 'global', presence: 'installed', installed: true, version: null, file: 'C:/skills/skill-' + i + '/SKILL.md', description: '第 ' + i + ' 项', upstreamPath: 'engineering/skill-' + i, state: 'current' });
  }
  const upstream = { reachable: true, stale: false, error: null, commit: 'abc123def456', committedAt: '2026-12-01T00:00:00Z', fetchedAt: '2026-12-10T00:00:00Z', baselineAt: null, baselineCommit: null };

  const pageOne = skillPage({ projects: [], skills, skillsUpstream: upstream, handoffs: [], skillsTab: 'installed' });
  assert.ok(pageOne.includes('skill-pager'), 'pager renders past the page size');
  assert.ok(pageOne.includes('第 1 / 2 页 · 共 13 项'), 'pager shows position and total');
  assert.ok(pageOne.includes('data-skill-page="installed:2"'), 'next page targets page two');
  assert.ok(!pageOne.includes('data-skill-page="installed:0"'), 'no page zero');
  const pageOneCards = pageOne.split('article class="panel issue skill').length - 1;
  assert.equal(pageOneCards, 12, 'first page shows exactly the page size');

  const pageTwo = skillPage({ projects: [], skills, skillsUpstream: upstream, handoffs: [], skillsTab: 'installed', skillPages: { installed: 2 } });
  const pageTwoCards = pageTwo.split('article class="panel issue skill').length - 1;
  assert.equal(pageTwoCards, 1, 'second page shows the remainder');
  assert.ok(pageTwo.includes('data-skill-page="installed:1"'), 'previous page targets page one');

  const clamped = skillPage({ projects: [], skills, skillsUpstream: upstream, handoffs: [], skillsTab: 'installed', skillPages: { installed: 99 } });
  assert.ok(clamped.includes('第 2 / 2 页'), 'out-of-range page clamps to the last page');
});

test('skills page exposes the active skill root, its source and switching controls', async () => {
  const base = { projects: [], skills: [], handoffs: [], skillsTab: 'installed' };
  const autoHtml = skillPage({ ...base, skillRoot: 'C:/Users/me/.claude/skills', skillRootSource: 'auto' });
  assert.ok(autoHtml.includes('C:/Users/me/.claude/skills'), 'active root path renders');
  assert.ok(autoHtml.includes('来源：自动探测'), 'auto-detected source renders');
  assert.ok(autoHtml.includes('data-skill-root-switch="1"'), 'switch directory action renders');
  assert.ok(!autoHtml.includes('data-skill-root-reset="1"'), 'reset hides without a custom configuration');

  const configuredHtml = skillPage({ ...base, skillRoot: 'C:/custom/skills', skillRootSource: 'configured' });
  assert.ok(configuredHtml.includes('来源：自定义配置'), 'configured source renders');
  assert.ok(configuredHtml.includes('data-skill-root-reset="1"'), 'reset action renders for a custom configuration');

  const envHtml = skillPage({ ...base, skillRoot: 'C:/env/skills', skillRootSource: 'env' });
  assert.ok(envHtml.includes('来源：环境变量 MATT_DECK_SKILLS'), 'env source renders');
  assert.ok(envHtml.includes('当前由环境变量 MATT_DECK_SKILLS 接管'), 'env takeover notice renders');
  assert.match(envHtml, /data-skill-root-switch="1" disabled/, 'switch is disabled while the env var overrides it');

  const mapHtml = skillPage({ ...base, skillsTab: 'map', skillRoot: 'C:/Users/me/.claude/skills', skillRootSource: 'auto' });
  assert.ok(mapHtml.includes('C:/Users/me/.claude/skills'), 'root bar shows on the capability map tab too');

  const limitedHtml = skillPage({
    ...base,
    skillsTab: 'map',
    skillsUpstream: { reachable: false, stale: false, error: 'GitHub API 限流（HTTP 429）；可设置 GITHUB_TOKEN 环境变量提高请求额度', commit: null, committedAt: null, fetchedAt: null, baselineAt: null, baselineCommit: null },
  });
  assert.ok(limitedHtml.includes('GitHub API 限流（HTTP 429）'), 'upstream rate-limit message renders inline without blocking the page');
  assert.ok(limitedHtml.includes('刷新上游状态'), 'the refresh action stays available');

  const appSource = await publicFile('app.js');
  for (const marker of ['/api/settings/skill-root', 'pickSkillFolder', 'data-skill-root-switch', 'data-skill-root-reset', 'skill-root-form']) {
    assert.ok(appSource.includes(marker), 'missing skill root wiring: ' + marker);
  }
  const css = await publicFile('style.css');
  for (const selector of ['.skill-root', '.skill-root-info', '.skill-root-path']) {
    assert.ok(css.includes(selector), 'missing skill root stylesheet rule: ' + selector);
  }
});

test('app routes skill selections through the docked panel', async () => {
  const appSource = await publicFile('app.js');
  for (const marker of ['renderSkillIntoDock', 'skillNodeDetailMarkup', 'skillDocDetailMarkup', 'data-skill-select', 'computeCapabilityCoverage']) {
    assert.ok(appSource.includes(marker), 'missing skill dock wiring: ' + marker);
  }
  const dockSource = await publicFile('dock.mjs');
  assert.ok(dockSource.includes('skillNodeDetailMarkup'), 'dock module owns the node quick-reference template');
  assert.ok(dockSource.includes('skillDocDetailMarkup'), 'dock module owns the installed-skill document template');
});

test('skills page formats scoped copy commands and renders managed badges and job log panel', async () => {
  assert.equal(
    skillInstallCommand('wizard'),
    'npx skills@latest add mattpocock/skills -s wizard -g -y',
  );
  assert.equal(
    skillUpdateCommand({ id: 'tdd', managedBy: 'skills-cli' }),
    'npx skills@latest update tdd -g -y --source mattpocock/skills',
  );
  assert.equal(
    skillUpdateCommand({ id: 'triage', managedBy: 'untracked' }),
    'npx skills@latest add mattpocock/skills -s triage -g -y',
  );

  const skills = [
    {
      id: 'tdd',
      name: '按测试驱动实施',
      scope: 'global',
      presence: 'installed',
      installed: true,
      managedBy: 'skills-cli',
      lockSource: 'mattpocock/skills',
      file: 'C:/Users/me/.agents/skills/tdd/SKILL.md',
      description: 'TDD skill',
      upstreamPath: 'engineering/tdd',
      state: 'update-available',
    },
    {
      id: 'triage',
      name: '分流外部问题',
      scope: 'global',
      presence: 'installed',
      installed: true,
      managedBy: 'untracked',
      lockSource: null,
      file: 'C:/Users/me/.agents/skills/triage/SKILL.md',
      description: 'Triage skill',
      upstreamPath: 'engineering/triage',
      state: 'update-available',
    },
    {
      id: 'research',
      name: '调查问题',
      scope: 'global',
      presence: 'installed',
      installed: true,
      managedBy: 'other-source',
      lockSource: 'someone/else',
      file: 'C:/Users/me/.agents/skills/research/SKILL.md',
      description: 'Research skill',
      upstreamPath: 'engineering/research',
      state: 'update-available',
    },
  ];
  const upstream = { reachable: true, stale: false, error: null, commit: 'abc123def456', committedAt: '2026-12-25T00:00:00Z', fetchedAt: '2026-12-25T00:00:00Z', baselineAt: null, baselineCommit: null };

  const html = skillPage({
    projects: [],
    skills,
    skillsUpstream: upstream,
    handoffs: [],
    skillsTab: 'installed',
    skillRoot: 'C:/Users/me/.agents/skills',
    skillsIsStandardRoot: true,
    skillsJob: {
      jobId: 'job-1',
      action: 'update',
      adopt: false,
      skillIds: ['tdd'],
      command: 'npx skills@latest update tdd -g -y --source mattpocock/skills',
      running: false,
      ok: false,
      cancelled: false,
      expanded: true,
      error: 'Command failed',
      logs: [{ stream: 'stderr', line: 'Network timeout', ts: 1 }],
    },
  });
  assert.ok(html.includes('npx skills@latest update tdd -g -y --source mattpocock/skills'), 'managed copy command is scoped');
  assert.ok(html.includes('npx skills@latest add mattpocock/skills -s triage -g -y'), 'untracked copy command adopts via add');
  assert.ok(!html.includes('data-copy="npx skills@latest update"'), 'no unscoped global update command remains');
  assert.ok(html.includes('未纳管'), 'untracked badge renders');
  assert.ok(html.includes('其他来源'), 'other-source badge renders');
  assert.ok(html.includes('data-skill-job-log="1"'), 'expanded job log renders');
  assert.ok(html.includes('Network timeout'), 'log line renders inside job panel');
  assert.ok(!html.includes('data-skill-cli-run='), 'browser mode hides desktop-only CLI execute buttons');
});

function makeDecisionProjects() {
  const projectA = {
    id: 'proj-a',
    name: '甲项目',
    adrs: [
      { name: '敲定存储方案', path: 'docs/adr/2026-11-18-storage.md', mtime: 300 },
      { name: '拆分服务边界', path: 'docs/adr/2026-11-26-split.md', mtime: 100 },
    ],
    other: [],
    features: [
      {
        id: 'feat-a',
        name: '特性甲',
        spec: { path: '.scratch/feat-a/spec.md', mtime: 900 },
        map: null,
        decisions: [{ title: '实施决策', body: '正文', html: '<p>特性甲决策正文</p>', path: '.scratch/feat-a/spec.md' }],
        issues: [],
        current: null,
        mapSections: [],
        mtime: 900,
      },
    ],
  };
  const projectB = {
    id: 'proj-b',
    name: '乙项目',
    adrs: [{ name: '统一日志格式', path: 'docs/adr/2026-11-22-logging.md', mtime: 200 }],
    other: [],
    features: [],
  };
  const projectC = {
    id: 'proj-c',
    name: '丙项目',
    adrs: [],
    other: [],
    features: [
      {
        id: 'feat-c',
        name: '特性丙',
        spec: null,
        map: null,
        decisions: [],
        issues: [],
        current: null,
        mapSections: [],
        mtime: 0,
      },
    ],
  };
  return [projectA, projectB, projectC];
}

test('decisionPage groups decisions into per-project sections ordered by time desc with a project dropdown', () => {
  const html = decisionPage({ projects: makeDecisionProjects(), decisionFilter: 'all' });

  assert.match(html, /<select id="decision-filter" data-decision-filter-select="true" aria-label="按项目筛选决策">/, 'dropdown present');
  assert.match(html, /<option value="all" selected>全部项目（4）<\/option>/, 'all option selected by default');
  assert.match(html, /<option value="proj-a">甲项目（3）<\/option>/);
  assert.match(html, /<option value="proj-b">乙项目（1）<\/option>/);
  assert.ok(!html.includes('value="proj-c"'), 'projects without decisions get no option');

  assert.ok(html.includes('aria-label="甲项目 的决策"'), 'section per project with decisions');
  assert.ok(html.includes('aria-label="乙项目 的决策"'));
  assert.ok(!html.includes('aria-label="丙项目 的决策"'), 'project without decisions has no section');
  const sectionA = html.slice(html.indexOf('aria-label="甲项目 的决策"'), html.indexOf('aria-label="乙项目 的决策"'));
  assert.ok(sectionA.includes('<h2>甲项目</h2><span class="badge">3</span>'), 'section header shows the decision count');
  assert.ok(sectionA.indexOf('拆分服务边界') < sectionA.indexOf('敲定存储方案'), 'dated records newest first');
  assert.ok(sectionA.indexOf('敲定存储方案') < sectionA.indexOf('特性甲'), 'undated records stay last');

  assert.ok(html.includes('data-doc="docs/adr/2026-11-26-split.md"'), 'decision card selects the doc detail');
  assert.ok(html.includes('data-project="proj-a"'));
  assert.ok(html.includes('决策日期 2026-11-26'));
  assert.ok(html.includes('<summary>实施决策</summary>'), 'decision section preview stays expandable');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, 'strict CSP holds');
});

test('decisionPage honors the in-memory project filter selection', () => {
  const html = decisionPage({ projects: makeDecisionProjects(), decisionFilter: 'proj-b' });
  assert.match(html, /<option value="proj-b" selected>乙项目（1）<\/option>/);
  assert.ok(html.includes('aria-label="乙项目 的决策"'));
  assert.ok(!html.includes('aria-label="甲项目 的决策"'), 'filtered-out project section hidden');
  assert.ok(html.includes('<option value="proj-a">甲项目（3）</option>'), 'dropdown still lists every project with decisions');

  const fallback = decisionPage({ projects: makeDecisionProjects(), decisionFilter: 'ghost' });
  assert.match(fallback, /<option value="all" selected>全部项目（4）<\/option>/, 'unknown filter falls back to all');

  const emptyPage = decisionPage({ projects: [], decisionFilter: 'all' });
  assert.ok(emptyPage.includes('暂无决策记录'));
});

test('app wires the decision project dropdown filter and docked decision details', async () => {
  const appSource = await publicFile('app.js');
  for (const marker of ['decisionBoardMarkup', 'decisionRecords', "id === 'decision-filter'", 'decisionFilter']) {
    assert.ok(appSource.includes(marker), 'missing decision board wiring: ' + marker);
  }
  assert.ok(!appSource.includes('data-decision-filter'), 'legacy chip click handler is removed');
  const dockSource = await publicFile('dock.mjs');
  assert.ok(dockSource.includes('decisionBoardMarkup'), 'dock module owns the decision board template');
  assert.ok(dockSource.includes('groupDecisionsByProject'), 'dock module owns the per-project grouping');
});

test('mainViewKey and shouldRepaintOnHashChange skip main repaint when only dock detail changes', async () => {
  const decisionsBase = mainViewKey(['decisions', undefined, undefined, null]);
  assert.equal(
    shouldRepaintOnHashChange(decisionsBase, ['decisions', 'proj-a', '', { type: 'doc', path: 'docs/adr/01.md' }]),
    false,
    'opening a decision doc on decisions page does not repaint main',
  );
  assert.equal(
    shouldRepaintOnHashChange(decisionsBase, ['decisions', 'proj-b', '', { type: 'doc', path: 'docs/adr/02.md' }]),
    false,
    'switching to another project decision doc stays on decisions view without repaint',
  );
  assert.equal(
    shouldRepaintOnHashChange(decisionsBase, ['decisions', undefined, undefined, null]),
    false,
    'clearing dock selection on decisions page does not repaint main',
  );
  assert.equal(
    shouldRepaintOnHashChange(decisionsBase, ['overview', undefined, undefined, null]),
    true,
    'leaving decisions page repaints main',
  );
  assert.equal(
    shouldRepaintOnHashChange(decisionsBase, ['project', 'proj-a', '', null]),
    true,
    'navigating to a project page repaints main',
  );

  const projectDefault = mainViewKey(['project', 'proj-a', undefined, null]);
  assert.equal(
    shouldRepaintOnHashChange(projectDefault, ['project', 'proj-a', '', { type: 'issue', path: '01.md' }]),
    false,
    'selecting a detail on default feature route does not repaint main',
  );
  assert.equal(
    shouldRepaintOnHashChange(projectDefault, ['project', 'proj-a', 'feat-2', null]),
    true,
    'switching to an explicit feature repaints main',
  );
  assert.equal(
    shouldRepaintOnHashChange(projectDefault, ['project', 'proj-b', undefined, null]),
    true,
    'switching projects repaints main',
  );

  const projectFeature = mainViewKey(['project', 'proj-a', 'feat-1', null]);
  assert.equal(
    shouldRepaintOnHashChange(projectFeature, ['project', 'proj-a', 'feat-1', { type: 'doc', path: 'README.md' }]),
    false,
    'switching detail inside the same project feature does not repaint main',
  );

  assert.equal(
    shouldRepaintOnHashChange('', ['decisions', undefined, undefined, null]),
    true,
    'empty previous view key forces repaint',
  );

  const appSource = await publicFile('app.js');
  assert.ok(appSource.includes('lastRenderedViewKey'), 'paint records the rendered view key');
  const hashStart = appSource.indexOf("window.addEventListener('hashchange'");
  const hashBlock = appSource.slice(hashStart, appSource.indexOf('let dockWasWide', hashStart));
  assert.ok(hashBlock.includes('shouldRepaintOnHashChange(lastRenderedViewKey'), 'hashchange checks view key');
  assert.ok(hashBlock.includes('renderDock()'), 'same-view hashchange updates the dock');
  assert.ok(hashBlock.includes('revealSelectedEntry()'), 'same-view hashchange preserves search reveal');
  assert.ok(hashBlock.indexOf('return;') < hashBlock.indexOf('paint()'), 'same-view path returns before paint() and scrollTo(0, 0)');
});

test('app wires graph single-click selection, blank cancel, independent collapse memory, and fullscreen hiding', async () => {
  const appSource = await publicFile('app.js');
  for (const marker of [
    'syncGraphSelection',
    'selectGraphCard',
    'clearGraphSelection',
    'graphCardPath',
    "selectDetail('issue'",
    'readGraphCollapsed',
    'writeGraphCollapsed',
    'graphDockContext',
    'scheduleGraphFit',
    'fitGraphStage',
    'fullscreenKey',
  ]) {
    assert.ok(appSource.includes(marker), 'missing graph selection wiring: ' + marker);
  }
  assert.match(
    appSource,
    /const collapsePref = graphPage \? state\.dockGraphCollapsed : state\.dock\.collapsed;/,
    'the graph page reads its own collapse memory while other views keep the global pref',
  );
  const css = await publicFile('style.css');
  assert.match(
    css,
    /body\.has-graph-fullscreen #dock\s*\{[^}]*display:\s*none;/,
    'fullscreen hides the dock through layout instead of writing a preference',
  );
  const dockSource = await publicFile('dock.mjs');
  assert.ok(dockSource.includes('graphCollapsed'), 'dock prefs reserve an independent graph collapse field');
});

test('overview, project cards, ticket badges, cross-deps, and stylesheet use unified ticket status labels and tones', async () => {
  const expActionable = makeIssue({
    id: '1', name: '探索前置', kind: 'exploration', actionable: true, ready: true, status: 'open',
  });
  const blockedByExp = makeIssue({
    id: '2', name: '受阻实施', kind: 'implementation', blockerIds: ['1'], waiting: ['1'], actionable: false,
  });
  const activeImp = makeIssue({
    id: '3', name: '推进中实施', kind: 'implementation', active: true, ready: false, actionable: false, status: 'claimed',
  });
  const doneImp = makeIssue({
    id: '4', name: '已完成实施', kind: 'implementation', complete: true, ready: false, actionable: false, status: 'closed',
  });

  const project = makeProject([expActionable, blockedByExp, activeImp, doneImp]);

  const overviewHtml = renderOverview({ projects: [project], attentionExpanded: false });
  assert.ok(overviewHtml.includes('<span>已完成或解决</span>'), 'project card progress label updated');
  assert.ok(overviewHtml.includes('aria-label="已完成或解决的票据 1 / 4"'), 'project card progress aria-label updated');
  assert.equal(overviewHtml.includes('已关闭或解决'), false);
  assert.match(overviewHtml, /<button type="button" class="panel metric metric-button" data-actionable-toggle aria-expanded="false" aria-controls="actionable-section"><span class="row-icon cyan">↗<\/span><div><small>可开工票据<\/small><strong>1<\/strong><\/div><\/button>/);

  const ticketsHtml = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(ticketsHtml.includes('<span class="badge cyan">可开工</span>'));
  assert.ok(ticketsHtml.includes('<span class="badge red">有阻塞</span>'));
  assert.ok(ticketsHtml.includes('<span class="badge blue">已领取</span>'));
  assert.ok(ticketsHtml.includes('<span class="badge green">已完成</span>'));
  assert.ok(ticketsHtml.includes('<span class="dep-status cyan">可开工</span>'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(overviewHtml + ticketsHtml), false, 'strict CSP holds');

  const css = await publicFile('style.css');
  assert.match(css, /\.badge\.cyan\s*\{[^}]*color:\s*var\(--accent-2\)/);
  assert.match(css, /\.row-icon\.cyan\s*\{[^}]*color:\s*var\(--accent-2\)/);
  assert.match(css, /\.deps \.dep-status\.cyan\s*\{[^}]*color:\s*var\(--accent-2\)/);
  assert.match(css, /\.deps \.dep-status\.red\s*\{[^}]*color:\s*var\(--red\)/);
});

// Card markup split at each ticket article; the first slice is the page before the grid.
const issueCards = html => html.split('<article class="panel issue"').slice(1);
// Graph cards prepend a drag handle to the lead; drop it so both modes share one expectation.
const cardStatusRow = card => card.slice(card.indexOf('<div class="card-top">'), card.indexOf('<h3>'))
  .replace(/<button[^>]*>⋮⋮<\/button>/, '');

test('issueCard shows the type badge with its division of labor beside the status in tickets and graph modes', () => {
  const project = makeProject([
    makeIssue({ id: '1', name: '调研票', type: 'research', kind: 'exploration' }),
    makeIssue({ id: '2', name: '原型票', type: 'prototype', kind: 'exploration' }),
    makeIssue({ id: '3', name: '推敲票', type: 'Grilling', kind: 'exploration' }),
    makeIssue({ id: '4', name: '前置事务票', type: 'task', kind: 'exploration' }),
    makeIssue({ id: '5', name: '自定义类型票', type: 'implementation', kind: 'implementation' }),
    makeIssue({ id: '6', name: '带尖括号的类型票', type: 'spike <img>', kind: 'implementation' }),
    makeIssue({ id: '7', name: '无类型票', type: '', kind: 'implementation' }),
  ]);
  const expected = [
    ['1', '<span class="badge cyan">可开工</span><span class="badge issue-type green">调研 · 可后台并发</span>'],
    ['2', '<span class="badge cyan">可开工</span><span class="badge issue-type amber">原型 · 需人工参与</span>'],
    ['3', '<span class="badge cyan">可开工</span><span class="badge issue-type amber">推敲 · 需人工参与</span>'],
    ['4', '<span class="badge cyan">可开工</span><span class="badge issue-type blue">前置事务 · 视情况</span>'],
    ['5', '<span class="badge cyan">可开工</span><span class="badge issue-type">其他类型 · implementation</span>'],
    ['6', '<span class="badge cyan">可开工</span><span class="badge issue-type">其他类型 · spike &lt;img&gt;</span>'],
  ];

  for (const mode of ['tickets', 'graph']) {
    const html = projectPage(project, 'feat-1', { mode, issueFilter: 'all', issueQuery: '' });
    const cards = issueCards(html);
    assert.equal(cards.length, 7, `${mode} renders one card per ticket`);
    for (const [id, lead] of expected) {
      const card = cards.find(item => item.startsWith(` data-issue="${id}"`));
      assert.ok(card, `${mode} renders the card of ticket ${id}`);
      assert.ok(cardStatusRow(card).includes(`<div class="card-top-lead">${lead}</div>`), `${mode} shows status then type badge on ticket ${id}`);
    }
    const untyped = cards.find(item => item.startsWith(' data-issue="7"'));
    assert.match(
      cardStatusRow(untyped),
      /^<div class="card-top"><div class="card-top-lead"><span class="badge cyan">可开工<\/span><\/div><small>0\/2 项勾选<\/small><\/div>$/,
      `${mode} renders no type badge for an untyped ticket`,
    );
    assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, `${mode} obeys strict CSP`);
  }
});

test('projectPage map mode lists each ready exploration ticket with its type badge', () => {
  const project = makeProject([
    makeIssue({ id: '1', name: '调研提醒时机', type: 'research', kind: 'exploration' }),
    makeIssue({ id: '2', name: '走查提醒文案', type: 'prototype', kind: 'exploration' }),
    makeIssue({ id: '3', name: '推敲提醒渠道', type: 'grilling', kind: 'exploration' }),
    makeIssue({ id: '4', name: '申请发送权限', type: 'task', kind: 'exploration' }),
    makeIssue({ id: '5', name: '受阻的调研', type: 'research', kind: 'exploration', actionable: false, waiting: ['4'] }),
    makeIssue({ id: '6', name: '自定义类型票', type: 'implementation', kind: 'implementation' }),
    makeIssue({ id: '7', name: '无类型票', type: '', kind: 'implementation' }),
  ]);
  project.features[0].map = { path: '.scratch/demo/map.md', name: '示例地图' };
  project.features[0].mapSections = [{ title: '目标', html: '<p>摸清提醒时机。</p>' }];
  const mapAside = html => html.slice(html.indexOf('<aside class="panel map-aside">'), html.indexOf('</aside>'));
  const item = (badge, name) =>
    badge + '<button class="link" data-doc=".scratch/demo/issues/01-default.md" data-project="proj-1" data-detail-type="issue" title=".scratch/demo/issues/01-default.md">' + name + '</button>';

  const html = projectPage(project, 'feat-1', { mode: 'map', issueFilter: 'all', issueQuery: '' });
  const aside = mapAside(html);
  assert.deepEqual(
    aside.split('<div class="map-ready">').slice(1).map(part => part.slice(0, part.indexOf('</div>'))),
    [
      item('<span class="badge issue-type green">调研 · 可后台并发</span>', '调研提醒时机'),
      item('<span class="badge issue-type amber">原型 · 需人工参与</span>', '走查提醒文案'),
      item('<span class="badge issue-type amber">推敲 · 需人工参与</span>', '推敲提醒渠道'),
      item('<span class="badge issue-type blue">前置事务 · 视情况</span>', '申请发送权限'),
    ],
    'ready exploration tickets keep map order and show type badges',
  );
  assert.ok(!aside.includes('受阻的调研'), 'blocked tickets stay out of the list');
  assert.ok(!aside.includes('自定义类型票') && !aside.includes('无类型票'), 'implementation tickets stay out of the list');
  assert.ok(aside.endsWith('<button class="button" data-doc=".scratch/demo/map.md" data-project="proj-1" data-ctx-doc=".scratch/demo/map.md" data-ctx-project="proj-1" data-ctx-kind="map" title=".scratch/demo/map.md">查看地图原文 ↗</button>'), 'map source link stays last');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);

  const blockedOnly = makeProject([
    makeIssue({ id: '1', name: '受阻的调研', type: 'research', kind: 'exploration', actionable: false, waiting: ['2'] }),
    makeIssue({ id: '2', name: '被依赖的原型', type: 'prototype', kind: 'exploration', active: true, ready: false, actionable: false, status: 'claimed' }),
  ]);
  blockedOnly.features[0].map = { path: '.scratch/demo/map.md', name: '示例地图' };
  blockedOnly.features[0].mapSections = [];
  const emptyAside = mapAside(projectPage(blockedOnly, 'feat-1', { mode: 'map', issueFilter: 'all', issueQuery: '' }));
  assert.ok(emptyAside.includes('<h2>下一批可探索</h2><p>暂无符合条件的探索票。</p>'), 'no ready ticket keeps the empty note');
});

test('cross-kind dependency sources name the blocker type on ticket cards and in the cross-dependency panel', () => {
  const project = makeProject([
    makeIssue({ id: '1', name: '调研前置', type: 'research', kind: 'exploration' }),
    makeIssue({ id: '2', name: '前置事务票', type: 'task', kind: 'exploration' }),
    makeIssue({ id: '3', name: '无类型探索票', type: '', kind: 'exploration' }),
    makeIssue({ id: '4', name: '自定义类型票', type: 'implementation', kind: 'implementation' }),
    makeIssue({ id: '5', name: '受阻实施票', kind: 'implementation', blockerIds: ['1', '2', '3'], waiting: ['1', '2', '3'], actionable: false }),
    makeIssue({ id: '6', name: '受阻探索票', type: 'grilling', kind: 'exploration', blockerIds: ['4', '1'], waiting: ['4'], actionable: false }),
  ]);
  const sources = card => card.split('<span class="dep-source">').slice(1).map(part => part.slice(0, part.indexOf('</span>')));

  for (const mode of ['tickets', 'graph']) {
    const html = projectPage(project, 'feat-1', { mode, issueFilter: 'all', issueQuery: '' });
    const cards = issueCards(html);
    assert.deepEqual(
      sources(cards.find(card => card.startsWith(' data-issue="5"'))),
      ['来自探索票 · 调研', '来自探索票 · 前置事务', '来自探索票'],
      `${mode}: implementation ticket names the type of each exploration blocker`,
    );
    assert.deepEqual(
      sources(cards.find(card => card.startsWith(' data-issue="6"'))),
      ['来自实施票 · implementation'],
      `${mode}: same-kind blockers keep no source label and custom types show their value`,
    );
    assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, `${mode} obeys strict CSP`);
  }

  const panel = projectPage(project, 'feat-1', { mode: 'graph', issueFilter: 'all', issueQuery: '' });
  assert.deepEqual(
    panel.split('<div class="graph-cross-item">').slice(1).map(item => item.slice(0, item.indexOf('</span>') + 7)),
    [
      '<span class="badge blue">来自探索票 · 调研</span>',
      '<span class="badge blue">来自探索票 · 前置事务</span>',
      '<span class="badge blue">来自探索票</span>',
      '<span class="badge purple">来自实施票 · implementation</span>',
    ],
    'cross-dependency panel badges name the type of each source ticket',
  );
});

test('issueCard renders 4 compact icon quick actions with normalized paths in tickets and graph modes under strict CSP', () => {
  const issue = makeIssue({
    id: '1',
    name: '前置票',
    path: '.\\.scratch\\demo\\issues\\01-pre.md',
    actionable: true,
  });
  const project = makeProject([issue], { root: 'D:\\Demo\\proj-1\\' });
  const expectedRel = '.scratch/demo/issues/01-pre.md';
  const expectedAbs = 'D:/Demo/proj-1/.scratch/demo/issues/01-pre.md';

  for (const mode of ['tickets', 'graph']) {
    const html = projectPage(project, 'feat-1', { mode, issueFilter: 'all', issueQuery: '' });
    assert.ok(!html.includes('复制核对指令 ↗'), `${mode} issueCard drops legacy text button`);
    assert.ok(html.includes('<div class="issue-actions">'), `${mode} renders .issue-actions`);

    const copyRelIdx = html.indexOf(`data-copy="${expectedRel}" aria-label="复制相对路径" title="复制相对路径：${expectedRel}">${uiIcon('path-relative')}</button>`);
    const copyAbsIdx = html.indexOf(`data-copy="${expectedAbs}" aria-label="复制全局路径" title="复制全局路径：${expectedAbs}">${uiIcon('path-absolute')}</button>`);
    const openIdx = html.indexOf(`data-dock-open="${expectedAbs}" aria-label="打开原文" title="打开原文">${uiIcon('external-link')}</button>`);
    const checkIdx = html.indexOf(`data-check="${issue.path}" data-project="proj-1" aria-label="复制核对指令" title="复制核对指令">${uiIcon('clipboard-check')}</button>`);

    assert.ok(copyRelIdx > -1, `${mode} includes copy-relative icon button`);
    assert.ok(copyAbsIdx > copyRelIdx, `${mode} places copy-absolute after copy-relative`);
    assert.ok(openIdx > copyAbsIdx, `${mode} places open-original after copy-absolute`);
    assert.ok(checkIdx > openIdx, `${mode} places copy-check after open-original`);
    assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, `${mode} obeys strict CSP`);
  }

  const rootless = makeProject([makeIssue({ id: '1', path: '.scratch/demo/issues/01-pre.md' })], { root: '' });
  const rootlessHtml = projectPage(rootless, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(rootlessHtml.includes('aria-label="复制相对路径"'));
  assert.ok(!rootlessHtml.includes('aria-label="复制全局路径"'));
  assert.ok(!rootlessHtml.includes('aria-label="打开原文"'));
  assert.ok(rootlessHtml.includes('aria-label="复制核对指令"'));
});

test('ticket entries carry the project-relative path as their hover tooltip', () => {
  const issue = makeIssue({ id: '1', name: '前置票', path: '.\\.scratch\\demo\\issues\\01-pre.md', actionable: true });
  const project = makeProject([issue]);

  for (const mode of ['tickets', 'graph']) {
    const html = projectPage(project, 'feat-1', { mode, issueFilter: 'all', issueQuery: '' });
    const card = issueCards(html)[0];
    assert.ok(card.includes('data-ctx-issue-kind="implementation" title=".scratch/demo/issues/01-pre.md">'), `${mode}: card hover shows the normalized relative path`);
    assert.ok(html.includes('data-detail-type="issue" title=".scratch/demo/issues/01-pre.md">前置票</button>'), `${mode}: title link hover shows the normalized relative path`);
  }

  const overview = renderOverview({ projects: [project], actionableOpen: true });
  assert.ok(overview.includes('title=".scratch/demo/issues/01-pre.md"><span class="row-icon cyan">↗</span>'), 'overview row hover shows the ticket path');
});

test('issueCardClickTarget opens list issue cards on background clicks while ignoring controls, text selection, and non-list cards', async () => {
  const makeTarget = ({ card = null, interactive = null } = {}) => ({
    closest(selector) {
      if (selector.includes('.issue-grid .issue')) return card;
      if (selector.includes('button')) return interactive;
      return null;
    },
  });

  const issueCardEl = {
    dataset: { ctxDoc: '.scratch/demo/issues/01-pre.md', ctxProject: 'proj-1', ctxKind: 'issue' },
  };
  assert.deepEqual(
    issueCardClickTarget(makeTarget({ card: issueCardEl }), ''),
    { projectId: 'proj-1', docPath: '.scratch/demo/issues/01-pre.md' },
  );
  assert.equal(issueCardClickTarget(makeTarget({ card: issueCardEl }), '已划选文本'), null);
  for (const tag of ['button', 'a', 'input', 'select', 'textarea']) {
    assert.equal(issueCardClickTarget(makeTarget({ card: issueCardEl, interactive: { tagName: tag } }), ''), null, `ignores ${tag}`);
  }
  assert.equal(
    issueCardClickTarget(makeTarget({ card: { dataset: { ctxDoc: 'x.md', ctxProject: 'proj-1', ctxKind: 'bug' } } }), ''),
    null,
  );
  assert.equal(issueCardClickTarget(makeTarget({ card: null }), ''), null);

  const appSource = await publicFile('app.js');
  const mainClickStart = appSource.indexOf("main.addEventListener('click'");
  const mainClickBlock = appSource.slice(mainClickStart, appSource.indexOf('const contextMenuEl', mainClickStart));
  assert.ok(mainClickBlock.includes('issueCardClickTarget(event.target, window.getSelection?.()?.toString())'));
  assert.ok(mainClickBlock.includes("selectDetail('issue', issueTarget.projectId, issueTarget.docPath)"));
  assert.ok(mainClickBlock.indexOf('issueCardClickTarget') < mainClickBlock.indexOf("event.target.closest('.graph .issue')"));

  const css = await publicFile('style.css');
  assert.match(css, /\.issue-grid \.issue\s*\{[^}]*cursor:\s*pointer/);
  assert.match(css, /\.issue-grid \.issue:hover\s*\{/);
  assert.match(css, /\.issue-grid \.issue\.is-selected/);
  assert.match(css, /\.issue-actions\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.issue-action\s*\{/);
});

test('projectPage always exposes the docs tab for accessible docs-only projects and renders the doc tree', async () => {
  const docsOnly = {
    id: 'docs-only',
    name: '纯文档项目',
    root: 'D:/Demo/docs-only',
    adrs: [],
    other: [{ name: '项目说明', path: 'README.md', mtime: 1000 }],
    inbox: [],
    bugs: [],
    features: [],
  };

  const cache = new Map([
    [
      'docs-only|0',
      {
        status: 'ready',
        truncated: false,
        files: [
          { path: '.agentic-dev/index.md', name: 'Wiki 索引', ext: '.md', mtime: 200, size: 120 },
          { path: 'README.md', name: '项目说明', ext: '.md', mtime: 100, size: 80 },
        ],
      },
    ],
  ]);

  const html = projectPage(docsOnly, undefined, {
    mode: 'docs',
    projectDocsCache: cache,
    docTreeQuery: '',
    docTreeIncludeText: false,
    docTreeExpanded: new Map([['docs-only', new Set(['.agentic-dev'])]]),
  });
  assert.ok(html.includes('data-mode="docs" aria-pressed="true"'), 'docs tab is visible and active on docs-only project');
  assert.ok(html.includes('项目文档'));
  assert.ok(html.includes('id="doc-tree-filter"'));
  assert.ok(html.includes('data-doc=".agentic-dev/index.md"'));
  assert.ok(html.includes('data-doc="README.md"'));
  assert.equal(/<[^>]*\s(?:style|on[a-z]+)\s*=/i.test(html.replace(/"[^"]*"/g, '""')), false, 'strict CSP holds');

  const brokenProject = { ...docsOnly, id: 'broken', error: '当前设备无法访问该项目目录' };
  const brokenHtml = projectPage(brokenProject, undefined, { mode: 'docs' });
  assert.ok(!brokenHtml.includes('data-mode="docs"'), 'error project does not expose docs tab');
  assert.ok(brokenHtml.includes('当前设备无法访问该项目目录'));

  const appSource = await publicFile('app.js');
  for (const marker of [
    "from './doc-tree.mjs'",
    'projectDocsCache',
    'ensureProjectDocs',
    '/api/project-docs?project=',
    'doc-tree-filter',
    'data-doc-include-text',
    'data-doc-tree-expand',
    'data-doc-tree-retry',
    '.doc-tree-file[data-doc]',
  ]) {
    assert.ok(appSource.includes(marker), 'missing doc-tree app wiring: ' + marker);
  }

  const css = await publicFile('style.css');
  for (const selector of ['.doc-tree', '.doc-tree-toolbar', '.doc-folder', '.doc-tree-file.is-selected', '.plain-text']) {
    assert.ok(css.includes(selector), 'missing doc-tree stylesheet rule: ' + selector);
  }
  assert.match(css, /\.card-meta i\s*\{[^}]*background:\s*var\(--accent-2\)/, 'overview card actionable dot uses cyan');

  const selectSearchIdx = appSource.indexOf('async function selectSearchResult');
  const selectSearchBlock = appSource.slice(selectSearchIdx, appSource.indexOf('if (hasDom)', selectSearchIdx));
  assert.ok(selectSearchBlock.includes('refreshDocTreeInPlace(item.projectId)'), 'search jump refreshes doc tree in place');
  const hashChangeIdx = appSource.indexOf("window.addEventListener('hashchange'");
  const hashChangeBlock = appSource.slice(hashChangeIdx, appSource.indexOf('let dockWasWide', hashChangeIdx));
  assert.ok(hashChangeBlock.includes('refreshDocTreeInPlace(projectId)'), 'same-view hashchange refreshes doc tree before reveal');
});

function makeFeature(overrides = {}) {
  return {
    id: 'feat-x',
    name: '示例规格',
    sourceRoot: '.scratch',
    spec: null,
    map: null,
    issues: [],
    current: null,
    mapSections: [],
    decisions: [],
    mtime: 1000,
    ...overrides,
  };
}

// Group titles of a rendered feature dropdown, in document order.
const groupTitles = html => [...html.matchAll(/<optgroup label="([^"]+)">/g)].map(match => match[1]);

// Title of the group that holds the option with the given id.
const optionGroup = (html, id) => {
  const at = html.indexOf('value="' + id + '"');
  return [...html.matchAll(/<optgroup label="([^"]+)">/g)].filter(match => match.index < at).at(-1)?.[1];
};

test('featureState picks one state per feature and featureOptionLabel starts with the name', () => {
  const bare = makeFeature({ name: '纯地图' });
  assert.equal(featureState(bare).id, 'empty', 'no tickets reads as empty');
  assert.equal(featureOptionLabel(bare), '纯地图（feat-x）', 'a feature without tickets keeps a plain name; its state is the group title');

  const idle = makeFeature({
    name: '待启动规格',
    issues: [
      makeIssue({ id: '1' }),
      makeIssue({ id: '2' }),
      makeIssue({ id: '3' }),
      makeIssue({ id: '4', waiting: ['9'] }),
    ],
  });
  assert.equal(featureState(idle).id, 'idle', 'nothing done and nothing claimed reads as not started');
  assert.equal(featureOptionLabel(idle), '待启动规格（feat-x） · 0/4，3 票可开工，1 阻塞', 'actionable and blocked tickets are counted behind the name');

  const inProgress = makeFeature({
    name: '推进中规格',
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2' }),
      makeIssue({ id: '3' }),
    ],
  });
  assert.equal(featureState(inProgress).id, 'active', 'partly complete without a claim still reads as in progress');
  assert.equal(featureOptionLabel(inProgress), '推进中规格（feat-x） · 1/3，2 票可开工');

  const stuck = makeFeature({
    name: '卡住规格',
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2', waiting: ['9'] }),
      makeIssue({ id: '3', unresolvedDependency: true }),
      makeIssue({ id: '4', unknown: ['8'] }),
      makeIssue({ id: '5', cancelled: true, ready: false }),
    ],
  });
  assert.equal(featureOptionLabel(stuck), '卡住规格（feat-x） · 1/4，3 阻塞，另 1 票不实施', 'waiting/unknown/unresolvedDependency count as blocked; cancelled tickets leave the count with a trailing note');

  const done = makeFeature({
    name: '完结规格',
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2', complete: true, ready: false }),
    ],
  });
  assert.equal(featureState(done).id, 'done', 'all-complete reads as done');
  assert.equal(featureOptionLabel(done), '完结规格（feat-x） · 2/2', 'all-complete carries no blocked note');
});

test('featureState ranks tickets waiting for a person above claimed work and counts both in the notes', () => {
  const claimed = makeIssue({ id: '2', status: 'claimed', active: true, ready: false, actionable: false });
  const working = makeFeature({
    name: '领取规格',
    issues: [claimed, makeIssue({ id: '3', waiting: ['2'] }), makeIssue({ id: '4', waiting: ['2'] })],
  });
  assert.equal(featureState(working).id, 'active', 'a claimed ticket shows the feature as in progress even when nothing is done yet');
  assert.equal(featureOptionLabel(working), '领取规格（feat-x） · 0/3，1 票在做，2 阻塞');

  const awaiting = makeFeature({
    name: '待人工规格',
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '5', status: 'awaiting-human-acceptance', ready: false, actionable: false, acceptance: true }),
      makeIssue({ id: '6', status: 'awaiting-human-decision', ready: false, actionable: false, decision: true }),
      makeIssue({ id: '7', status: 'ready-for-human', ready: true, actionable: false }),
      claimed,
    ],
  });
  assert.equal(featureState(awaiting).id, 'attention', 'acceptance, decision and ready-for-human tickets outrank in-progress work');
  assert.equal(
    featureOptionLabel(awaiting),
    '待人工规格（feat-x） · 1/5，1 票在做，1 票待验收，1 票待拍板，1 票待人工处理',
    'each kind of waiting is counted separately',
  );

  const dropped = makeFeature({
    name: '搁置规格',
    issues: [
      makeIssue({ id: '1', cancelled: true, ready: false, status: 'wontfix' }),
      makeIssue({ id: '2', cancelled: true, ready: false, status: 'wontfix' }),
    ],
  });
  assert.equal(featureState(dropped).id, 'cancelled', 'a feature whose tickets are all cancelled is settled as no work');
  assert.equal(featureOptionLabel(dropped), '搁置规格（feat-x） · 共 2 票不实施', 'it says so instead of showing 0/0');

  const recorded = makeIssue({ id: '8', name: '已实施待回写', status: 'open', actionable: false, hasImplementationRecord: true });
  const recordedFeature = makeFeature({ name: '已动过规格', issues: [recorded] });
  assert.equal(featureState(recordedFeature).id, 'attention', 'recorded open tickets count as needing attention');
  assert.equal(featureOptionLabel(recordedFeature), '已动过规格（feat-x） · 0/1，1 票待核对状态');
  const recordedCard = projectPage(makeProject([recorded]), 'feat-1', { mode: 'tickets' });
  const card = recordedCard.match(/<article class="panel issue[^"]*"[\s\S]*?<\/article>/)?.[0] ?? '';
  assert.ok(card.includes('状态待核对'), 'the ticket card says the status needs review');
  assert.ok(!card.includes('>可开工<'), 'the recorded ticket is no longer shown as actionable');
});

test('featureOptionLabel tags only unusual types at the end of the row', () => {
  assert.equal(featureOptionLabel(makeFeature({ name: '规格甲', kind: 'spec' })), '规格甲（feat-x）', 'a plain spec carries no tag');
  assert.equal(featureOptionLabel(makeFeature({ name: '探路地图', kind: 'map' })), '探路地图（feat-x） · 探索地图', 'a pure map is tagged at the end');
  assert.equal(featureOptionLabel(makeFeature({ name: '定稿推进', kind: 'both' })), '定稿推进（feat-x） · 规格＋地图', 'a spec with a map is tagged at the end');
  assert.equal(featureOptionLabel(makeFeature({ name: '轻量改动', kind: null })), '轻量改动（feat-x） · 仅票据', 'a ticket-only directory is tagged instead of passing for a spec');
  assert.equal(featureOptionLabel(makeFeature({ name: '旧数据规格' })), '旧数据规格（feat-x）', 'a missing kind field is not mistaken for a ticket-only directory');
  assert.equal(
    featureOptionLabel(makeFeature({ name: '含票地图', kind: 'map', issues: [makeIssue({ id: '1' })] })),
    '含票地图（feat-x） · 0/1，1 票可开工 · 探索地图',
    'the tag follows the ticket notes',
  );
});

test('featureOptionLabel appends the feature directory name after the title', () => {
  assert.equal(
    featureOptionLabel(makeFeature({ id: '.scratch/bitbox', name: '打节奏规格' })),
    '打节奏规格（bitbox）',
    'a path id keeps its leaf directory so disk folders can be matched in the list',
  );
  assert.equal(
    featureOptionLabel(makeFeature({ id: '.', name: '根目录规格' })),
    '根目录规格',
    'a project-root feature has no directory worth naming',
  );
  assert.equal(
    featureOptionLabel(makeFeature({ id: '同名目录', name: '同名目录' })),
    '同名目录',
    'a title already matching the directory is not annotated twice',
  );
  assert.equal(
    featureOptionLabel(makeFeature({ id: 'experiments/wuxing/.scratch', name: '五行硬件', sourceRoot: 'experiments/wuxing/.scratch' })),
    '五行硬件',
    'a feature directory that is itself the scan root is not annotated again; the source label already names it',
  );
  assert.equal(
    featureOptionLabel(makeFeature({ id: 'experiments/wuxing/.scratch/bitbox', name: '嵌套规格', sourceRoot: 'experiments/wuxing/.scratch' })),
    '嵌套规格（bitbox）',
    'a feature nested under a deep scan root still shows its own leaf directory',
  );
});

test('renderFeatureOptions sorts options by mtime descending without mutating input', () => {
  const features = [
    makeFeature({ id: 'a', name: '旧规格', mtime: 100 }),
    makeFeature({ id: 'b', name: '新规格', mtime: 300 }),
    makeFeature({ id: 'c', name: '中规格', mtime: 200 }),
  ];
  const html = renderFeatureOptions(features, 'b');
  const positions = ['b', 'c', 'a'].map(id => html.indexOf('value="' + id + '"'));
  assert.ok(positions.every(position => position !== -1), 'all options rendered');
  assert.ok(positions[0] < positions[1] && positions[1] < positions[2], 'options sorted by mtime descending');
  assert.deepEqual(groupTitles(html), ['暂无票据（3）'], 'every feature shares one state, so one titled group wraps the list; source roots no longer group');
  assert.match(html, /<option value="b" selected>/, 'selected option logic unchanged');
  assert.deepEqual(features.map(feature => feature.id), ['a', 'b', 'c'], 'caller array order untouched');
});

test('renderFeatureOptions breaks mtime ties by name', () => {
  const features = [
    makeFeature({ id: 'b', name: 'B 方案', mtime: 200 }),
    makeFeature({ id: 'a', name: 'A 方案', mtime: 200 }),
  ];
  const html = renderFeatureOptions(features, 'a');
  assert.ok(html.indexOf('value="a"') < html.indexOf('value="b"'), 'equal mtime falls back to name order');
});

test('renderFeatureOptions annotates source root inline when multiple sources coexist', () => {
  const features = [
    makeFeature({ id: 'g1-old', name: '旧规格', sourceRoot: '.scratch', mtime: 100 }),
    makeFeature({ id: 'g2-only', name: '另一来源规格', sourceRoot: 'docs/plan', mtime: 500 }),
    makeFeature({ id: 'g1-new', name: '新规格', sourceRoot: '.scratch', mtime: 300 }),
  ];
  const html = renderFeatureOptions(features, 'g1-new');
  assert.deepEqual(groupTitles(html), ['暂无票据（3）'], 'source roots no longer render as optgroups; only the state title does');
  assert.ok(html.includes('新规格（g1-new）（.scratch）'), 'option text annotates its directory after the name, then its source root');
  assert.ok(html.includes('另一来源规格（g2-only）（docs/plan）'), 'second source annotated the same way');
  const positions = ['g2-only', 'g1-new', 'g1-old'].map(id => html.indexOf('value="' + id + '"'));
  assert.ok(positions.every(position => position !== -1), 'all options rendered');
  assert.ok(positions[0] < positions[1] && positions[1] < positions[2], 'inside the group options keep the most recently updated first');
});

test('renderFeatureOptions labels the project root source as 项目根目录 and skips annotation for a single source', () => {
  const multiSource = renderFeatureOptions([
    makeFeature({ id: 'root-feat', name: '根目录功能', sourceRoot: '.', mtime: 100 }),
    makeFeature({ id: 'scratch-feat', name: '草稿功能', sourceRoot: '.scratch', mtime: 200 }),
  ], 'root-feat');
  assert.ok(multiSource.includes('根目录功能（root-feat）（项目根目录）'), 'dot source root labelled 项目根目录 behind the directory note');
  assert.ok(multiSource.includes('草稿功能（scratch-feat）（.scratch）'), 'other source root keeps its path behind the directory note');

  const singleSource = renderFeatureOptions([
    makeFeature({ id: 'a', name: '甲功能', sourceRoot: '.scratch', mtime: 200 }),
    makeFeature({ id: 'b', name: '乙功能', sourceRoot: '.scratch', mtime: 100 }),
  ], 'a');
  assert.ok(!singleSource.includes('（.scratch）'), 'single source stays unannotated');
});

test('renderFeatureOptions groups by state in urgency order with a count in each title', () => {
  const settled = () => [makeIssue({ id: '1', complete: true, ready: false })];
  const features = [
    makeFeature({ id: 'done-1', name: '完结甲', mtime: 900, issues: settled() }),
    makeFeature({ id: 'idle-1', name: '待启动', mtime: 800, issues: [makeIssue({ id: '1' })] }),
    makeFeature({ id: 'empty-1', name: '无票', mtime: 700 }),
    makeFeature({ id: 'done-2', name: '完结乙', mtime: 600, issues: settled() }),
    makeFeature({ id: 'attention-1', name: '待验收', mtime: 500, issues: [makeIssue({ id: '1', acceptance: true, ready: false, actionable: false })] }),
    makeFeature({
      id: 'active-1',
      name: '在做',
      mtime: 400,
      issues: [makeIssue({ id: '1', complete: true, ready: false }), makeIssue({ id: '2' })],
    }),
    makeFeature({ id: 'cancelled-1', name: '搁置', mtime: 300, issues: [makeIssue({ id: '1', cancelled: true, ready: false, status: 'wontfix' })] }),
  ];
  const html = renderFeatureOptions(features, 'done-2');
  assert.deepEqual(
    groupTitles(html),
    ['等人处理（1）', '开发中（1）', '未开工（1）', '已完成（2）', '无需实施（1）', '暂无票据（1）'],
    'groups follow urgency whatever the update order, and each title carries its count',
  );
  assert.deepEqual(
    Object.fromEntries(['attention-1', 'active-1', 'idle-1', 'done-2', 'done-1', 'cancelled-1', 'empty-1'].map(id => [id, optionGroup(html, id)])),
    {
      'attention-1': '等人处理（1）',
      'active-1': '开发中（1）',
      'idle-1': '未开工（1）',
      'done-2': '已完成（2）',
      'done-1': '已完成（2）',
      'cancelled-1': '无需实施（1）',
      'empty-1': '暂无票据（1）',
    },
    'each option lands in the group of its own state',
  );
  assert.ok(html.indexOf('value="done-1"') < html.indexOf('value="done-2"'), 'inside a group options keep the most recently updated first');
  assert.match(html, /<option value="done-2" selected>/, 'selected option logic unchanged');
});

test('renderFeatureOptions keeps one titled group when every feature shares a state', () => {
  const features = [
    makeFeature({ id: 'a', name: '规格甲', mtime: 200, issues: [makeIssue({ id: '1', complete: true, ready: false })] }),
    makeFeature({ id: 'b', name: '规格乙', mtime: 100, issues: [makeIssue({ id: '1', complete: true, ready: false })] }),
  ];
  const html = renderFeatureOptions(features, 'a');
  assert.deepEqual(groupTitles(html), ['已完成（2）'], 'a single-state project reads the same two-level way as a mixed one');
  assert.ok(html.indexOf('value="a"') < html.indexOf('value="b"'), 'sorted by mtime descending');
});

test('renderFeatureOptions keeps the type out of the grouping, tags it at the end of the row and uses no symbol glyphs', () => {
  const features = [
    makeFeature({ id: 'map-1', name: '探路地图', kind: 'map', mtime: 900 }),
    makeFeature({ id: 'spec-1', name: '规格甲', kind: 'spec', mtime: 300 }),
    makeFeature({ id: 'both-1', name: '定稿推进', kind: 'both', mtime: 100 }),
    makeFeature({ id: 'tickets-1', name: '轻量改动', kind: null, mtime: 50 }),
    makeFeature({ id: 'legacy', name: '旧数据规格', mtime: 20 }),
  ];
  const html = renderFeatureOptions(features, 'spec-1');
  assert.deepEqual(groupTitles(html), ['暂无票据（5）'], 'type is no longer a level: one state group holds every type');
  assert.ok(html.includes('>探路地图（map-1） · 探索地图</option>'), 'a pure map is tagged at the end of its row');
  assert.ok(html.includes('>定稿推进（both-1） · 规格＋地图</option>'), 'a spec with a map is tagged at the end of its row');
  assert.ok(html.includes('>规格甲（spec-1）</option>'), 'a plain spec carries no tag');
  assert.ok(html.includes('>轻量改动（tickets-1） · 仅票据</option>'), 'a ticket-only directory is tagged instead of grouped with specs');
  assert.ok(html.includes('>旧数据规格（legacy）</option>'), 'a missing kind field is treated as a plain spec');
  assert.ok(!/[✋◐○✔⊘◌]/u.test(html), 'no symbol glyphs: they come from different fonts and cannot be made to line up');
});

test('renderFeatureOptions keeps source annotation, ticket notes and type tag in one option text', () => {
  const features = [
    makeFeature({
      id: 'feat-1',
      name: '推进中规格',
      kind: 'spec',
      sourceRoot: '.scratch',
      mtime: 100,
      issues: [makeIssue({ id: '1', complete: true, ready: false }), makeIssue({ id: '2', waiting: ['9'] })],
    }),
    makeFeature({ id: 'map-1', name: '探路地图', kind: 'map', sourceRoot: 'docs/plan', mtime: 200 }),
  ];
  const html = renderFeatureOptions(features, 'feat-1');
  assert.deepEqual(groupTitles(html), ['开发中（1）', '暂无票据（1）'], 'the state of each feature names its group');
  assert.ok(html.includes('推进中规格（feat-1）（.scratch） · 1/2，1 阻塞'), 'directory note follows the name, source annotation follows that and the ticket notes come last');
  assert.ok(html.includes('探路地图（map-1）（docs/plan） · 探索地图'), 'the annotated source precedes the type tag');

  const withCancelled = renderFeatureOptions([makeFeature({
    id: 'feat-3',
    name: '含不实施规格',
    kind: 'spec',
    mtime: 300,
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2', cancelled: true, ready: false, status: 'wontfix' }),
      makeIssue({ id: '3', waiting: ['9'] }),
    ],
  })], 'feat-3');
  assert.ok(withCancelled.includes('含不实施规格（feat-3） · 1/2，1 阻塞，另 1 票不实施'), 'cancelled tickets leave the count with a trailing note');

  const settled = renderFeatureOptions([makeFeature({
    id: 'feat-4',
    name: '全部结算规格',
    kind: 'spec',
    mtime: 400,
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2', cancelled: true, ready: false, status: 'wontfix' }),
    ],
  })], 'feat-4');
  assert.deepEqual(groupTitles(settled), ['已完成（1）'], 'a settled feature sits under the done title');
  assert.ok(settled.includes('全部结算规格（feat-4） · 1/1，另 1 票不实施'), 'the cancelled ticket stays visible behind the count');
});

test('renderFeatureOptions renders labels as plain escaped text', () => {
  const features = [
    makeFeature({
      id: 'feat-1',
      name: '含<标记>规格',
      mtime: 100,
      issues: [makeIssue({ id: '1', complete: true, ready: false }), makeIssue({ id: '2', waiting: ['9'] })],
    }),
  ];
  const html = renderFeatureOptions(features, 'feat-1');
  assert.ok(html.includes('含&lt;标记&gt;规格（feat-1） · 1/2，1 阻塞'), 'label escaped inside option text');
  assert.ok(html.includes('value="feat-1"'), 'option value stays the bare feature id');
});

test('specSummaryMarkup renders description, dates and progress for a spec with issues', () => {
  const updated = new Date(2026, 11, 3, 12, 0, 0).getTime();
  const feature = makeFeature({
    id: 'feat-1',
    spec: { path: '.scratch/feat-1/spec.md', name: '示例规格', mtime: 1000, summary: '这是规格描述。', created: '2026-12-03' },
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2' }),
      makeIssue({ id: '3' }),
    ],
    mtime: updated,
  });
  const html = specSummaryMarkup(feature, 'proj-1', { project: { id: 'proj-1', root: 'D:/Demo/proj-1' } });
  assert.ok(html.includes('<section class="spec-summary'), 'renders the summary section');
  assert.ok(html.includes('这是规格描述。'), 'shows spec summary');
  assert.ok(html.includes('创建日期 2026-12-03'), 'shows created date');
  assert.ok(html.includes('最近更新 ' + formatDate(updated)), 'shows mtime with the shared date format');
  assert.ok(html.includes('<progress aria-label="已完成或解决 1 / 3" value="1" max="3">'), 'progress matches overview semantics');
  assert.ok(html.includes('<strong>1 / 3</strong>'), 'progress label shows the same counts');
  assert.ok(html.includes('<span>.scratch/feat-1/spec.md</span>'), 'shows the spec relative path');
  assert.ok(html.includes('class="spec-summary-path spec-doc-copy" data-copy=".scratch/feat-1/spec.md"'), 'relative path is click-to-copy');
  assert.ok(html.includes(docQuickActionsMarkup({ file: 'D:/Demo/proj-1/.scratch/feat-1/spec.md', relFile: '.scratch/feat-1/spec.md' })), 'exposes the exact dock general document buttons');
  assert.ok(!html.includes('style='), 'no inline styles inside the summary');
});

test('progress counts exclude cancelled tickets so a fully settled spec shows no pending work', () => {
  const mixed = specSummaryMarkup(makeFeature({
    id: 'feat-1',
    spec: { path: '.scratch/feat-1/spec.md', name: '示例规格', mtime: 1000, summary: '规格描述。', created: '2026-12-03' },
    issues: [
      makeIssue({ id: '1', complete: true, ready: false }),
      makeIssue({ id: '2', complete: true, ready: false }),
      makeIssue({ id: '3', cancelled: true, ready: false, status: 'wontfix' }),
    ],
  }));
  assert.ok(mixed.includes('<strong>2 / 2</strong>'), 'cancelled tickets leave the denominator');
  assert.ok(mixed.includes('<span>已完成或解决（1 票不实施）</span>'), 'the cancelled note merges into the label');
  assert.ok(mixed.includes('aria-label="已完成或解决（1 票不实施） 2 / 2"'), 'progress matches overview semantics');
  assert.ok(!mixed.includes('/ 3'), 'no stale total remains');
  assert.ok(!mixed.includes('style='), 'no inline styles in summary');

  const settled = specSummaryMarkup(makeFeature({
    id: 'feat-2',
    issues: [makeIssue({ id: '1', cancelled: true, ready: false, status: 'wontfix' })],
  }));
  assert.ok(settled.includes('无需实施的票'), 'a spec with only cancelled tickets says so');
  assert.ok(!settled.includes('<progress'), 'no fake progress bar without pending work');
});

test('project card progress excludes cancelled tickets with the same counts as the spec summary', () => {
  const project = makeProject([
    makeIssue({ id: '1', complete: true, ready: false }),
    makeIssue({ id: '2', cancelled: true, ready: false, status: 'wontfix' }),
  ]);
  const overviewHtml = renderOverview({ projects: [project], attentionExpanded: false });
  assert.ok(overviewHtml.includes('<strong>1 / 1</strong>'), 'cancelled tickets leave the denominator');
  assert.ok(overviewHtml.includes('<span>已完成或解决（1 票不实施）</span>'), 'the cancelled note merges into the label');
  assert.ok(overviewHtml.includes('aria-label="已完成或解决的票据（1 票不实施） 1 / 1"'), 'progress matches overview semantics');
});

test('specSummaryMarkup falls back to placeholder copy and escapes dynamic text', () => {
  const noSpec = specSummaryMarkup(makeFeature({ issues: [makeIssue({ id: '1' })] }));
  assert.ok(noSpec.includes('暂无描述'), 'missing spec falls back to 暂无描述');
  assert.ok(noSpec.includes('创建日期未知'), 'missing spec falls back to 创建日期未知');
  assert.ok(noSpec.includes('<progress'), 'progress kept without a spec file');

  const noFields = specSummaryMarkup(makeFeature({
    spec: { path: 'spec.md', name: 'x', mtime: 1 },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.ok(noFields.includes('暂无描述') && noFields.includes('创建日期未知'), 'missing fields fall back independently');

  const hostile = specSummaryMarkup(makeFeature({
    spec: { path: 'spec.md', name: 'x', mtime: 1, summary: '<img src=x onerror=alert(1)>', created: '2026-12-03' },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.ok(!hostile.includes('<img'), 'summary text is escaped');
  assert.ok(hostile.includes('&lt;img'), 'escaped summary still visible');
});

test('specSummaryMarkup handles pure map and empty feature cases with exposed doc buttons', () => {
  assert.equal(specSummaryMarkup(null), '', 'no feature renders nothing');

  const pureMap = specSummaryMarkup(
    makeFeature({ map: { path: '.scratch/m/map.md', name: '地图', mtime: 1 }, mapSections: [{ title: '目标', body: '摸清触发时机' }] }),
    'proj-1',
    { project: { id: 'proj-1', root: 'D:/Demo/proj-1' } },
  );
  assert.ok(pureMap.includes('map-summary'), 'pure map renders a summary card');
  assert.ok(pureMap.includes('摸清触发时机'), 'map goal summary is shown');
  assert.ok(pureMap.includes(docQuickActionsMarkup({ file: 'D:/Demo/proj-1/.scratch/m/map.md', relFile: '.scratch/m/map.md' })), 'pure map exposes dock general doc buttons');
  assert.ok(!pureMap.includes('<progress'), 'map with no tickets renders no progress bar');

  const pureMapWithSpec = specSummaryMarkup(makeFeature({
    map: { path: 'map.md', name: '地图', mtime: 1 },
    spec: { path: 'spec.md', name: '规格', mtime: 1, summary: '地图配套规格。', created: '2026-12-01' },
  }), 'proj-1', { project: { id: 'proj-1', root: 'D:/Demo/proj-1' } });
  assert.ok(pureMapWithSpec.includes('地图配套规格。'), 'map with spec still shows description');
  assert.ok(pureMapWithSpec.includes('创建日期 2026-12-01'), 'map with spec shows dates');
  assert.ok(pureMapWithSpec.includes('data-copy="D:/Demo/proj-1/spec.md"') && pureMapWithSpec.includes('data-copy="D:/Demo/proj-1/map.md"'), 'both spec and map absolute copy buttons render');
  assert.ok(!pureMapWithSpec.includes('<progress'), 'zero tickets never render progress');
});

test('spec summary path line escapes markup and stays absent without a spec path', () => {
  const hostile = specSummaryMarkup(makeFeature({
    spec: { path: '.scratch/a"b/<x>/spec.md', name: '规格', mtime: 1, summary: '描述。' },
    issues: [makeIssue({ id: '1' })],
  }), 'proj-1', { project: { id: 'proj-1', root: 'D:/Demo/proj-1' } });
  assert.ok(hostile.includes('<span>.scratch/a&quot;b/&lt;x&gt;/spec.md</span>'), 'path text is escaped in the summary');
  assert.ok(hostile.includes('data-copy=".scratch/a&quot;b/&lt;x&gt;/spec.md"'), 'data-copy attribute escapes markup characters');
  assert.ok(!hostile.includes('<x>'), 'markup in paths never becomes elements');

  const noPath = specSummaryMarkup(makeFeature({ spec: { name: '规格', mtime: 1 }, issues: [makeIssue({ id: '1' })] }));
  assert.ok(!noPath.includes('spec-summary-path'), 'no path line when the spec record carries no path');
});

test('projectPage exposes doc quick actions on spec and map cards and separates project settings from registration', () => {
  const specProject = makeProject([makeIssue({ id: '1' })]);
  specProject.features[0].spec = { path: '.scratch/feat-1/spec.md', name: '规格', mtime: 1, summary: '摘要' };
  const specHtml = projectPage(specProject, 'feat-1', { mode: 'tickets' });
  assert.ok(specHtml.includes('data-project-settings="proj-1"'), 'header offers direct 项目设置 entry');
  assert.ok(specHtml.includes('>项目设置</button>'), '项目设置 button label rendered');
  assert.ok(specHtml.includes('data-manage="proj-1"'), '管理登记 entry kept for binding fields');
  assert.ok(specHtml.includes(docQuickActionsMarkup({ file: 'D:/Demo/proj-1/.scratch/feat-1/spec.md', relFile: '.scratch/feat-1/spec.md' })), 'spec card has all four dock doc actions');

  const mapProject = makeProject([makeIssue({ id: '2', kind: 'exploration' })]);
  mapProject.features[0].map = { path: '.scratch/feat-1/map.md', name: '地图', mtime: 1 };
  mapProject.features[0].mapSections = [{ title: '目标', body: '地图目标摘要' }];
  const mapHtml = projectPage(mapProject, 'feat-1', { mode: 'map' });
  assert.ok(mapHtml.includes(docQuickActionsMarkup({ file: 'D:/Demo/proj-1/.scratch/feat-1/map.md', relFile: '.scratch/feat-1/map.md' })), 'map card has all four dock doc actions');
  assert.ok(mapHtml.includes('data-copy=".scratch/feat-1/map.md"'), 'map relative path copy is exposed');
  assert.ok(!mapHtml.includes('style='), 'no inline styles in project page');
});

test('projectPage inserts the spec summary between controls and tab content', () => {
  const project = makeProject([makeIssue({ id: '1' })]);
  project.features[0].spec = { path: '.scratch/feat-1/spec.md', name: '示例特性', mtime: 1000, summary: '集成断言描述。', created: '2026-12-03' };
  const html = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  const controlsIdx = html.indexOf('class="controls"');
  const summaryIdx = html.indexOf('<section class="spec-summary');
  const contentIdx = html.indexOf('ticket-toolbar');
  assert.ok(controlsIdx !== -1 && summaryIdx !== -1 && contentIdx !== -1, 'controls, summary and tab content all present');
  assert.ok(controlsIdx < summaryIdx && summaryIdx < contentIdx, 'summary sits between controls and tab content');
  assert.ok(html.includes('集成断言描述。'), 'summary content rendered from spec fields');
});

test('projectPage feature selector tooltips the selected spec or map path', () => {
  const project = makeProject([makeIssue({ id: '1' })]);
  project.features[0].spec = { path: '.scratch/feat-1/spec.md', name: '示例特性', mtime: 1 };
  const specHtml = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(specHtml.includes('<select id="feature" data-project="proj-1" title=".scratch/feat-1/spec.md">'), 'selector hover names the selected spec path');

  project.features[0].spec = null;
  project.features[0].map = { path: '.scratch/feat-1/map.md', name: '示例地图' };
  const mapHtml = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(mapHtml.includes('<select id="feature" data-project="proj-1" title=".scratch/feat-1/map.md">'), 'selector hover falls back to the map path');
});

test('projectPage omits the spec summary when no feature is selected', () => {
  const project = makeProject([], { inbox: [{ title: '需求', path: '.agentic-dev/inbox/a.md', mtime: 1 }] });
  project.features = [];
  const html = projectPage(project, '', { mode: 'triage' });
  assert.ok(!html.includes('spec-summary'), 'no summary section without a selected feature');
});

test('spec summary styles live in the stylesheet with the panel language', async () => {
  const css = await publicFile('style.css');
  for (const selector of ['.spec-summary', '.spec-summary-desc', '.spec-summary-dates', '.spec-summary-path', '.spec-summary-progress', '.spec-doc-list', '.spec-doc-item', '.spec-doc-actions', '.spec-doc-copy']) {
    assert.ok(css.includes(selector), 'missing stylesheet rule: ' + selector);
  }
});

const SECTION_STORIES = { id: 'stories', label: '用户故事', count: 3, body: '1. 故事一。', html: '<ol>\n<li>作为读者，需要发起预约。</li>\n</ol>\n' };
const SECTION_TESTING = { id: 'testing', label: '测试决策', count: 2, body: '- 决策一。', html: '<ul>\n<li>单元测试覆盖排队。</li>\n</ul>\n' };
const SECTION_SCOPE = { id: 'scope', label: '范围之外', count: 2, body: '- 范围外一。', html: '<ul>\n<li>预约费用与违约金。</li>\n</ul>\n' };

test('specSummaryMarkup renders one disclosure chip per recognised section and groups them so one stays open', () => {
  const feature = makeFeature({
    spec: { path: '.scratch/feat-x/spec.md', name: '示例规格', mtime: 1000, summary: '规格描述。', sections: [SECTION_SCOPE, SECTION_STORIES, SECTION_TESTING] },
    issues: [makeIssue({ id: '1' }), makeIssue({ id: '2' })],
  });
  const html = specSummaryMarkup(feature);
  const names = [...html.matchAll(/<details class="spec-section" name="([^"]+)"/g)].map(match => match[1]);
  assert.equal(names.length, 3, 'three recognised sections render three disclosure chips');
  assert.ok(names[0] && names.every(name => name === names[0]), 'all chips share one group name, so only one stays open');
  assert.ok(html.includes('<summary class="chip spec-section-chip"><span class="spec-section-name">用户故事</span><span class="chip-count">3 条</span></summary>'));
  assert.ok(html.includes('<span class="spec-section-name">测试决策</span><span class="chip-count">2 条</span>'));
  assert.ok(html.includes('<span class="spec-section-name">范围之外</span><span class="chip-count">2 条</span>'));
  // Display order follows the fixed stories, testing, scope order, not the record order.
  assert.ok(html.indexOf('用户故事</span>') < html.indexOf('测试决策</span>'), 'stories before testing');
  assert.ok(html.indexOf('测试决策</span>') < html.indexOf('范围之外</span>'), 'testing before scope');
  for (const section of [SECTION_STORIES, SECTION_TESTING, SECTION_SCOPE]) {
    assert.ok(html.includes('<div class="spec-section-body markdown">' + section.html + '</div>'), 'body shows the HTML rendered by the route core');
    assert.ok(!html.includes(section.body), 'raw markdown body is not shown');
  }
  const progressIdx = html.indexOf('spec-summary-progress');
  const chipsIdx = html.indexOf('class="spec-sections"');
  assert.ok(progressIdx !== -1 && chipsIdx > progressIdx && chipsIdx < html.indexOf('</section>'), 'chip row sits under the progress inside the detail section');
  assert.ok(html.includes('规格描述。') && html.includes('<progress'), 'description and progress are kept');
});

test('specSummaryMarkup shows missing sections as inert hints and keeps zero-count sections expandable', () => {
  const html = specSummaryMarkup(makeFeature({
    spec: {
      path: 'spec.md', name: 'x', mtime: 1,
      sections: [{ id: 'stories', label: '用户故事', count: 0, body: '用户故事以散文写成。', html: '<p>用户故事以散文写成。</p>\n' }],
    },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.equal((html.match(/<details /g) ?? []).length, 1, 'only the recognised section is expandable');
  assert.ok(html.includes('<span class="spec-section-name">用户故事</span><span class="chip-count">0 条</span>'), 'zero-count section still shows its count');
  assert.ok(html.includes('<div class="spec-section-body markdown"><p>用户故事以散文写成。</p>\n</div>'), 'zero-count section still expands to its text');
  assert.ok(html.includes('<span class="chip spec-section-chip is-missing">未写测试决策</span>'), 'missing testing decisions become a hint');
  assert.ok(html.includes('<span class="chip spec-section-chip is-missing">未写范围之外</span>'), 'missing out of scope becomes a hint');
  assert.equal((html.match(/<span class="chip spec-section-chip is-missing">/g) ?? []).length, 2, 'hints are plain spans, not summaries or buttons');
  assert.ok(!html.includes('未写用户故事'), 'a recognised section is never reported as missing');
});

test('specSummaryMarkup omits the chip row without recognised sections and escapes dynamic text', () => {
  const plain = specSummaryMarkup(makeFeature({
    spec: { path: 'spec.md', name: 'x', mtime: 1, summary: '自由结构的规格。', created: '2026-12-03' },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.ok(!plain.includes('spec-section'), 'no sections field renders no chip row');
  assert.ok(plain.includes('自由结构的规格。') && plain.includes('创建日期 2026-12-03') && plain.includes('<progress'), 'summary, dates and progress are kept');

  const empty = specSummaryMarkup(makeFeature({
    spec: { path: 'spec.md', name: 'x', mtime: 1, sections: [] },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.ok(!empty.includes('spec-section'), 'empty sections render no chip row');

  const hostile = specSummaryMarkup(makeFeature({
    spec: {
      path: 'spec.md', name: 'x', mtime: 1,
      sections: [{ id: 'stories', label: '<img src=x onerror=alert(1)>', count: '<script>', body: '正文', html: '<p>正文</p>\n' }],
    },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.ok(!hostile.includes('<img') && !hostile.includes('&lt;img'), 'catalog-provided section.label is never rendered');
  assert.ok(hostile.includes('用户故事'), 'localized dictionary label is rendered instead of raw catalog label');
  assert.ok(hostile.includes('<span class="chip-count">0 条</span>'), 'a non-numeric count falls back to zero');
  assert.ok(!hostile.includes('<script'), 'a non-numeric count is not rendered as text');
  for (const markup of [plain, empty, hostile]) {
    assert.doesNotMatch(markup, /\sstyle="/, 'no inline style attributes');
    assert.doesNotMatch(markup, /\son[a-z]+="/, 'no inline event handlers');
  }
});

test('specSummaryMarkup renders English section chips and missing-section hints in en locale', () => {
  setLocale('en');
  const html = specSummaryMarkup(makeFeature({
    spec: {
      path: 'spec.md',
      name: 'x',
      mtime: 1,
      sections: [{ id: 'stories', label: '用户故事', count: 3, body: 'As a reader…', html: '<p>As a reader…</p>\n' }],
    },
    issues: [makeIssue({ id: '1' })],
  }));
  assert.ok(html.includes('<span class="spec-section-name">User stories</span>'));
  assert.ok(!html.includes('用户故事'), 'English chips never fall back to catalog Chinese labels');
  assert.ok(html.includes('<span class="chip-count">3</span>'));
  assert.ok(html.includes('No Testing decisions'));
  assert.ok(html.includes('No Out of scope'));
  assert.equal(/[\u4e00-\u9fff]/.test(html), false, 'English spec summary has no Chinese residue');
  assert.doesNotMatch(html, /\sstyle="/);
  assert.doesNotMatch(html, /\son[a-z]+="/);
});

test('frontend API layer sends Accept-Language and passes current locale when loading the demo project', async () => {
  const appSource = await publicFile('app.js');
  assert.match(appSource, /'Accept-Language': state\.locale/, 'every API request carries the active UI locale');
  assert.match(appSource, /mutate\('projects\/demo', \{ locale: state\.locale \}\)/, 'demo loading posts the active UI locale');
  assert.match(appSource, /if \(state\.skills\) ensureSkills\(\{ force: true \}\)/, 'switching language refreshes the skills catalog');
});

test('specSummaryMarkup scopes document links in section bodies to the owning project', () => {
  const feature = makeFeature({
    spec: { path: 'spec.md', name: 'x', mtime: 1, sections: [SECTION_STORIES] },
    issues: [makeIssue({ id: '1' })],
  });
  assert.ok(specSummaryMarkup(feature).includes('<div class="spec-sections">'), 'no project scope without a project id');
  assert.ok(specSummaryMarkup(feature, 'proj-1').includes('<div class="spec-sections" data-preview-project="proj-1">'), 'project id scopes relative document links');

  const project = makeProject([makeIssue({ id: '1' })]);
  project.features[0].spec = { path: '.scratch/feat-1/spec.md', name: '示例特性', mtime: 1000, summary: '集成断言描述。', sections: [SECTION_STORIES] };
  const html = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
  assert.ok(html.includes('<div class="spec-sections" data-preview-project="proj-1">'), 'project page passes its id to the chip row');
  const chipsIdx = html.indexOf('class="spec-sections"');
  assert.ok(html.indexOf('<section class="spec-summary') < chipsIdx && chipsIdx < html.indexOf('ticket-toolbar'), 'chips sit between the spec summary and the tab content');
});

test('spec section chip styles live in the stylesheet with the chip language', async () => {
  const css = await publicFile('style.css');
  for (const selector of ['.spec-sections', '.spec-section-chip', '.chip-count', '.spec-section-body', '.spec-section-chip.is-missing']) {
    assert.ok(css.includes(selector), 'missing stylesheet rule: ' + selector);
  }
});

// ── 自定义任务面板与进度文件解析退役回归 ─────────────────────────────

const INBOX_ITEM = { title: '待定想法', path: '.agentic-dev/inbox/idea.md', mtime: 1000 };
const cell = (row, pattern) => row.match(pattern)?.[1] ?? '';
const tabsOf = html => [...html.matchAll(/data-mode="([^"]+)"[^>]*aria-pressed="([^"]+)"/g)].map(match => [match[1], match[2]]);
const defaultTab = html => tabsOf(html).find(([, pressed]) => pressed === 'true')[0];

test('projectPage never renders a task progress tab or task rows, even with legacy fields on the record', () => {
  const legacy = makeProject([], {
    inbox: [INBOX_ITEM],
    taskBoard: { path: '.agentic-dev/tasks/_taskboard.md', recognized: true, rows: [{ title: '旧任务' }] },
    progressFiles: [{ path: '.agentic-dev/tasks/feat/progress.md', title: '旧进度' }],
  });
  const page = projectPage(legacy, 'feat-1', { mode: 'progress' });
  assert.deepEqual(tabsOf(page), [
    ['tickets', 'true'], ['graph', 'false'], ['triage', 'false'], ['docs', 'false'],
  ], 'progress tab is gone and requesting mode=progress falls back to tickets');
  assert.ok(!page.includes('data-task-filter') && !page.includes('task-row') && !page.includes('_taskboard.md'));

  const boardOnly = { id: 'board-only', name: '仅任务面板', root: 'D:/Demo/board-only', adrs: [], other: [], inbox: [], bugs: [], features: [], taskBoard: { path: '.agentic-dev/tasks/_taskboard.md' } };
  assert.equal(defaultTab(projectPage(boardOnly, undefined, {})), 'docs');
  assert.equal(defaultTab(projectPage({ ...boardOnly, inbox: [INBOX_ITEM] }, undefined, {})), 'triage');
});

const GLOSSARY_FILES = [
  {
    path: 'CONTEXT.md', name: '领域上下文', recognized: true, categories: ['流通', '逾期'],
    terms: [
      { term: '馆藏', definition: '可供借阅或预约的实体或数字资源。', aliases: ['藏书', '书目'], category: '流通' },
      { term: '借阅', definition: '读者把馆藏带离馆并在到期前归还的行为。', aliases: [], category: '流通' },
      { term: '逾期', definition: '超过应还日期仍未归还的状态。', aliases: ['超期', '过期'], category: '逾期' },
    ],
  },
  {
    path: 'GLOSSARY.md', name: '通用语言表', recognized: true, categories: [],
    terms: [
      { term: '预约', definition: '馆藏暂不可借时，读者排队等位的行为。', aliases: [], category: '' },
      { term: 'Hold', definition: 'A copy kept aside for one reader.', aliases: ['Freeze'], category: '' },
    ],
  },
];
const makeGlossaryProject = (glossaryFiles = GLOSSARY_FILES) =>
  makeProject([], { glossaryFiles, inbox: [INBOX_ITEM] });
const glossaryCards = html => html.split('<article class="panel glossary-card"').slice(1);
const cardTerm = card => cell(card, /<h3><button class="link"[^>]*>([^<]*)<\/button><\/h3>/);

test('projectPage places the 通用语言表 tab after 收件箱与缺陷 and before 项目文档, only when language files are on record', () => {
  const both = makeProject([], {
    glossaryFiles: GLOSSARY_FILES,
    inbox: [INBOX_ITEM],
  });
  const page = projectPage(both, 'feat-1', { mode: 'glossary' });
  assert.deepEqual(tabsOf(page), [
    ['tickets', 'false'], ['graph', 'false'], ['triage', 'false'], ['glossary', 'true'], ['docs', 'false'],
  ]);
  assert.ok(page.includes('data-mode="glossary" aria-pressed="true">通用语言表</button>'));

  // Without language files there is no tab; asking for it lands on the default tab.
  assert.deepEqual(tabsOf(projectPage(makeProject([], { inbox: [INBOX_ITEM] }), 'feat-1', { mode: 'glossary' })), [
    ['tickets', 'true'], ['graph', 'false'], ['triage', 'false'], ['docs', 'false'],
  ]);
  // The tab never changes which tab opens first.
  assert.equal(defaultTab(projectPage(makeGlossaryProject(), 'feat-1', {})), 'tickets');
});

test('glossaryView renders the search box, counted category chips, the file switch and one card per term', () => {
  const html = glossaryView(makeGlossaryProject(), {});
  assert.ok(html.includes('<h2>通用语言表</h2>'), 'the view is titled');
  assert.ok(
    html.includes('<input id="glossary-filter" placeholder="按术语、定义或别名搜索" value="">'),
    'the search box offers its placeholder',
  );

  // 全部 plus one chip per category with its count, in first-appearance order.
  for (const [id, label, count] of [['all', '全部', 5], ['流通', '流通', 2], ['逾期', '逾期', 1]]) {
    assert.ok(
      html.includes('<button type="button" class="chip" data-glossary-category="' + id + '" aria-pressed="' + (id === 'all') + '">' + label + ' <span class="chip-count">' + count + '</span></button>'),
      'missing counted category chip: ' + id,
    );
  }
  // The file switch counts the terms of each file.
  for (const [id, label, count] of [['all', '全部文件', 5], ['CONTEXT.md', '领域上下文', 3], ['GLOSSARY.md', '通用语言表', 2]]) {
    assert.ok(
      html.includes('<button type="button" class="chip" data-glossary-file="' + id + '" aria-pressed="' + (id === 'all') + '">' + label + ' <span class="chip-count">' + count + '</span></button>'),
      'missing counted file chip: ' + id,
    );
  }
  assert.ok(html.includes('显示 5 / 5 个词条'), 'the count line tallies the shown terms');

  // One card per term, in file order then term order, each opening its source file in the dock.
  const cards = glossaryCards(html);
  assert.deepEqual(cards.map(cardTerm), ['馆藏', '借阅', '逾期', '预约', 'Hold']);
  assert.equal(
    cards[0].slice(0, cards[0].indexOf('>')),
    ' data-glossary-open data-ctx-doc="CONTEXT.md" data-ctx-project="proj-1" role="button" tabindex="0"',
    'the card is a focusable button carrying the dock selection identity of its source file',
  );
  assert.ok(cards[0].includes('<h3><button class="link" data-doc="CONTEXT.md" data-project="proj-1" title="CONTEXT.md">馆藏</button></h3>'));
  assert.ok(cards[0].includes('<p class="glossary-definition">可供借阅或预约的实体或数字资源。</p>'));
  assert.ok(cards[0].includes('<small class="glossary-aliases">避免：藏书、书目</small>'));
  assert.ok(cards[0].includes('<small class="glossary-source">领域上下文</small>'));
  assert.ok(!cards[1].includes('glossary-aliases'), 'a term without aliases shows no avoid line');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('glossaryView searches terms, definitions and aliases without case and combines with category and file', () => {
  const project = makeGlossaryProject();
  // The query hits a term, a definition and an alias alike.
  assert.deepEqual(glossaryCards(glossaryView(project, { glossaryQuery: '预约' })).map(cardTerm), ['馆藏', '预约']);
  assert.deepEqual(glossaryCards(glossaryView(project, { glossaryQuery: '藏书' })).map(cardTerm), ['馆藏']);
  assert.deepEqual(glossaryCards(glossaryView(project, { glossaryQuery: 'hold' })).map(cardTerm), ['Hold']);
  assert.deepEqual(glossaryCards(glossaryView(project, { glossaryQuery: 'FREEZE' })).map(cardTerm), ['Hold']);

  // Category and file narrow the list; all three conditions stack.
  assert.deepEqual(glossaryCards(glossaryView(project, { glossaryCategory: '逾期' })).map(cardTerm), ['逾期']);
  assert.deepEqual(glossaryCards(glossaryView(project, { glossaryFile: 'GLOSSARY.md' })).map(cardTerm), ['预约', 'Hold']);
  assert.deepEqual(
    glossaryCards(glossaryView(project, { glossaryFile: 'CONTEXT.md', glossaryCategory: '逾期', glossaryQuery: '超期' })).map(cardTerm),
    ['逾期'],
  );
  const narrowed = glossaryView(project, { glossaryFile: 'CONTEXT.md' });
  assert.ok(narrowed.includes('显示 3 / 3 个词条'), 'the count follows the file scope');
  assert.ok(!narrowed.includes('data-glossary-category="全部"'), 'categories of the hidden file stay out');

  // A category or file that no longer exists falls back to everything instead of an empty list.
  for (const viewState of [{ glossaryCategory: '不存在的类别' }, { glossaryFile: 'missing.md' }]) {
    assert.equal(glossaryCards(glossaryView(project, viewState)).length, 5, 'fallback for ' + JSON.stringify(viewState));
  }
  // A category the scoped file does not have falls back to the whole file.
  assert.equal(glossaryCards(glossaryView(project, { glossaryFile: 'GLOSSARY.md', glossaryCategory: '流通' })).length, 2);
});

test('glossaryView shows the empty state when nothing matches', () => {
  const html = glossaryView(makeGlossaryProject(), { glossaryQuery: '不存在的词条' });
  assert.ok(html.includes('没有匹配的词条'));
  assert.equal(glossaryCards(html).length, 0);
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('glossaryView marks an unrecognised file with a hint and the original entry instead of terms', () => {
  const files = [
    GLOSSARY_FILES[0],
    { path: 'GLOSSARY.md', name: '通用语言表', recognized: false, categories: [], terms: [] },
  ];
  const project = makeGlossaryProject(files);
  // The unrecognised file stays switchable but contributes no term to the all-files view.
  const all = glossaryView(project, {});
  assert.equal(glossaryCards(all).length, 3);
  assert.ok(all.includes('data-glossary-file="GLOSSARY.md" aria-pressed="false">通用语言表 <span class="chip-count">0</span>'));

  // Selecting it shows the hint and the original entry, no search box and no terms.
  const singled = glossaryView(project, { glossaryFile: 'GLOSSARY.md' });
  assert.ok(singled.includes('未识别版式'), 'the hint names the unrecognised layout');
  assert.ok(singled.includes('data-doc="GLOSSARY.md" data-project="proj-1" title="GLOSSARY.md">打开原文 ↗</button>'), 'the original opens in the dock');
  assert.ok(!singled.includes('glossary-filter'), 'no search box without terms');
  assert.equal(glossaryCards(singled).length, 0);
  // The file switch stays available to switch back.
  assert.ok(singled.includes('data-glossary-file="all"'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(singled), false);

  // A single unrecognised file renders the same fallback without a file switch.
  const lonely = glossaryView(makeGlossaryProject([files[1]]), {});
  assert.ok(lonely.includes('未识别版式') && lonely.includes('打开原文 ↗'));
  assert.ok(!lonely.includes('data-glossary-file'), 'one file needs no switch');
});

test('glossaryView hides the category row when no term has a category and escapes every dynamic text', () => {
  const files = [{
    path: 'GLOSSARY.md', name: '通用语言表', recognized: true, categories: [],
    terms: [{ term: '<b>馆藏</b>', definition: 'A & B < C', aliases: ['<i>藏书</i>'], category: '' }],
  }];
  const html = glossaryView(makeGlossaryProject(files), {});
  assert.ok(!html.includes('data-glossary-category'), 'no category chips without categories');
  assert.ok(!html.includes('data-glossary-file'), 'no file switch with one file');
  assert.ok(html.includes('<button class="link" data-doc="GLOSSARY.md" data-project="proj-1" title="GLOSSARY.md">&lt;b&gt;馆藏&lt;/b&gt;</button>'));
  assert.ok(html.includes('<p class="glossary-definition">A &amp; B &lt; C</p>'));
  assert.ok(html.includes('<small class="glossary-aliases">避免：&lt;i&gt;藏书&lt;/i&gt;</small>'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('app wires the glossary search, chips and cards through the delegation and the selection highlight', async () => {
  const appSource = await publicFile('app.js');
  const delegation = appSource.slice(appSource.indexOf("document.addEventListener('click'"), appSource.indexOf("main.addEventListener('click'"));
  for (const attribute of ['[data-glossary-category]', '[data-glossary-file]']) {
    assert.ok(delegation.includes(attribute), 'the click delegation knows ' + attribute);
  }
  assert.ok(delegation.includes('state.glossaryCategory = data.glossaryCategory;'), 'a category chip becomes the glossary category');
  assert.ok(delegation.includes('state.glossaryFile = data.glossaryFile;'), 'a file chip becomes the glossary file');

  // The search box repaints with its query and keeps the caret where the reader left it.
  const input = appSource.slice(appSource.indexOf("document.addEventListener('input'"));
  assert.ok(input.includes("event.target.id === 'glossary-filter'"), 'the input listener knows the glossary search box');
  assert.ok(input.includes('state.glossaryQuery = event.target.value;'), 'the query becomes the glossary query');

  // A card opens its source file from the card chrome, guarded like the issue cards, and the
  // keyboard activates a focused card; the open source highlights its card like any list entry.
  const mainClick = appSource.slice(appSource.indexOf("main.addEventListener('click'"));
  assert.ok(mainClick.includes('glossaryCardClickTarget(event.target'), 'the main click listener resolves glossary cards');
  const cardTarget = appSource.slice(appSource.indexOf('function glossaryCardClickTarget'), appSource.indexOf('function glossaryCardClickTarget') + 500);
  assert.ok(cardTarget.includes("target.closest('button, a, input, select, textarea')"), 'a control inside the card keeps its own click');
  assert.ok(appSource.includes("main.addEventListener('keydown'"), 'the keyboard activates a focused card');
  assert.ok(appSource.includes('.glossary-card[data-ctx-doc]'), 'the selection highlight covers glossary cards');

  // The glossary view state resets when another project opens.
  const reset = appSource.slice(appSource.indexOf("state.glossaryQuery = '';"), appSource.indexOf("state.glossaryQuery = '';") + 400);
  assert.ok(reset.includes("state.glossaryQuery = '';"), 'the query resets on a project switch');
  assert.ok(reset.includes("state.glossaryCategory = 'all';"), 'the category resets on a project switch');
  assert.ok(reset.includes("state.glossaryFile = 'all';"), 'the file resets on a project switch');
});

test('glossary styles live in the stylesheet with the panel and chip language', async () => {
  const css = await publicFile('style.css');
  for (const selector of ['.glossary-grid', '.glossary-card', '.glossary-definition', '.glossary-aliases', '.glossary-source', '.glossary-toolbar']) {
    assert.ok(css.includes(selector), 'missing stylesheet rule: ' + selector);
  }
  assert.match(css, /\.glossary-card\s*\{[^}]*cursor:\s*pointer/, 'a card shows the pointer');
  assert.match(css, /\.glossary-grid\s*\{[^}]*repeat\(auto-fill/, 'the cards flow into a grid');
});

// ── 知识与调研页签 ─────────────────────────────

const KNOWLEDGE_TICKET = makeIssue({
  id: '1',
  name: '调研逾期提醒的触发时机',
  path: '.scratch/overdue-reminder/issues/01-research-reminder-timing.md',
  status: 'ready',
  type: 'research',
  kind: 'exploration',
});
const KNOWLEDGE_FILES = [
  {
    path: '.agentic-dev/knowledge/2026-11-16-闭馆日顺延规则核对要点.md',
    title: '闭馆日顺延规则核对要点',
    type: 'knowledge', tags: ['circulation', 'testing'], aliases: ['闭馆日顺延', '应还日期偏移'],
    module: 'circulation', tier: '2', lifecycle: 'current', created: '2026-11-16', updated: '2026-11-16', source: 'knowledge',
  },
  {
    path: '.agentic-dev/knowledge/2026-11-19-预约队列去重经验.md',
    title: '预约队列去重经验',
    type: '', tags: [], aliases: [], module: '', tier: '', lifecycle: '', created: '', updated: '', source: 'knowledge',
  },
  {
    path: '.agentic-dev/logs/2026-11-21-提醒渠道调研.md',
    title: '提醒渠道调研',
    type: 'research', tags: ['notification', 'research'], aliases: ['提醒渠道对比', 'Channel Study'],
    module: 'notification', tier: '2', lifecycle: 'current', created: '2026-11-21', updated: '2026-11-21', source: 'logs',
  },
  {
    path: '.agentic-dev/logs/2026-11-22-对账脚本试跑记录.md',
    title: '对账脚本试跑记录',
    type: '', tags: [], aliases: [], module: '', tier: '', lifecycle: '', created: '', updated: '', source: 'logs',
  },
];
const makeKnowledgeProject = (knowledge = { tickets: [KNOWLEDGE_TICKET], knowledgeCount: 2, logCount: 2 }) =>
  makeProject([], { knowledge, inbox: [INBOX_ITEM] });
const knowledgeReady = (files = KNOWLEDGE_FILES, truncated = false) => ({ status: 'ready', files, truncated, error: '' });
const knowledgeDocRows = html => (html.split('<div class="panel knowledge-docs">')[1] ?? '').split('<div class="row"').slice(1);
const knowledgeDocTitles = html => knowledgeDocRows(html).map(row => cell(row, /data-project="proj-1"(?: title="[^"]*")?>([^<]*)<\/button>/));

test('projectPage places the 知识与调研 tab after 通用语言表 and before 项目文档, only when knowledge is on record', () => {
  const both = makeProject([], {
    glossaryFiles: GLOSSARY_FILES,
    knowledge: { tickets: [KNOWLEDGE_TICKET], knowledgeCount: 2, logCount: 2 },
    inbox: [INBOX_ITEM],
  });
  const page = projectPage(both, 'feat-1', { mode: 'knowledge' });
  assert.deepEqual(tabsOf(page), [
    ['tickets', 'false'], ['graph', 'false'], ['triage', 'false'], ['glossary', 'false'], ['knowledge', 'true'], ['docs', 'false'],
  ]);
  assert.ok(page.includes('data-mode="knowledge" aria-pressed="true">知识与调研</button>'));

  // Without a knowledge record there is no tab; asking for it lands on the default tab.
  assert.deepEqual(tabsOf(projectPage(makeProject([], { inbox: [INBOX_ITEM] }), 'feat-1', { mode: 'knowledge' })), [
    ['tickets', 'true'], ['graph', 'false'], ['triage', 'false'], ['docs', 'false'],
  ]);
  // The tab never changes which tab opens first.
  assert.equal(defaultTab(projectPage(makeKnowledgeProject(), 'feat-1', {})), 'tickets');
});

test('knowledgeView lists the research tickets first and shows the loading state before the list arrives', () => {
  const html = knowledgeView(makeKnowledgeProject(), {});
  assert.ok(html.includes('<h2>知识与调研</h2>'), 'the view is titled');
  // The research ticket opens like any ticket and carries its status badge.
  assert.ok(html.includes('data-doc=".scratch/overdue-reminder/issues/01-research-reminder-timing.md" data-project="proj-1" data-detail-type="issue" title=".scratch/overdue-reminder/issues/01-research-reminder-timing.md">调研逾期提醒的触发时机</button>'));
  assert.ok(html.includes('<span class="badge cyan">可开工</span>'));
  assert.ok(html.includes('原始状态'));
  // The list request has not finished: a loading hint, no chips and no document rows yet.
  assert.ok(html.includes('正在读取知识文档清单'));
  assert.ok(!html.includes('data-knowledge-source'), 'no source chips before the list arrives');
  assert.equal(knowledgeDocRows(html).length, 0);
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('knowledgeView renders source, type and lifecycle chips with counts, the search box and one row per document', () => {
  const html = knowledgeView(makeKnowledgeProject(), { knowledge: knowledgeReady() });
  // Source chips: 全部 plus the two directories with their document counts.
  for (const [id, label, count] of [['all', '全部', 4], ['knowledge', '知识文档', 2], ['logs', '深度日志', 2]]) {
    assert.ok(
      html.includes('<button type="button" class="chip" data-knowledge-source="' + id + '" aria-pressed="' + (id === 'all') + '">' + label + ' <span class="chip-count">' + count + '</span></button>'),
      'missing counted source chip: ' + id,
    );
  }
  // Type and lifecycle chips come from the data; files without the field group under the locale-neutral untagged key.
  for (const [id, label, count] of [['all', '全部', 4], ['knowledge', 'knowledge', 1], ['research', 'research', 1], ['untagged', '未标注', 2]]) {
    assert.ok(
      html.includes('<button type="button" class="chip" data-knowledge-type="' + id + '" aria-pressed="' + (id === 'all') + '">' + label + ' <span class="chip-count">' + count + '</span></button>'),
      'missing counted type chip: ' + id,
    );
  }
  for (const [id, label, count] of [['all', '全部', 4], ['current', 'current', 2], ['untagged', '未标注', 2]]) {
    assert.ok(
      html.includes('<button type="button" class="chip" data-knowledge-lifecycle="' + id + '" aria-pressed="' + (id === 'all') + '">' + label + ' <span class="chip-count">' + count + '</span></button>'),
      'missing counted lifecycle chip: ' + id,
    );
  }
  assert.ok(html.includes('<input id="knowledge-filter" placeholder="按标题或别名搜索" value="">'), 'the search box offers its placeholder');
  assert.ok(html.includes('显示 4 / 4 篇文档'), 'the count line tallies the shown documents');

  // One row per document in list order; each row shows title, type and date, and opens the original in the dock.
  const rows = knowledgeDocRows(html);
  assert.deepEqual(knowledgeDocTitles(html), ['闭馆日顺延规则核对要点', '预约队列去重经验', '提醒渠道调研', '对账脚本试跑记录']);
  assert.ok(rows[0].includes('data-ctx-doc=".agentic-dev/knowledge/2026-11-16-闭馆日顺延规则核对要点.md" data-ctx-project="proj-1"'), 'the row carries the dock selection identity');
  assert.ok(rows[0].includes('data-doc=".agentic-dev/knowledge/2026-11-16-闭馆日顺延规则核对要点.md" data-project="proj-1" title=".agentic-dev/knowledge/2026-11-16-闭馆日顺延规则核对要点.md">闭馆日顺延规则核对要点</button>'));
  assert.ok(rows[0].includes('<small>knowledge · 2026-11-16</small>'));
  assert.ok(rows[1].includes('<small>未标注</small>'), 'a document without metadata shows the untagged type');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('knowledgeView filters by source, type and lifecycle and searches titles and aliases without case', () => {
  const project = makeKnowledgeProject();
  const ready = knowledgeReady();
  const view = viewState => knowledgeView(project, { knowledge: ready, ...viewState });

  assert.deepEqual(knowledgeDocTitles(view({ knowledgeSource: 'knowledge' })), ['闭馆日顺延规则核对要点', '预约队列去重经验']);
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeSource: 'logs' })), ['提醒渠道调研', '对账脚本试跑记录']);
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeType: 'research' })), ['提醒渠道调研']);
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeType: 'untagged' })), ['预约队列去重经验', '对账脚本试跑记录']);
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeLifecycle: 'current' })), ['闭馆日顺延规则核对要点', '提醒渠道调研']);

  // The query hits a title or an alias alike, without case.
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeQuery: '预约' })), ['预约队列去重经验']);
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeQuery: '应还日期偏移' })), ['闭馆日顺延规则核对要点']);
  assert.deepEqual(knowledgeDocTitles(view({ knowledgeQuery: 'channel study' })), ['提醒渠道调研']);

  // All conditions stack; the count line follows the narrowed list.
  const narrowed = view({ knowledgeSource: 'logs', knowledgeQuery: '提醒' });
  assert.deepEqual(knowledgeDocTitles(narrowed), ['提醒渠道调研']);
  assert.ok(narrowed.includes('显示 1 / 4 篇文档'));

  // A filter whose target no longer exists falls back to everything.
  for (const viewState of [{ knowledgeSource: 'missing' }, { knowledgeType: 'missing' }, { knowledgeLifecycle: 'missing' }]) {
    assert.equal(knowledgeDocRows(view(viewState)).length, 4, 'fallback for ' + JSON.stringify(viewState));
  }

  // Nothing matching shows the empty state.
  const emptyHtml = view({ knowledgeQuery: '不存在的文档' });
  assert.ok(emptyHtml.includes('没有匹配的文档'));
  assert.equal(knowledgeDocRows(emptyHtml).length, 0);
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(emptyHtml), false);
});

test('knowledgeView shows the error state with a retry entry and keeps the ticket list', () => {
  const project = makeKnowledgeProject();
  const failed = knowledgeView(project, { knowledge: { status: 'error', files: [], truncated: false, error: '无法读取知识清单' } });
  assert.ok(failed.includes('无法读取知识清单'));
  assert.ok(failed.includes('data-knowledge-retry'));
  assert.ok(failed.includes('重试'));
  assert.ok(failed.includes('调研逾期提醒的触发时机'), 'the tickets stay visible in the error state');
  assert.equal(knowledgeDocRows(failed).length, 0);
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(failed), false);
});

test('knowledgeView marks a truncated list and keeps the tickets when both directories are empty', () => {
  const truncated = knowledgeView(makeKnowledgeProject(), { knowledge: knowledgeReady(KNOWLEDGE_FILES, true) });
  assert.ok(truncated.includes('仅显示前 500 篇'), 'the truncation hint names the cap');

  const empty = knowledgeView(makeKnowledgeProject({ tickets: [KNOWLEDGE_TICKET], knowledgeCount: 0, logCount: 0 }), { knowledge: knowledgeReady([]) });
  assert.ok(empty.includes('调研逾期提醒的触发时机'));
  assert.ok(empty.includes('当前知识与调研目录暂无文档'));
  assert.ok(!empty.includes('两个来源目录'), 'empty hint does not hardcode two source directories');
  assert.equal(knowledgeDocRows(empty).length, 0);
  assert.ok(!empty.includes('data-knowledge-source'), 'no chips without documents');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(empty), false);
});

test('knowledgeView escapes every dynamic text', () => {
  const files = [{
    path: '.agentic-dev/knowledge/x.md',
    title: '<b>笔记</b>',
    type: '<i>knowledge</i>', tags: [], aliases: ['<u>别名</u>'], module: '', tier: '', lifecycle: '', created: '', updated: '', source: 'knowledge',
  }];
  const project = makeKnowledgeProject({ tickets: [], knowledgeCount: 1, logCount: 0 });
  const html = knowledgeView(project, { knowledge: knowledgeReady(files) });
  assert.ok(html.includes('&lt;b&gt;笔记&lt;/b&gt;'));
  assert.ok(html.includes('&lt;i&gt;knowledge&lt;/i&gt;'));
  assert.equal(html.includes('<b>笔记</b>'), false);
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('app wires the knowledge tab: lazy request, chips, search, retry and project-switch reset', async () => {
  const appSource = await publicFile('app.js');
  // Opening the tab fires the lazy request; a global refresh drops the cache.
  assert.ok(appSource.includes("state.mode === 'knowledge'"), 'paint triggers the knowledge list request');
  assert.ok(appSource.includes('/api/project-knowledge?project='), 'the lazy endpoint is the knowledge list');
  const load = appSource.slice(appSource.indexOf('async function load()'), appSource.indexOf('async function load()') + 400);
  assert.ok(load.includes('state.knowledgeCache.clear();'), 'a global refresh clears the knowledge cache');

  const delegation = appSource.slice(appSource.indexOf("document.addEventListener('click'"), appSource.indexOf("main.addEventListener('click'"));
  for (const attribute of ['[data-knowledge-source]', '[data-knowledge-type]', '[data-knowledge-lifecycle]', '[data-knowledge-retry]']) {
    assert.ok(delegation.includes(attribute), 'the click delegation knows ' + attribute);
  }
  assert.ok(delegation.includes('state.knowledgeSource = data.knowledgeSource;'), 'a source chip becomes the knowledge source');
  assert.ok(delegation.includes('state.knowledgeType = data.knowledgeType;'), 'a type chip becomes the knowledge type');
  assert.ok(delegation.includes('state.knowledgeLifecycle = data.knowledgeLifecycle;'), 'a lifecycle chip becomes the knowledge lifecycle');

  // The search box repaints with its query and keeps the caret where the reader left it.
  const input = appSource.slice(appSource.indexOf("document.addEventListener('input'"));
  assert.ok(input.includes("event.target.id === 'knowledge-filter'"), 'the input listener knows the knowledge search box');
  assert.ok(input.includes('state.knowledgeQuery = event.target.value;'), 'the query becomes the knowledge query');

  // The knowledge view state resets when another project opens.
  const reset = appSource.slice(appSource.indexOf("state.glossaryFile = 'all';"), appSource.indexOf("state.glossaryFile = 'all';") + 500);
  assert.ok(reset.includes("state.knowledgeSource = 'all';"), 'the source resets on a project switch');
  assert.ok(reset.includes("state.knowledgeType = 'all';"), 'the type resets on a project switch');
  assert.ok(reset.includes("state.knowledgeLifecycle = 'all';"), 'the lifecycle resets on a project switch');
  assert.ok(reset.includes("state.knowledgeQuery = '';"), 'the query resets on a project switch');
});

test('knowledge styles live in the stylesheet with the panel and chip language', async () => {
  const css = await publicFile('style.css');
  for (const selector of ['.knowledge-toolbar', '.knowledge-tickets', '.knowledge-docs', '.knowledge-heading']) {
    assert.ok(css.includes(selector), 'missing stylesheet rule: ' + selector);
  }
});


test('project page controls may shrink to the main column, so the tab bar scrolls inside it on narrow screens', async () => {
  const css = await publicFile('style.css');
  // The controls are a grid item of the main column. Without an explicit zero minimum, their
  // content minimum carries the tab bar's full width and widens the whole column past the viewport.
  assert.match(css, /\.controls\s*\{[^}]*min-width:\s*0/, 'the controls do not push the main column wide');
  for (const property of [/max-width:\s*100%/, /min-width:\s*0/, /overflow-x:\s*auto/]) {
    assert.ok(property.test(css.slice(css.indexOf('.tabs {'), css.indexOf('.tabs button {'))), 'the tab bar keeps ' + property);
  }
});

// ── 页签栏滚动位置 ─────────────────────────────

// A tab bar whose visible interval runs from 100 to 300, scrolled by 40.
const TAB_VIEW = { viewLeft: 100, viewRight: 300, scrollLeft: 40 };

test('revealScrollLeft scrolls back by the smallest amount that shows a tab left of the tab bar view', () => {
  // The tab starts 40 past the left edge of the view.
  assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft: 60, targetRight: 140 }), 0);
  // A tab cut by one pixel only costs one pixel.
  assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft: 99, targetRight: 180 }), 39);
});

test('revealScrollLeft scrolls forward by the smallest amount that shows a tab right of the tab bar view', () => {
  // The tab ends 40 past the right edge of the view.
  assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft: 260, targetRight: 340 }), 80);
  assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft: 220, targetRight: 301 }), 41);
});

test('revealScrollLeft leaves the position alone once the tab is wholly in view', () => {
  for (const [targetLeft, targetRight] of [[120, 200], [100, 180], [220, 300]]) {
    assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft, targetRight }), 40, targetLeft + '–' + targetRight);
  }
});

test('revealScrollLeft aligns a tab wider than the tab bar view with its start', () => {
  // Wider than the view and cut on the left: its start comes to the left edge of the view.
  assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft: 60, targetRight: 420 }), 0);
  // Wider than the view and starting inside it: the view scrolls back to the start of the tab.
  assert.equal(revealScrollLeft({ ...TAB_VIEW, targetLeft: 180, targetRight: 420 }), 120);
});

test('the pressed tab is placed only when the project page is rebuilt, and never by scrolling the page', async () => {
  const appSource = await publicFile('app.js');
  const paint = appSource.slice(appSource.indexOf('function paint()'), appSource.indexOf('function createSilentRefresher'));
  assert.ok(paint.indexOf('main.innerHTML = projectPage(') < paint.lastIndexOf('placeTabScroll('), 'paint places the tab bar after the project page is in the DOM');
  assert.ok(paint.indexOf('readTabScroll(') < paint.indexOf('main.innerHTML = projectPage('), 'and reads the old position before the page is replaced');
  const place = appSource.slice(appSource.indexOf('function placeTabScroll'), appSource.indexOf('function paint()'));
  assert.ok(!place.includes('scrollIntoView('), 'the position is computed from the boxes, never through scrollIntoView');
  // Clicks that leave the page in place never move the bar.
  const delegation = appSource.slice(appSource.indexOf("document.addEventListener('click'"), appSource.indexOf("main.addEventListener('click'"));
  assert.ok(!delegation.includes('placeTabScroll(') && !delegation.includes('revealScrollLeft('));
  // The project docs arrive after the page is built and can add a scrollbar that narrows the bar: the tab is
  // placed again once they are in, unless the reader has moved the bar in the meantime.
  const tree = appSource.slice(appSource.indexOf('function refreshDocTreeInPlace'), appSource.indexOf('function ensureProjectDocs'));
  assert.ok(tree.includes('replacePlacedTab()'), 'the docs finishing loading places the pressed tab again');
  const replace = appSource.slice(appSource.indexOf('function replacePlacedTab'), appSource.indexOf('function paint()'));
  assert.ok(replace.includes('bar.scrollLeft !== placedTabScroll'), 'a bar the reader has moved is left where it is');
});

test('handoffAgeLabel renders relative time buckets for handoff rows', () => {
  const now = new Date('2026-12-08T18:00:00').getTime();
  const at = text => new Date(text).getTime();
  assert.equal(handoffAgeLabel(0, now), '');
  assert.equal(handoffAgeLabel(at('2026-12-08T17:59:30'), now), '刚刚');
  assert.equal(handoffAgeLabel(at('2026-12-08T17:45:00'), now), '15分钟前');
  assert.equal(handoffAgeLabel(at('2026-12-08T15:00:00'), now), '3小时前');
  assert.equal(handoffAgeLabel(at('2026-12-08T00:30:00'), now), '17小时前');
  assert.equal(handoffAgeLabel(at('2026-12-07T23:30:00'), now), '昨天');
  assert.equal(handoffAgeLabel(at('2026-12-06T10:00:00'), now), '2天前');
  assert.equal(handoffAgeLabel(at('2026-12-03T10:00:00'), now), '5天前');
  assert.equal(handoffAgeLabel(at('2026-11-20T10:00:00'), now), '更早');
});

test('handoffRow prefixes a relative-time badge and keeps delete action for auto entries', () => {
  const auto = handoffRow({
    id: 'auto:handoff-a.md',
    file: 'C:/Temp/handoff-a.md',
    title: '样例交接',
    source: 'auto',
    exists: true,
    mtimeMs: Date.now(),
  });
  assert.ok(auto.includes('<span class="badge green">刚刚</span>'), 'recent auto entry carries a green just-now badge');
  assert.ok(auto.includes('data-delete-handoff="auto:handoff-a.md"'), 'auto entry keeps the delete action');
  assert.ok(auto.includes('data-doc="auto:handoff-a.md" data-project="handoff" title="C:/Temp/handoff-a.md">样例交接</button>'), 'entry hover shows the real file path rather than the internal id');
  const manual = handoffRow({
    id: 'm1',
    file: 'D:/docs/handoff-b.md',
    title: '手动登记',
    source: 'manual',
    exists: false,
    mtimeMs: 0,
  });
  assert.ok(!manual.includes('badge'), 'missing manual entry shows no time badge');
  assert.ok(manual.includes('原文件已不可用'));
});

test('handoff unread dots render on nav and rows with distinct bilingual labels and CSS width guard', async () => {
  const navWithDot = navMarkup('overview', undefined, true);
  assert.ok(navWithDot.includes('<a href="#handoffs"><span>⇄</span>交接文档<span class="unread-dot" role="img" aria-label="有新交接文档未读" title="有新交接文档未读"></span></a>'));
  assert.equal((navWithDot.match(/class="unread-dot"/g) || []).length, 1, 'only the handoff nav entry gets the dot');
  assert.ok(navMarkup('handoffs', undefined, false).includes('<a href="#handoffs" aria-current="page"><span>⇄</span>交接文档</a>'));
  assert.ok(!navMarkup('handoffs', undefined, false).includes('unread-dot'));

  const item = { id: 'auto:a.md', file: 'C:/Temp/a.md', title: '新交接', source: 'auto', exists: true, mtimeMs: Date.now() };
  assert.ok(handoffRow(item, true).includes('>新交接</button><span class="unread-dot" role="img" aria-label="有新交接文档未读" title="有新交接文档未读"></span>'), 'row dot sits next to title without entering button');
  assert.ok(!handoffRow(item, false).includes('unread-dot'));
  assert.ok(!handoffRow({ ...item, source: 'manual', exists: false }, true).includes('unread-dot'), 'missing files never render an unread dot');

  setLocale('en');
  const enNav = navMarkup('overview', undefined, true);
  assert.ok(enNav.includes('aria-label="New handoff unread"'));
  assert.ok(!/[\u4e00-\u9fff]/.test(enNav), 'English nav with unread dot has no Chinese strings');
  const enRow = handoffRow({ ...item, title: 'Handoff title' }, true);
  assert.ok(enRow.includes('aria-label="New handoff unread"'));
  assert.ok(!/[\u4e00-\u9fff]/.test(enRow), 'English unread row has no Chinese strings');

  const css = await publicFile('style.css');
  assert.match(css, /#nav a \.unread-dot\s*\{[^}]*width:\s*8px;/, 'nav dot overrides the fixed 18px nav icon span width');

  const appSource = await publicFile('app.js');
  assert.ok(appSource.includes('onScan: result => handoffUnread.scan(result.handoffs ?? [])'), 'silent refresher runs handoff scan via onScan hook on every fetch');
  const quietBody = appSource.slice(appSource.indexOf('function applyDeckQuietly(result) {'), appSource.indexOf('const refresher = createSilentRefresher({'));
  assert.ok(!quietBody.includes('handoffUnread.scan'), 'applyDeckQuietly must not scan again for a result already scanned by load or onScan');
  assert.equal((appSource.match(/handoffUnread\.scan\(result\.handoffs \?\? \[\]\)/g) || []).length, 3, 'exactly one scan per fetch site: load, reopenAssessmentDisplay, and refresher onScan');
  assert.ok(appSource.includes("if (projectId === 'handoff' && handoffUnread.acknowledge(detail.path)) paint();"), 'opening a handoff doc in dock acknowledges it');
  const loadDocBody = appSource.slice(appSource.indexOf('async function loadDocIntoDock('), appSource.indexOf('// 表单控件按 name 生成的属性'));
  const apiIdx = loadDocBody.indexOf("await api('/api/doc");
  const tokenIdx = loadDocBody.indexOf('if (token !== dockToken) return;');
  const ackIdx = loadDocBody.indexOf('handoffUnread.acknowledge(');
  assert.ok(apiIdx !== -1 && tokenIdx > apiIdx && ackIdx > tokenIdx, 'handoff acknowledge runs only after api success and token freshness check');
  assert.ok(appSource.includes('group.items.map(item => handoffRow(item))'), 'map callback wraps handoffRow so row index is never passed as isUnread');
  assert.equal((appSource.match(/window\.setInterval\(/g) || []).length, 1, 'no extra polling timer added for handoff unread');
});


test('overview marks human acceptance and filters actionable tickets without changing the metric', () => {
  const project = makeProject([
    makeIssue({ name: '需要人工验收的任务', requiresHumanAcceptance: true }),
    makeIssue({ id: '2', name: '可自动验收的任务', path: 'auto.md' }),
  ]);
  const full = renderOverview({ projects: [project], actionableOpen: true });
  assert.match(full, /需人工验收/);
  assert.match(full, /仅看可自动验收/);
  const filtered = renderOverview({ projects: [project], actionableOpen: true, autoAcceptanceOnly: true });
  const filteredSection = filtered.split('<section id="actionable-section"')[1].split('</section>')[0];
  assert.doesNotMatch(filteredSection, /需要人工验收的任务/);
  assert.match(filtered, /可自动验收的任务/);
  assert.match(filtered, /可开工票据<\/small><strong>2<\/strong>/);
});

test('medium screens narrow the sidebar while the dock width follows the JS viewport limit', async () => {
  const css = await publicFile('style.css');
  assert.equal(css.includes('#e5484d'), false, 'no hardcoded red remains in the stylesheet');
  assert.match(css, /\.unread-dot\s*\{[^}]*background:\s*var\(--red\)/, 'the unread dot uses the red theme variable');
  assert.match(css, /\.ticket-change\s*\{[^}]*border-inline-start:\s*3px solid var\(--red\)/, 'the ticket change notice uses the red theme variable');

  const narrowStart = css.indexOf('@media (max-width: 880px)');
  assert.ok(narrowStart !== -1, 'narrow drawer breakpoint stays in place');
  const mediumStart = css.search(/@media\s*\(\s*min-width:\s*881px\s*\)\s*and\s*\(\s*max-width:\s*1200px\s*\)/);
  assert.ok(mediumStart !== -1, 'medium-screen breakpoint exists');
  assert.ok(mediumStart < narrowStart, 'medium breakpoint sits before the narrow drawer rules');
  const medium = css.slice(mediumStart, narrowStart);
  const sidebarWidth = medium.match(/#sidebar\s*\{[^}]*width:\s*(\d+)px/);
  assert.ok(sidebarWidth && Number(sidebarWidth[1]) < 262, 'the sidebar narrows on medium screens');
  // The old 35vw/380px ceiling is gone: dock width is owned by the JS viewport
  // limit, and only the base 100vw fallback remains in CSS.
  assert.doesNotMatch(medium, /#dock[^{]*\{[^}]*max-width:/, 'medium screens no longer cap the dock in CSS');
  assert.match(css, /#dock\s*\{[^}]*max-width:\s*100vw/, 'the base dock rule keeps a 100vw fallback');
  assert.match(medium, /main\s*\{[^}]*padding:/, 'main trims its padding on medium screens');
  // Markdown prose wraps like .dock-raw: it fills the container width with no
  // fixed ch cap, and long paths or tokens wrap at the line edge rather than
  // jumping wholesale to the next line and leaving a gap on the right.
  assert.match(css, /\.markdown\s*\{[^}]*overflow-wrap:\s*anywhere/, 'markdown wraps long tokens at the line edge like .dock-raw');
  assert.doesNotMatch(css, /\.markdown\s*\{[^}]*overflow-wrap:\s*break-word/, 'markdown does not leave right-side gaps with break-word');
  assert.doesNotMatch(css, /\.markdown\s+p[^{]*\{[^}]*max-width\s*:\s*\d+ch/, 'markdown paragraphs have no ch max-width cap');
  assert.doesNotMatch(css, /\.markdown\s+li[^{]*\{[^}]*max-width\s*:\s*\d+ch/, 'markdown list items have no ch max-width cap');

  const appSource = await publicFile('app.js');
  const dragStart = appSource.indexOf("$('#dock').addEventListener('pointerdown'");
  const dragHandler = appSource.slice(dragStart, dragStart + 700);
  assert.ok(dragHandler.includes('dockEl.getBoundingClientRect().width'), 'dragging starts from the rendered width so the viewport cap responds immediately');
  assert.ok(dragHandler.includes('clampDockWidth(startWidth + (startX - moveEvent.clientX), dockViewportLimit())'), 'dragging clamps against the live viewport limit');
  const limitFn = appSource.slice(appSource.indexOf('function dockViewportLimit'), appSource.indexOf('function syncGraphDockFit'));
  assert.ok(limitFn.includes('dockWidthLimit(window.innerWidth, measuredSidebarWidth())'), 'the viewport limit measures the window and the sidebar in one place');
  const dblClickStart = appSource.indexOf("$('#dock').addEventListener('dblclick'");
  assert.ok(dblClickStart !== -1, 'double-clicking the drag handle resets the width');
  const dblClickHandler = appSource.slice(dblClickStart, dblClickStart + 600);
  assert.ok(
    dblClickHandler.includes("[data-dock-resize]") && dblClickHandler.includes('DOCK_DEFAULT_WIDTH') && dblClickHandler.includes('writeDockPrefs'),
    'the reset targets the handle, restores the default width and persists it',
  );
  const resizeStart = appSource.indexOf("window.addEventListener('resize'");
  const resizeHandler = appSource.slice(resizeStart, appSource.indexOf('draw();', resizeStart));
  assert.ok(resizeHandler.includes('syncDockWidth()'), 'resizing inside one breakpoint still converges the rendered width');
});

test('registrationFormMarkup separates binding, settings, and handoff forms with Cancel buttons and strict CSP', async () => {
  const project = {
    id: 'p2',
    name: '自定义项目',
    root: 'D:/p2',
    trackerRoots: ['docs/plan'],
    documents: ['README.md'],
    allowedLinks: ['docs', '.scratch'],
    dirs: { inbox: 'ideas', bugs: 'qa/bugs', tasks: 'work/tasks', knowledge: ['docs/research'] },
  };

  // New project registration: prefilled from global default scan directories, no retired fields.
  const addWeb = registrationFormMarkup('project', null, { isDesktop: false, defaultScanDirs: ['docs/plan', 'work/plans'] });
  assert.ok(/<textarea name="trackerRoots" rows="3"[^>]*>docs\/plan\nwork\/plans<\/textarea>/.test(addWeb), 'global defaults prefill trackerRoots');
  assert.ok(addWeb.includes('data-dismiss="editor"') && addWeb.includes('>取消</button>'), 'new registration has a Cancel button');
  assert.ok(addWeb.includes('>保存登记</button>'), 'new registration keeps Save button');
  for (const retired of ['dirInbox', 'dirBugs', 'dirTasks', 'dirKnowledge', 'advanced-dirs', 'name="allowedLinks"', 'name="documents"', 'name="mode"']) {
    assert.ok(!addWeb.includes(retired), 'new registration omits ' + retired);
  }
  const addDesktop = registrationFormMarkup('project', null, { isDesktop: true, defaultScanDirs: ['docs/plan'] });
  assert.ok(addDesktop.includes('data-pick="root"') && !addDesktop.includes('data-pick="dirInbox"'), 'desktop only picks project root');
  const addBlank = registrationFormMarkup('project', null, { isDesktop: false });
  assert.ok(/<textarea name="trackerRoots"[^>]*><\/textarea>/.test(addBlank), 'without global defaults trackerRoots starts blank for auto-detect');

  // Registration edit: binding fields only, Cancel next to Save, plus Remove registration link.
  const edit = registrationFormMarkup('project', project, { isDesktop: true });
  assert.ok(edit.includes('name="name"') && edit.includes('value="自定义项目"'), 'edit echoes project name');
  assert.ok(edit.includes('name="root" readonly value="D:/p2"'), 'edit keeps root readonly');
  for (const movedToSettings of ['name="trackerRoots"', 'name="documents"', 'name="allowedLinks"']) {
    assert.ok(!edit.includes(movedToSettings), 'registration edit leaves settings to 项目设置: ' + movedToSettings);
  }
  assert.ok(edit.includes('data-remove="project"') && edit.includes('data-dismiss="editor"') && edit.includes('>取消</button>'), 'edit offers Remove, Cancel, Save');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(edit), false, 'strict CSP holds');

  // Project settings: trackerRoots, extra docs, allowed links, hidden identity fields, Cancel + Save settings.
  const settings = registrationFormMarkup('project-settings', project, { isDesktop: true });
  assert.ok(settings.includes('data-form-mode="settings"') && settings.includes('data-endpoint="projects"'), 'settings form targets projects endpoint in settings mode');
  assert.ok(settings.includes('<input type="hidden" name="id" value="p2">'), 'hidden id carried');
  assert.ok(settings.includes('<input type="hidden" name="root" value="D:/p2">'), 'hidden root carried');
  assert.ok(settings.includes('<input type="hidden" name="name" value="自定义项目">'), 'hidden name carried');
  assert.ok(settings.includes('docs/plan</textarea>'), 'trackerRoots echoed in settings');
  assert.ok(settings.includes('README.md</textarea>'), 'documents echoed in settings');
  assert.ok(settings.includes('docs\n.scratch</textarea>'), 'allowedLinks echoed in settings');
  for (const absent of ['dirInbox', 'dirBugs', 'dirTasks', 'dirKnowledge', 'advanced-dirs', 'data-remove="project"']) {
    assert.ok(!settings.includes(absent), 'project settings omits ' + absent);
  }
  assert.ok(settings.includes('data-dismiss="editor"') && settings.includes('>取消</button>') && settings.includes('>保存设置</button>'), 'settings has Cancel and Save settings');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(settings), false, 'settings strict CSP holds');

  const handoff = registrationFormMarkup('handoff', null, { isDesktop: true });
  assert.ok(handoff.includes('data-pick="file"') && handoff.includes('data-dismiss="editor"'), 'handoff form has file picker and Cancel');
  assert.ok(!handoff.includes('trackerRoots') && !handoff.includes('allowedLinks'), 'handoff omits project settings fields');

  const css = await publicFile('style.css');
  assert.ok(!css.includes('.advanced-dirs') && !css.includes('.task-row'), 'retired styles removed from stylesheet');
  assert.ok(css.includes('.dialog-form') && css.includes('.spec-doc-actions'), 'new form and doc action styles exist');
});

test('globalSettingsFormMarkup and delegation wire global default scan directories with Cancel', async () => {
  const html = globalSettingsFormMarkup(['.scratch', 'docs/plan']);
  assert.ok(html.includes('id="global-settings-form"'), 'form id present');
  assert.ok(html.includes('<textarea name="defaultScanDirs" rows="4"'), 'generic directory list editor textarea present');
  assert.ok(html.includes('>.scratch\ndocs/plan</textarea>'), 'stored defaults echoed one per line');
  assert.ok(html.includes('data-dismiss="editor"') && html.includes('>取消</button>') && html.includes('>保存设置</button>'), 'Cancel and Save buttons present');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false, 'strict CSP holds');

  const appSource = await publicFile('app.js');
  assert.ok(appSource.includes('[data-global-settings]') && appSource.includes("'/api/settings/scan-dirs'"), 'global settings button and PUT route wired');
  assert.ok(appSource.includes('[data-project-settings]') && appSource.includes("openForm('project-settings'"), 'project settings header button wired');
  assert.ok(appSource.includes("item.action === 'project-settings'"), 'context menu project-settings action wired');
});

test('buildRegistrationPayload is a plain pass-through and never synthesizes dirs', () => {
  const input = { mode: 'edit', id: 'p1', root: 'D:/p1', trackerRoots: '.scratch', allowedLinks: 'docs\n.scratch' };
  assert.deepEqual(buildRegistrationPayload('projects', input), input);
  const handoff = buildRegistrationPayload('handoffs', { file: 'D:/tmp/handoff.md', allowedLinks: 'docs' });
  assert.deepEqual(handoff, { file: 'D:/tmp/handoff.md', allowedLinks: 'docs' }, 'handoff payload stays a plain pass-through');
});

test('normalizeAllowedLinkValue mirrors the server-side normalization for dedupe', () => {
  assert.equal(normalizeAllowedLinkValue(' docs '), 'docs');
  assert.equal(normalizeAllowedLinkValue('docs\\'), 'docs');
  assert.equal(normalizeAllowedLinkValue('docs/'), 'docs');
  assert.equal(normalizeAllowedLinkValue('a/./b'), 'a/b');
  assert.equal(normalizeAllowedLinkValue('a/b/../c'), 'a/c');
  assert.equal(normalizeAllowedLinkValue('../up'), '../up', 'a climbing segment is kept for the backend to refuse');
  assert.equal(normalizeAllowedLinkValue(''), '');
  assert.equal(normalizeAllowedLinkValue(null), '');
});

test('mergeAllowedLinks appends a mount once, normalized, keeping the original order and spelling', () => {
  const project = { root: 'D:/p9', allowedLinks: ['docs', '.scratch'] };
  assert.deepEqual(mergeAllowedLinks(project, '.agentic-dev'), ['docs', '.scratch', '.agentic-dev']);
  // Exact and variant duplicates never grow the list.
  assert.deepEqual(mergeAllowedLinks(project, 'docs'), ['docs', '.scratch']);
  assert.deepEqual(mergeAllowedLinks(project, 'docs/'), ['docs', '.scratch'], 'trailing slash collapses onto the same link');
  assert.deepEqual(mergeAllowedLinks(project, '.scratch\\'), ['docs', '.scratch'], 'backslash collapses onto the same link');
  assert.deepEqual(mergeAllowedLinks(project, ' DOCS '), ['docs', '.scratch'], 'case and whitespace variants collapse on a Windows root');
  // POSIX roots compare exactly, so case-distinct entries stay distinct there.
  const posix = { root: '/srv/p9', allowedLinks: ['docs'] };
  assert.deepEqual(mergeAllowedLinks(posix, 'Docs'), ['docs', 'Docs']);
  // Malformed registrations degrade gracefully instead of breaking the grant.
  assert.deepEqual(mergeAllowedLinks({}, 'docs'), ['docs']);
  assert.deepEqual(mergeAllowedLinks({ allowedLinks: 'docs\n' }, 'x'), ['docs', 'x'], 'a hand-edited string registration is read leniently');
  assert.deepEqual(mergeAllowedLinks({ allowedLinks: [42, 'docs', '   '] }, 'x'), ['docs', 'x'], 'non-string entries are dropped');
  assert.deepEqual(mergeAllowedLinks(project, ''), ['docs', '.scratch'], 'an empty mount appends nothing');
  // The original spelling wins for existing entries.
  assert.deepEqual(mergeAllowedLinks({ root: 'D:/p9', allowedLinks: ['Docs'] }, 'docs'), ['Docs'], 'the first spelling is kept');
});

test('buildAuthorizeLinkPayload preserves the whole registration and never solidifies resolvedDirs', () => {
  const base = {
    id: 'p9',
    root: 'D:/p9',
    name: '链接项目',
    documents: ['README.md'],
    trackerRoots: ['docs/plan'],
    resolvedDirs: { inbox: 'inbox', bugs: 'bugs', knowledge: ['docs/research'] },
  };
  const payload = buildAuthorizeLinkPayload(base, 'docs');
  assert.deepEqual(payload, {
    id: 'p9',
    edit: true,
    root: 'D:/p9',
    name: '链接项目',
    documents: ['README.md'],
    trackerRoots: ['docs/plan'],
    allowedLinks: ['docs'],
  });
  assert.equal('dirs' in payload, false, 'auto-detected resolvedDirs never become explicit dirs');
  assert.equal('resolvedDirs' in payload, false, 'the payload never carries detected dirs under any key');

  const withLegacyDirs = { ...base, dirs: { inbox: 'ideas', knowledge: ['docs/research'] } };
  assert.equal('dirs' in buildAuthorizeLinkPayload(withLegacyDirs, 'docs'), false, 'legacy dirs mappings are never sent back on authorize');

  const withLinks = { ...base, allowedLinks: ['.scratch'] };
  assert.deepEqual(buildAuthorizeLinkPayload(withLinks, '.scratch').allowedLinks, ['.scratch'], 'an already-authorized mount is not duplicated');
  assert.deepEqual(buildAuthorizeLinkPayload(withLinks, 'docs').allowedLinks, ['.scratch', 'docs'], 'the new mount appends after the existing order');

  const minimal = { id: 'p9', root: 'D:/p9' };
  const minimalPayload = buildAuthorizeLinkPayload(minimal, 'docs');
  assert.deepEqual(minimalPayload.documents, [], 'missing documents default to empty like the form');
  assert.deepEqual(minimalPayload.trackerRoots, []);
  assert.deepEqual(minimalPayload.allowedLinks, ['docs']);

  assert.equal(buildAuthorizeLinkPayload(null, 'docs'), null);
  assert.equal(buildAuthorizeLinkPayload({ root: 'D:/p9' }, 'docs'), null, 'a project without id cannot be edited');
});

test('the click delegation wires [data-authorize-link] before the generic branches and refreshes the config detail', async () => {
  const appSource = await publicFile('app.js');
  const selectorLine = appSource.match(/event\.target\.closest\('\[data-accept-ticket\][^']*'\)/)?.[0] ?? '';
  assert.ok(selectorLine.includes('[data-authorize-link]'), 'the delegation selector catches the grant button');
  const selectorPos = appSource.indexOf('[data-authorize-link],[data-doc]');
  const branchPos = appSource.indexOf('data.authorizeLink !== undefined');
  const genericDocPos = appSource.indexOf('} else if (data.doc) {');
  assert.ok(selectorPos !== -1, 'the grant selector sits before the generic [data-doc] selector');
  assert.ok(branchPos !== -1 && branchPos < genericDocPos, 'the grant branch runs before the generic doc branch');
  const branchHtml = appSource.slice(branchPos, genericDocPos);
  assert.ok(branchHtml.includes('event.preventDefault();') && branchHtml.includes('event.stopPropagation();'), 'the grant click never falls through to card selection');
  assert.ok(branchHtml.includes("await mutate('projects', payload);"), 'the grant reuses the project save endpoint');
  assert.ok(branchHtml.includes('target.disabled = true;'), 'the button disables while saving');
  assert.ok(branchHtml.includes('await refreshAfterAuthorizeLink();'), 'success reloads the deck');
  assert.ok(branchHtml.includes("toast(error.message || t('common.temporarilyUnavailable'));"), 'failure surfaces the backend error without touching the loaded deck');
  assert.ok(appSource.includes("if (refresh.status === 'in-flight') setTimeout(refreshAfterAuthorizeLink, 500);"), 'an in-flight refresh retries instead of dropping the update');
  // The config detail renders from the fresh state by project id, so the panel
  // stays on the same project's check after the reload.
  assert.ok(appSource.includes('configDockMarkup({ project: state.projects.find(item => item.id === detail.path) })'), 'the config detail re-renders from the refreshed state for the same project');
  assert.ok(appSource.includes("renderedDockKey = ''"), 'a reload invalidates the rendered dock so the check repaints');
});

test('every dock header action attribute is wired into the global click delegation selector', async () => {
  const appSource = await publicFile('app.js');
  const selectorLine = appSource.match(/event\.target\.closest\('\[data-accept-ticket\][^']*'\)/)?.[0] ?? '';
  assert.ok(selectorLine, 'the delegation selector line exists');
  // Render the header with every optional action enabled, collect its action
  // attributes, and require each one in the delegation selector. Companion
  // attributes (values read off an already-matched button, never matched
  // themselves) are excluded.
  const { dockHeaderMarkup } = await import('../public/dock.mjs');
  const headerHtml = dockHeaderMarkup({
    typeLabel: '文档',
    title: '示例文档',
    file: 'D:/proj/doc.md',
    relFile: 'doc.md',
    checkProject: 'p1',
    checkPath: 'doc.md',
  });
  const companion = new Set(['data-project']);
  const attrs = [...new Set([...headerHtml.matchAll(/data-([a-z-]+)=/g)].map(match => 'data-' + match[1]))]
    .filter(attr => !companion.has(attr));
  assert.ok(attrs.includes('data-dock-reveal'), 'the header sample carries the reveal action');
  for (const attr of attrs) {
    assert.ok(selectorLine.includes('[' + attr + ']'), 'the delegation selector must catch ' + attr);
  }
  assert.ok(appSource.includes('} else if (data.dockReveal) {'), 'the reveal branch handles the click');
  assert.ok(appSource.includes('await desktop.revealFile(data.dockReveal)'), 'the branch calls the desktop reveal bridge');
});

test('triageView and knowledgeView reflect resolvedDirs and remove hardcoded .agentic-dev/ hints', () => {
  const withResolved = makeProject([], {
    inbox: [{ title: '想法一', path: 'inbox/a.md', mtime: 1000 }],
    bugs: [{ title: '缺陷一', path: 'docs/bugs/b.md', status: 'open', mtime: 1000 }],
    resolvedDirs: { inbox: 'inbox', bugs: 'docs/bugs', knowledge: ['docs/research', 'research'] },
    knowledge: { tickets: [], knowledgeCount: 0, logCount: 0 },
  });

  const triageResolved = projectPage(withResolved, 'feat-1', { mode: 'triage' });
  assert.ok(triageResolved.includes('尚未定稿为规格的待定想法（inbox/）'));
  assert.ok(triageResolved.includes('缺陷追踪与验证记录（docs/bugs/）'));
  assert.ok(!triageResolved.includes('.agentic-dev/'));

  const withoutResolved = makeProject([], {
    inbox: [{ title: '想法二', path: 'inbox/b.md', mtime: 1000 }],
    bugs: [{ title: '缺陷二', path: 'bugs/c.md', status: 'open', mtime: 1000 }],
    knowledge: { tickets: [], knowledgeCount: 0, logCount: 0 },
  });
  const triageGeneric = projectPage(withoutResolved, 'feat-1', { mode: 'triage' });
  assert.ok(triageGeneric.includes('支持自动探测常见目录'));
  assert.ok(!triageGeneric.includes('.agentic-dev/'));

  const emptyKnowledgeResolved = knowledgeView(withResolved, {
    knowledge: { status: 'ready', files: [], dirs: ['docs/research', 'research'], truncated: false, error: '' },
  });
  assert.ok(emptyKnowledgeResolved.includes('docs/research/、research/'));
  assert.ok(!emptyKnowledgeResolved.includes('两个来源目录'));

  const customFiles = [
    { path: 'docs/research/a.md', title: '架构调研', type: 'research', tags: [], aliases: [], module: '', tier: '', lifecycle: '', created: '', updated: '2026-12-20', source: 'docs/research' },
    { path: '.agentic-dev/knowledge/b.md', title: '排查经验', type: 'knowledge', tags: [], aliases: [], module: '', tier: '', lifecycle: '', created: '', updated: '2026-12-19', source: 'knowledge' },
  ];
  const customHtml = knowledgeView(withResolved, {
    knowledge: { status: 'ready', files: customFiles, dirs: ['docs/research'], truncated: false, error: '' },
    knowledgeSource: 'docs/research',
  });
  assert.ok(customHtml.includes('data-knowledge-source="knowledge"'));
  assert.ok(customHtml.includes('知识文档 <span class="chip-count">1</span>'));
  assert.ok(customHtml.includes('data-knowledge-source="docs/research" aria-pressed="true">docs/research <span class="chip-count">1</span>'));
  assert.ok(customHtml.includes('架构调研'));
  assert.ok(!customHtml.includes('排查经验'), 'custom source chip filters to matching source');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(customHtml), false, 'strict CSP holds');
});

// ── English locale rendering and live language switching ────────────────

const EN_GLOSSARY_FILES = [{
  path: 'GLOSSARY.md', name: 'Glossary', recognized: true, categories: ['Circulation'],
  terms: [
    { term: 'Copy', definition: 'A physical or digital item available for checkout.', aliases: ['Item'], category: 'Circulation' },
    { term: 'Hold', definition: 'A copy kept aside for one reader.', aliases: ['Freeze'], category: '' },
  ],
}];
const EN_KNOWLEDGE_FILES = [
  { path: 'docs/knowledge/a.md', title: 'Closure day policy', type: 'knowledge', tags: [], aliases: ['Holiday rule'], module: '', tier: '', lifecycle: 'current', created: '2026-11-16', updated: '2026-11-16', source: 'knowledge' },
  { path: 'docs/knowledge/b.md', title: 'Queue dedup notes', type: '', tags: [], aliases: [], module: '', tier: '', lifecycle: '', created: '', updated: '', source: 'knowledge' },
  { path: 'docs/logs/c.md', title: 'Reminder channel study', type: 'research', tags: [], aliases: ['Channel Study'], module: '', tier: '', lifecycle: 'current', created: '2026-11-21', updated: '2026-11-21', source: 'logs' },
  { path: 'docs/logs/d.md', title: 'Reconciliation dry run', type: '', tags: [], aliases: [], module: '', tier: '', lifecycle: '', created: '', updated: '', source: 'logs' },
];
const makeEnglishProject = (issues = [], extra = {}) => {
  const project = makeProject(issues, {
    name: 'Demo Library',
    inbox: [{ title: 'Idea backlog', path: '.agentic-dev/inbox/idea.md', mtime: 1000 }],
    bugs: [{ title: 'Crash on save', path: 'bugs/crash.md', status: 'fixing', mtime: 1700000000000 }],
    glossaryFiles: EN_GLOSSARY_FILES,
    knowledge: {
      tickets: [makeIssue({ id: '9', name: 'Study reminder timing', path: '.scratch/feat/issues/09-study.md', kind: 'exploration', type: 'research' })],
      knowledgeCount: 2,
      logCount: 2,
    },
    ...extra,
  });
  project.features[0].name = 'Core circulation';
  return project;
};

test('English mode renders the overview hero, metrics, tracked lists, project cards, and attention summary', () => {
  setLocale('en');
  const project = makeEnglishProject([
    makeIssue({ id: '1', name: 'Startable ticket' }),
    makeIssue({ id: '2', name: 'Blocked ticket', waiting: ['1'], blockerIds: ['1'], actionable: false }),
    makeIssue({ id: '3', name: 'Decision ticket', decision: true, actionable: false }),
    makeIssue({ id: '4', name: 'Human acceptance ticket', requiresHumanAcceptance: true }),
  ]);
  const closed = renderOverview({ projects: [project] });
  assert.ok(closed.includes('1 registered project'));
  assert.ok(closed.includes('<h1>Development <span>overview</span></h1>'));
  assert.ok(closed.includes('<small>Registered projects</small><strong>1</strong>'));
  assert.ok(closed.includes('<small>Actionable tickets</small><strong>2</strong>'));
  assert.ok(closed.includes('<small>Waiting on blockers</small><strong>1</strong>'));
  assert.ok(closed.includes('<small>Check dependencies</small><strong>0</strong>'));
  assert.ok(closed.includes('<small>Needs human attention</small><strong>1</strong>'));
  assert.ok(closed.includes('1 item needs human attention; open &quot;Needs human attention&quot; above'));
  assert.ok(closed.includes('2 ready'));
  assert.ok(closed.includes('1 blocked or to check'));
  assert.ok(!/[\u4e00-\u9fff]/.test(closed), 'populated overview chrome contains no Chinese UI copy');

  const open = renderOverview({ projects: [project], actionableOpen: true, waitingOpen: true, humanOpen: true });
  assert.ok(open.includes('<h2>Actionable tickets</h2>'));
  assert.ok(open.includes('All prerequisites met; ready to start'));
  assert.ok(open.includes('Waiting on prerequisite #1 &quot;Startable ticket&quot; (currently Ready to start)'));
  assert.ok(open.includes('Source record awaits a decision'));
  assert.ok(open.includes('Needs human acceptance'));

  const filtered = renderOverview({ projects: [project], actionableOpen: true, autoAcceptanceOnly: true });
  assert.ok(filtered.includes('Only auto-acceptable'));
  assert.ok(!filtered.includes('Human acceptance ticket'), 'auto-acceptance filter hides tickets requiring human acceptance');

  setLocale('zh-CN');
  const zh = renderOverview({ projects: [project] });
  assert.ok(zh.includes('<h1>开发进展<span>总览</span></h1>'));
  assert.ok(zh.includes('<small>可开工票据</small><strong>2</strong>'));
});

test('English mode renders the empty-state onboarding with document conventions and actions', () => {
  setLocale('en');
  const html = renderOverview({ projects: [] });
  assert.ok(html.includes('aria-label="Getting started"'));
  assert.ok(html.includes('Turn project docs into a browsable workbench'));
  assert.ok(html.includes('>Register local project</button>'));
  assert.ok(html.includes('>Load sample project</button>'));
  assert.ok(html.includes('.scratch/*/spec.md'));
  assert.ok(html.includes('Recognized Markdown conventions'));
  assert.ok(!/[\u4e00-\u9fff]/.test(html));
});

test('English mode renders project tabs, filter chips, graph controls, spec summary, and cross-type dependencies', () => {
  setLocale('en');
  const project = makeEnglishProject([
    makeIssue({ id: '1', name: 'Impl ticket', blockerIds: ['2'] }),
    makeIssue({ id: '2', name: 'Research ticket', kind: 'exploration', type: 'research' }),
  ]);
  project.features[0].spec = { path: '.scratch/feat-1/spec.md', name: 'Spec', summary: 'Deliver the flow', created: '2026-12-01', sections: [{ id: 'stories', label: 'User stories', count: 2, html: '<p>Story</p>' }] };
  project.features[0].map = { path: '.scratch/feat-1/map.md', name: 'Map' };
  project.features[0].mapSections = [{ title: 'Goal', html: '<p>Ship it</p>' }];

  const tickets = projectPage(project, 'feat-1', { mode: 'tickets' });
  for (const tab of ['>Map</button>', '>Tickets</button>', '>Graph</button>', '>Inbox &amp; bugs</button>', '>Glossary</button>', '>Knowledge</button>', '>Docs</button>']) {
    assert.ok(tickets.includes(tab), 'missing English tab ' + tab);
  }
  assert.ok(tickets.includes('>View spec ↗</button>'));
  assert.ok(tickets.includes('>Manage registration</button>') && tickets.includes('>Project settings</button>'));
  assert.ok(!tickets.includes('data-mode="progress"'));
  assert.ok(tickets.includes('Spec summary'));
  assert.ok(tickets.includes('Created 2026-12-01'));
  assert.ok(tickets.includes('Background research <span class="chip-count">1</span>'));
  assert.ok(tickets.includes('From Exploration · Research'));
  assert.ok(!/[\u4e00-\u9fff]/.test(tickets), 'tickets view chrome has no hardcoded Chinese');

  const graph = projectPage(project, 'feat-1', { mode: 'graph' });
  assert.ok(graph.includes('Implementation dependencies'));
  assert.ok(graph.includes('Exploration dependencies'));
  assert.ok(graph.includes('Cross-type prerequisites (1)'));
  assert.ok(graph.includes('Start &amp; external prerequisites'));
  assert.ok(graph.includes('aria-label="Canvas zoom"'));
  assert.ok(graph.includes('aria-label="Expand graph fullscreen"'));
  assert.ok(!/[\u4e00-\u9fff]/.test(graph));

  const triage = projectPage(project, 'feat-1', { mode: 'triage' });
  assert.ok(triage.includes('>Inbox</h2>'));
  assert.ok(triage.includes('>Bugs</h2>'));
  assert.ok(triage.includes('Fixing'));
  assert.ok(triage.includes('Copy check prompt ↗'));
  assert.ok(!/[\u4e00-\u9fff]/.test(triage));

  const map = projectPage(project, 'feat-1', { mode: 'map' });
  assert.ok(map.includes('<h2>Goal</h2>'));
  assert.ok(map.includes('<h2>Next to explore</h2>'));
  assert.ok(map.includes('>Open map source ↗</button>'));
  assert.ok(!/[\u4e00-\u9fff]/.test(map));
});

test('English mode renders glossary and knowledge facets with locale-neutral untagged filtering', () => {
  setLocale('en');
  const project = makeEnglishProject();

  const glossary = glossaryView(project, {});
  assert.ok(glossary.includes('<h2>Glossary</h2>'));
  assert.ok(glossary.includes('placeholder="Search term, definition, or alias"'));
  assert.ok(glossary.includes('Avoid: '));
  assert.ok(!/[\u4e00-\u9fff]/.test(glossary));

  const knowledge = knowledgeView(project, { knowledge: knowledgeReady(EN_KNOWLEDGE_FILES) });
  assert.ok(knowledge.includes('<h2>Knowledge &amp; research</h2>'));
  assert.ok(knowledge.includes('Knowledge docs <span class="chip-count">2</span>'));
  assert.ok(knowledge.includes('Deep logs <span class="chip-count">2</span>'));
  assert.ok(knowledge.includes('data-knowledge-type="untagged" aria-pressed="false">Untagged <span class="chip-count">2</span></button>'));
  assert.ok(knowledge.includes('Showing 4 / 4 documents'));
  assert.ok(!/[\u4e00-\u9fff]/.test(knowledge));

  const untaggedOnly = knowledgeView(project, { knowledge: knowledgeReady(EN_KNOWLEDGE_FILES), knowledgeType: 'untagged' });
  assert.deepEqual(knowledgeDocTitles(untaggedOnly), ['Queue dedup notes', 'Reconciliation dry run']);
  assert.ok(untaggedOnly.includes('Showing 2 / 4 documents'));

  // English UI never translates user-authored Chinese Markdown records.
  const zhData = knowledgeView(makeKnowledgeProject(), { knowledge: knowledgeReady() });
  assert.ok(zhData.includes('闭馆日顺延规则核对要点'));
  assert.ok(zhData.includes('调研逾期提醒的触发时机'));
  assert.ok(zhData.includes('>Untagged <span class="chip-count">2</span>'));
});

test('English mode renders feature option groups, handoff age buckets, registration forms, config dock, and check prompts', () => {
  setLocale('en');
  const project = makeProject([
    makeIssue({ id: '1', name: 'First ticket' }),
    makeIssue({ id: '2', name: 'Second ticket', complete: true, ready: false }),
  ]);
  const options = renderFeatureOptions([project.features[0]], 'feat-1');
  assert.ok(options.includes('<optgroup label="In progress (1)">'));
  assert.ok(options.includes('1/2'));
  assert.ok(options.includes('1 ready'));

  const now = new Date('2026-12-08T18:00:00').getTime();
  const at = text => new Date(text).getTime();
  assert.equal(handoffAgeLabel(at('2026-12-08T17:59:30'), now), 'Just now');
  assert.equal(handoffAgeLabel(at('2026-12-08T17:45:00'), now), '15m ago');
  assert.equal(handoffAgeLabel(at('2026-12-08T15:00:00'), now), '3h ago');
  assert.equal(handoffAgeLabel(at('2026-12-07T23:30:00'), now), 'Yesterday');
  assert.equal(handoffAgeLabel(at('2026-12-06T10:00:00'), now), '2d ago');
  assert.equal(handoffAgeLabel(at('2026-11-20T10:00:00'), now), 'Earlier');

  const row = handoffRow({ id: 'auto:a.md', file: 'C:/Temp/a.md', title: 'Handoff A', source: 'auto', exists: true, mtimeMs: Date.now() });
  assert.ok(row.includes('<span class="badge green">Just now</span>'));
  assert.ok(row.includes('>Copy path</button>'));
  assert.ok(row.includes('>Delete file</button>'));

  const form = registrationFormMarkup('project', null, { isDesktop: true });
  assert.ok(form.includes('Project name'));
  assert.ok(form.includes('Local folder'));
  assert.ok(!form.includes('Advanced folder mapping') && !form.includes('Inbox folder'));
  assert.ok(form.includes('>Browse…</button>'));
  assert.ok(form.includes('>Save</button>'));
  assert.ok(form.includes('>Cancel</button>'));
  assert.ok(!/[\u4e00-\u9fff]/.test(form));

  const enSettings = registrationFormMarkup('project-settings', { id: 'p1', name: 'Demo Project', root: 'D:/p1', trackerRoots: ['.scratch'], allowedLinks: ['docs'] }, { isDesktop: true });
  assert.ok(enSettings.includes('>Cancel</button>') && enSettings.includes('>Save settings</button>'));
  assert.ok(!/[\u4e00-\u9fff]/.test(enSettings));
  const enGlobal = globalSettingsFormMarkup(['.scratch']);
  assert.ok(enGlobal.includes('Global default scan directories') && enGlobal.includes('>Cancel</button>'));
  assert.ok(!/[\u4e00-\u9fff]/.test(enGlobal));

  const issuePrompt = buildCheckPrompt(project, '.scratch/demo/issues/01-default.md');
  assert.ok(issuePrompt.startsWith('Please check "First ticket" in "测试项目".\nProject: D:/Demo/proj-1\nTicket: .scratch/demo/issues/01-default.md'));
  assert.ok(issuePrompt.includes('Prerequisites: Not listed'));

  const bugProject = makeProject([], { bugs: [{ title: 'Crash', path: 'bugs/a.md', status: 'open' }], inbox: [{ title: 'Idea', path: 'inbox/a.md' }] });
  assert.ok(buildCheckPrompt(bugProject, 'bugs/a.md').includes('Please check bug "Crash" in "测试项目".'));
  assert.ok(buildCheckPrompt(bugProject, 'inbox/a.md').includes('Please check inbox entry "Idea" in "测试项目".'));

  const configProject = {
    id: 'proj-1',
    name: 'Demo',
    root: 'D:/Demo',
    configCheck: {
      summary: { ok: 1, info: 1, error: 1 },
      groups: [{ id: 'triage', label: 'Status mapping', items: [
        { level: 'error', message: 'Missing role mapping', files: ['docs/agents/triage-labels.md'] },
        { level: 'ok', message: 'All good', files: [] },
      ] }],
    },
  };
  const dockHtml = configDockMarkup({ project: configProject });
  assert.ok(dockHtml.includes('Config check'));
  assert.ok(dockHtml.includes('Errors 1'));
  assert.ok(dockHtml.includes('Copy repair prompt'));
  assert.ok(configDockMarkup({ project: null }).includes('Project registration not found; refresh and try again.'));
});

test('English mode renders decision board and skills page chrome while keeping upstream data untouched', () => {
  setLocale('en');
  const decisions = decisionPage({ projects: [{
    id: 'p1',
    name: 'Alpha',
    features: [],
    adrs: [{ path: 'docs/adr/2026-12-01-choice.md', name: 'ADR-0001 Choice', mtime: 1000 }],
  }] });
  assert.ok(decisions.includes('<h1>Decisions</h1>'));
  assert.ok(decisions.includes('Filter projects'));
  assert.ok(decisions.includes('All projects (1)'));
  assert.ok(decisions.includes('Decisions for Alpha'));
  assert.ok(decisions.includes('Decided 2026-12-01'));
  assert.ok(decisions.includes('>Open original ↗</button>'));

  const skills = skillPage({ projects: [], skills: [], handoffs: [], skillsTab: 'map' });
  assert.ok(skills.includes('<h1>Skills</h1>'));
  assert.ok(skills.includes('>Copy maintenance prompt</button>'));
  assert.ok(skills.includes('aria-label="Skills views"'));
  assert.ok(skills.includes('>Capability map</button>'));
  assert.ok(skills.includes('>Installed</button>'));
  assert.ok(skills.includes('Total skill nodes'));
  assert.ok(skills.includes('Product roadmap'));
});

test('ISSUE_FILTERS resolves labels live across locale switches without changing predicates or ids', () => {
  setLocale('zh-CN');
  const zhLabels = ISSUE_FILTERS.map(([id, label]) => [id, label]);
  assert.deepEqual(zhLabels.map(([, label]) => label), ['全部', '未完成', '可开工', '可后台调研', '有阻塞/待核对', '待处理']);

  setLocale('en');
  const enLabels = ISSUE_FILTERS.map(([id, label]) => [id, label]);
  assert.deepEqual(enLabels.map(([id]) => id), zhLabels.map(([id]) => id));
  assert.deepEqual(enLabels.map(([, label]) => label), ['All', 'Incomplete', 'Ready', 'Background research', 'Blocked / to check', 'Needs attention']);

  const html = projectPage(makeProject([makeIssue()]), 'feat-1', { mode: 'tickets' });
  for (const [, label] of ISSUE_FILTERS) assert.ok(html.includes(label));
});

test('static skeleton binds every chrome label through data-i18n attributes and app refreshes dock and search on locale change', async () => {
  const html = await publicFile('index.html');
  assert.match(html, /<html lang="zh-CN"/);
  assert.match(html, /<title>Matt 工作台<\/title>/);
  for (const attr of ['data-i18n="app.title"', 'data-i18n="app.subtitle"', 'data-i18n="nav.projects"', 'data-i18n="app.readonlyNote"', 'data-i18n="topbar.search"', 'data-i18n="topbar.registerProject"', 'data-i18n="app.loading"']) {
    assert.ok(html.includes(attr), 'missing static binding ' + attr);
  }
  for (const attr of ['data-i18n-aria="nav.label"', 'data-i18n-aria="nav.projectsAria"', 'data-i18n-aria="topbar.searchAria"', 'data-i18n-title="topbar.searchTitle"', 'data-i18n-aria="topbar.refreshAria"', 'data-i18n-aria="common.dockLabel"', 'data-i18n-aria="common.searchDialogAria"']) {
    assert.ok(html.includes(attr), 'missing aria/title binding ' + attr);
  }

  const appSource = await publicFile('app.js');
  const chrome = appSource.slice(appSource.indexOf('function applyLocaleChrome()'), appSource.indexOf('function decisionPage('));
  for (const snippet of [
    'setLocale(state.locale)',
    'document.documentElement.lang = state.locale',
    'document.title = t(\'app.title\')',
    '[data-i18n]',
    '[data-i18n-aria]',
    '[data-i18n-title]',
    'nav.collapseSidebar',
    'nav.expandSidebar',
    'state.searchIndex = buildSearchIndex(state.projects, statuses)',
    'ensureSearchDialogShell()',
    'updateSearchResults()',
  ]) {
    assert.ok(chrome.includes(snippet), 'applyLocaleChrome must wire ' + snippet);
  }
  const langHandler = appSource.slice(appSource.indexOf("$('#lang')?.addEventListener('click'"), appSource.indexOf("$('#refresh').addEventListener('click'"));
  for (const call of ['applyLocaleChrome()', 'setTheme()', 'paint()', 'draw()']) {
    assert.ok(langHandler.includes(call), 'language toggle must invoke ' + call);
  }
  const dockKey = appSource.slice(appSource.indexOf('function currentDockKey()'), appSource.indexOf('function selectDetail('));
  assert.ok(dockKey.includes('state.locale'), 'dock render key must include locale so open details repaint on language switch');
});

test('English layout guards allow metric cards, sidebar footer, and row actions to shrink or wrap', async () => {
  const css = await publicFile('style.css');
  assert.match(css, /\.metric > div \{ min-width: 0; \}/);
  assert.match(css, /\.metric small \{[^}]*overflow-wrap: break-word;/);
  assert.match(css, /\.side-foot \{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\.row \.actions \{[^}]*max-width: 100%;/);
  // `.icon` is declared after `.lang-toggle`; the two-class selector must keep the language switch on one flex row.
  assert.match(css, /\.icon\.lang-toggle \{[^}]*display: inline-flex;[^}]*flex-wrap: nowrap;/);
});

test('the font stack leads with the system UI font and falls back through macOS and Windows CJK faces', async () => {
  const css = await publicFile('style.css');
  // system-ui resolves per platform (Segoe UI on Windows, SF on macOS, the distro default on Linux).
  assert.match(
    css,
    /--font: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;/,
  );
});

test('markdown code copy buttons and file reference styles are wired without inline styles', async () => {
  const appSource = await publicFile('app.js');
  assert.ok(appSource.includes('[data-copy-code]'), 'click delegation must select copy buttons');
  assert.ok(appSource.includes("target.closest('.code-block')?.querySelector('pre code')?.textContent"), 'copy reads the highlighted code text');
  assert.ok(appSource.includes("} else if (data.copyCode !== undefined) {"), 'copy button has its own branch');
  const branch = appSource.slice(appSource.indexOf("} else if (data.copyCode !== undefined) {"), appSource.indexOf('} else if (data.copy)'));
  assert.ok(branch.includes('event.preventDefault()'));
  assert.ok(branch.includes('await copy(code)'));

  const css = await publicFile('style.css');
  assert.match(css, /\.markdown code\.path-chip \{[^}]*cursor: default;[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.markdown a\.ref-link \{[^}]*text-decoration-style: dashed;/);
  assert.match(css, /\.code-block-bar \{[^}]*display: flex;/);
  assert.match(css, /:root\[data-theme="dark"\] \{[^}]*--hljs-keyword:/);
  assert.match(css, /:root\[data-theme="light"\] \{[^}]*--hljs-keyword:/);
  assert.equal(css.includes('.hljs-') && /\sstyle=/.test(css), false, 'highlight styling stays in CSS classes');
});

test('document outline rides the dock body top and anchor jumps keep the dock root fallback', async () => {
  const appSource = await publicFile('app.js');
  assert.match(
    appSource,
    /'<div class="dock-body markdown" data-preview-project="' \+ esc\(projectId\) \+ '">' \+ docTocMarkup\(result\.toc\) \+ result\.html/,
    'the outline is inserted inside the markdown body before the rendered content',
  );
  assert.match(
    appSource,
    /jump\(data\.anchor, target\.closest\('\.markdown'\) \|\| target\.closest\('#dock'\) \|\| main\)/,
    'anchor clicks fall back to the dock root before the middle column',
  );

  const css = await publicFile('style.css');
  assert.match(css, /\.markdown \.doc-toc \{[^}]*border-radius: 10px;/, 'outline box styling exists');
  assert.match(css, /\.markdown \.doc-toc-h3 \{ padding-inline-start: calc\(6px \+ \.85em\); \}/);
  assert.match(css, /\.markdown \.doc-toc-h4 \{ padding-inline-start: calc\(6px \+ 1\.7em\); \}/);
  assert.ok(!/\.doc-toc[^{]*\{[^}]*style=/.test(css), 'outline indentation never uses inline styles');
});

test('sidebar project ordering helpers move, top and sort without mutating inputs', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveProjectIds(ids, 'c', 'top'), ['c', 'a', 'b', 'd']);
  assert.deepEqual(moveProjectIds(ids, 'b', 'up'), ['b', 'a', 'c', 'd']);
  assert.deepEqual(moveProjectIds(ids, 'b', 'down'), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveProjectIds(ids, 'a', 'up'), ['a', 'b', 'c', 'd'], 'moving first item up is a no-op');
  assert.deepEqual(moveProjectIds(ids, 'd', 'down'), ['a', 'b', 'c', 'd'], 'moving last item down is a no-op');
  assert.deepEqual(moveProjectIds(ids, 'a', 'top'), ['a', 'b', 'c', 'd'], 'moving first item to top is a no-op');
  assert.deepEqual(moveProjectIds(ids, 'missing', 'top'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids, ['a', 'b', 'c', 'd'], 'input id array is not mutated');

  const projects = [
    { id: 'p10', name: '项目10' },
    { id: 'p2', name: '项目2' },
    { id: 'pBeta', name: 'Beta' },
    { id: 'pAlpha', name: 'alpha' },
  ];
  const order = orderProjectIds(projects, 'sort-name');
  assert.ok(order.indexOf('pAlpha') < order.indexOf('pBeta'), 'Latin names sort alphabetically case-insensitively');
  const numericPositions = [order.indexOf('p2'), order.indexOf('p10')];
  assert.ok(numericPositions[0] < numericPositions[1], 'numeric-aware collation places 项目2 before 项目10');
  assert.equal(new Set(order).size, projects.length, 'name sort keeps every project exactly once');
  assert.deepEqual(projects.map(p => p.id), ['p10', 'p2', 'pBeta', 'pAlpha'], 'projects array itself is not reordered by pure helper');
  assert.deepEqual(orderProjectIds(projects, 'top', 'pBeta'), ['pBeta', 'p10', 'p2', 'pAlpha']);
});

test('sidebar drop index maps pointer position to insertion slot among other rows', () => {
  assert.equal(computeTreeDropIndex([], 40), 0);
  const midpoints = [100, 150, 200];
  assert.equal(computeTreeDropIndex(midpoints, 50), 0, 'above first midpoint drops at start');
  assert.equal(computeTreeDropIndex(midpoints, 149), 1, 'between midpoints drops in between');
  assert.equal(computeTreeDropIndex(midpoints, 150), 2, 'exact midpoint boundary falls through to below');
  assert.equal(computeTreeDropIndex(midpoints, 260), 3, 'below last midpoint drops at end');
});

test('project tree markup renders handle outside link, stable per-project icon and safe escaping', () => {
  const previous = getLocale();
  try {
    setLocale('zh-CN');
    const projects = [
      { id: 'p1', name: '<b>甲</b>', root: 'D:/a', features: [] },
      { id: 'p2', name: '乙项目', root: 'D:/b', features: [] },
    ];
    const forward = projectTreeMarkup(projects, 'p2');
    const reversed = projectTreeMarkup([...projects].reverse(), 'p1');

    assert.ok(forward.indexOf('data-tree-item="p1"') < forward.indexOf('data-tree-item="p2"'), 'forward order follows input');
    assert.ok(reversed.indexOf('data-tree-item="p2"') < reversed.indexOf('data-tree-item="p1"'), 'reversed order follows input');
    assert.ok(!forward.includes('<b>甲</b>') && forward.includes('&lt;b&gt;甲&lt;/b&gt;'), 'project name is HTML-escaped');
    assert.ok(!forward.includes('style='), 'markup never emits inline styles for strict CSP');

    assert.equal((forward.match(/aria-current="page"/g) || []).length, 1, 'only current project is marked');
    assert.match(forward, /data-ctx-project-item="p2"[^>]*aria-current="page"/, 'aria-current matches requested project');

    const blocks = forward.match(/<div class="tree-item"[\s\S]*?<\/div>/g) || [];
    assert.equal(blocks.length, 2);
    for (const block of blocks) {
      assert.match(block, /<\/a><button type="button" class="tree-drag-handle" data-tree-drag-handle="[^"]+"/, 'drag button is a sibling after the link');
      const anchorInner = block.match(/<a\b[^>]*>([\s\S]*?)<\/a>/)?.[1] || '';
      assert.ok(!anchorInner.includes('<button'), 'interactive drag button never nests inside anchor');
      assert.match(block, /aria-label="[^"]+"/, 'drag handle has an accessible label');
    }

    const iconToneFor = (markup, id) => {
      const block = markup.match(new RegExp('<div class="tree-item" data-tree-item="' + id + '">[\s\S]*?</div>'));
      return block?.[0].match(/project-icon (color-\d) tiny/)?.[1];
    };
    assert.equal(iconToneFor(forward, 'p1'), iconToneFor(reversed, 'p1'), 'icon tone stays bound to project id across reorder');
    assert.equal(iconToneFor(forward, 'p2'), iconToneFor(reversed, 'p2'));

    setLocale('en');
    assert.ok(projectTreeMarkup(projects).includes('aria-label="Drag to reorder'), 'English handle label resolves from dictionary');
  } finally {
    setLocale(previous);
  }
});

test('generic overlay active slot renders on list cards and graph nodes without legacy in-progress special cases', async () => {
  const assessed = { difficulty: { stars: 3 }, risk: 'high', visibility: 'direct', checkpoint: 'none' };
  const project = makeProject([
    makeIssue({
      id: '1',
      name: '带只读图层的票',
      assessment: assessed,
      overlays: {
        focus: {
          active: { label: '本周重点', tone: 'info' },
          badges: [{ label: 'P0', tone: 'danger' }],
          tooltipLines: ['说明 <A> & "备注"'],
        },
        assessment: {
          badges: [{ label: '3 星', tone: 'neutral' }],
        },
      },
    }),
    makeIssue({
      id: '2',
      name: '原生未标注票',
      inProgress: { state: 'in-progress', note: '旧残留' },
    }),
  ]);
  project.overlayLayers = [
    { id: 'focus', label: '关注', defaultEnabled: true, kind: 'custom', source: 'project' },
    { id: 'assessment', label: '票据评估', defaultEnabled: true, kind: 'companion-readonly', source: 'builtin' },
  ];
  const cardOf = (html, id) => (html.match(/<article class="panel issue[^"]*"[^>]*>[\s\S]*?<\/article>/g) ?? [])
    .find(card => card.includes(' data-issue="' + id + '"')) ?? '';
  const leadOf = card => card.match(/<div class="card-top-lead">([\s\S]*?)<\/div><small>/)?.[1] ?? '';

  for (const mode of ['tickets', 'graph']) {
    const html = projectPage(project, 'feat-1', { mode });
    const marked = cardOf(html, '1');
    assert.match(marked, /^<article class="panel issue is-overlay-active overlay-active-info" data-issue="1"/, mode);
    assert.doesNotMatch(marked, /is-in-progress/, mode + ': no legacy in-progress class');
    assert.match(leadOf(marked), /<span class="badge overlay-active overlay-tone-info">本周重点<\/span>/, mode);
    assert.ok(marked.includes('说明 &lt;A&gt; &amp; &quot;备注&quot;'), mode);
    assert.doesNotMatch(cardOf(html, '2'), /is-overlay-active|is-in-progress|旧残留/, mode);

    const hiddenFocus = projectPage(project, 'feat-1', { mode, overlayPrefs: { focus: false } });
    assert.doesNotMatch(cardOf(hiddenFocus, '1'), /is-overlay-active|本周重点/, mode);
  }

  const overview = renderOverview({ projects: [project], actionableOpen: true, humanOpen: true });
  assert.doesNotMatch(overview, /badge in-progress/);
});

test('two-tier overlay menu stays visible when empty, labels user/project sources in both languages and renders safe onboarding guide', async () => {
  const {
    buildCustomOverlayAiPrompt,
    customOverlayGuideDialogMarkup,
    overlayBadgesMarkup,
    overlayMenuMarkup,
  } = await import('../public/overlays.mjs');

  const overflowHtml = overlayBadgesMarkup([
    { label: 'P0', tone: 'danger' },
    { label: '★★ 2 星', tone: 'neutral' },
    { label: '2h', tone: 'info' },
  ], 2);
  assert.match(overflowHtml, /class="badge overlay-badge overlay-overflow overlay-tone-neutral"[^>]*>\+2<\/span>/);

  setLocale('zh-CN');
  const emptyZh = overlayMenuMarkup([], {}, true);
  assert.match(emptyZh, /data-overlay-menu-toggle="true"/);
  assert.match(emptyZh, /data-overlay-custom-guide="true"/);
  assert.doesNotMatch(emptyZh, /data-overlay-manage-states/);
  assert.match(emptyZh, /尚未接入附加图层定义/);

  const menuZh = overlayMenuMarkup([
    { id: 'focus', label: '关注', defaultEnabled: true, source: 'user' },
    { id: 'sprint-plan', label: '迭代排期', defaultEnabled: true, source: 'project' },
  ], {}, true);
  assert.match(menuZh, /用户级/);
  assert.match(menuZh, /项目级/);
  assert.doesNotMatch(menuZh, /data-overlay-manage-states/);

  setLocale('en');
  const menuEn = overlayMenuMarkup([
    { id: 'focus', label: 'Focus', defaultEnabled: true, source: 'user' },
    { id: 'sprint-plan', label: 'Sprint Plan', defaultEnabled: true, source: 'project' },
  ], {}, true);
  assert.match(menuEn, /User/);
  assert.match(menuEn, /Project/);
  assert.match(overlayMenuMarkup([], {}, true), /No overlay definitions loaded/);

  const guideDialog = customOverlayGuideDialogMarkup({
    project: { id: 'p1', name: 'Demo <script>' },
    diagnostics: [{ layerId: 'broken', tone: 'danger', text: 'bad <img>' }],
    locale: 'en',
  });
  const userPrompt = buildCustomOverlayAiPrompt({ projectName: 'Demo', targetMode: 'user', locale: 'en' });
  const projectPrompt = buildCustomOverlayAiPrompt({ projectName: 'Demo', targetMode: 'project', locale: 'en' });
  assert.ok(userPrompt.includes('~/.matt-deck/overlays/<layer-name>.json'));
  assert.ok(projectPrompt.includes('<projectRoot>/.matt-deck/overlays/<layer-name>.json'));
  assert.ok(projectPrompt.includes('.scratch/<feature>/issues/<NN>-<slug>.md'));
  assert.ok(guideDialog.includes('~/.matt-deck/overlays/'));
  assert.ok(guideDialog.includes('&lt;projectRoot&gt;/.matt-deck/overlays/'));
  assert.ok(guideDialog.includes('bad &lt;img&gt;'));
  assert.doesNotMatch(guideDialog, /data-open-local-overlays/);
  assert.doesNotMatch(emptyZh + menuZh + menuEn + guideDialog + overflowHtml, /\sstyle=|\son[a-z]+="/i);
  setLocale('zh-CN');
});
