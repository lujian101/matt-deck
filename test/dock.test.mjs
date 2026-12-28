import test from 'node:test';
import assert from 'node:assert/strict';
import { uiIcon } from '../public/icons.mjs';
import { buildAssessmentOverlay } from '../ticket-overlay-protocol.mjs';
import {
  dockInteractiveMarkup,
  dockOverlaySectionsMarkup,
} from '../public/dock.mjs';
import {
  BUG_FLOW,
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  DOCK_STORAGE_KEY,
  bugDetailMarkup,
  bugStatusMeta,
  clampDockWidth,
  configCheckDetailMarkup,
  configRepairPrompt,
  decodeDetailSegment,
  decisionBoardMarkup,
  decisionRecords,
  docTocMarkup,
  decisionTimeLabel,
  dockCollapsedMarkup,
  dockEmptyMarkup,
  dockHeaderMarkup,
  dockResizeHandleMarkup,
  dockTypeBadge,
  dockWidthLimit,
  encodeDetailSegment,
  groupDecisionsByProject,
  inboxDetailMarkup,
  inProgressBarMarkup,
  issueDetailMarkup,
  isRecordDetailType,
  matchesDetailSelection,
  readDockPrefs,
  readGraphCollapsed,
  resolveSearchTarget,
  skillDocDetailMarkup,
  skillNodeDetailMarkup,
  writeDockPrefs,
  writeGraphCollapsed,
  workStateSignature,
  WORK_NOTE_MAX_LENGTH,
} from '../public/dock.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';
import { TICKET_NOTE_MAX_LENGTH } from '../ticket-overlay.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

test('detail segment codec round-trips Chinese and slash paths', () => {
  const path = '文档/中文 路径/票 01.md';
  const encoded = encodeDetailSegment('doc', path);
  assert.equal(encoded, 'doc/' + encodeURIComponent(path));
  assert.ok(!encoded.slice(4).includes('/'), 'encoded path stays a single hash segment');
  assert.deepEqual(decodeDetailSegment('doc', encodeURIComponent(path)), { type: 'doc', path });

  const ascii = '.scratch/demo/issues/01-build.md';
  assert.deepEqual(decodeDetailSegment('doc', encodeURIComponent(ascii)), { type: 'doc', path: ascii });
});

test('decodeDetailSegment falls back to no selection for illegal segments', () => {
  assert.equal(decodeDetailSegment('bogus', 'a.md'), null, 'unknown detail type');
  assert.equal(decodeDetailSegment('doc', ''), null, 'empty path');
  assert.equal(decodeDetailSegment('doc', undefined), null, 'missing path');
  assert.equal(decodeDetailSegment(undefined, 'a.md'), null, 'missing type');
  assert.equal(decodeDetailSegment('doc', '%E4%B8'), null, 'malformed percent sequence');
  assert.equal(decodeDetailSegment('doc', '%'), null, 'lone percent sign');
});

test('encodeDetailSegment rejects unknown types and empty paths', () => {
  assert.equal(encodeDetailSegment('bogus', 'a.md'), '');
  assert.equal(encodeDetailSegment('doc', ''), '');
  assert.equal(encodeDetailSegment('doc', null), '');
});

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    dump: () => Object.fromEntries(map),
  };
}

test('clampDockWidth enforces the 320-1100 range and honors an optional viewport ceiling', () => {
  assert.equal(clampDockWidth(320), 320);
  assert.equal(clampDockWidth(560), 560);
  assert.equal(clampDockWidth(1100), DOCK_MAX_WIDTH);
  assert.equal(clampDockWidth(319), DOCK_MIN_WIDTH);
  assert.equal(clampDockWidth(1101), DOCK_MAX_WIDTH);
  assert.equal(clampDockWidth(0), DOCK_MIN_WIDTH);
  assert.equal(clampDockWidth(400.4), 400);
  assert.equal(clampDockWidth('480'), 480);
  assert.equal(clampDockWidth(NaN), DOCK_DEFAULT_WIDTH);
  assert.equal(clampDockWidth('wide'), DOCK_DEFAULT_WIDTH);
  assert.equal(clampDockWidth(undefined), DOCK_DEFAULT_WIDTH);
  assert.equal(clampDockWidth(Infinity), DOCK_DEFAULT_WIDTH);
  // An optional ceiling shapes rendering only: a valid ceiling clamps, while
  // an invalid or below-minimum ceiling falls back to the storage maximum so
  // the result never lands under the panel minimum.
  assert.equal(clampDockWidth(900, 800), 800);
  assert.equal(clampDockWidth(1200, 800), 800);
  assert.equal(clampDockWidth(900, 100), 900);
  assert.equal(clampDockWidth(900, NaN), 900);
  assert.equal(clampDockWidth(900, 'narrow'), 900);
});

test('dockWidthLimit caps the panel at what the viewport can spare for the main column', () => {
  // Reference values from the reading-experience ticket.
  assert.equal(dockWidthLimit(1200, 204), 576);
  assert.equal(dockWidthLimit(1440, 262), 758);
  assert.equal(dockWidthLimit(1920, 262), DOCK_MAX_WIDTH, 'wide windows reach the storage maximum');
  assert.equal(dockWidthLimit(881, 204), 377);
  assert.equal(dockWidthLimit(2560, 262), DOCK_MAX_WIDTH, 'never above the storage maximum');
  assert.equal(dockWidthLimit(1100, 204), 596);
  assert.equal(dockWidthLimit(1024, 204), 520);
  // The panel never drops below its minimum even when space runs out; a
  // non-finite viewport counts as a 1200px window and a negative sidebar
  // measures as absent.
  assert.equal(dockWidthLimit(500, 0), DOCK_MIN_WIDTH);
  assert.equal(dockWidthLimit(NaN, 204), 576);
  assert.equal(dockWidthLimit(1200, -50), 780);
});

test('readDockPrefs returns clamped prefs and falls back on corrupted storage', () => {
  const storage = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ width: 9999, collapsed: true }) });
  assert.deepEqual(readDockPrefs(storage), { width: DOCK_MAX_WIDTH, collapsed: true });
  assert.deepEqual(
    readDockPrefs(memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ width: 999, collapsed: true }) })),
    { width: 999, collapsed: true },
    'widths inside the 320-1100 storage range pass through unchanged',
  );

  const defaults = { width: DOCK_DEFAULT_WIDTH, collapsed: false };
  assert.deepEqual(readDockPrefs(memoryStorage()), defaults, 'missing key');
  assert.deepEqual(readDockPrefs(memoryStorage({ [DOCK_STORAGE_KEY]: 'not json' })), defaults, 'invalid JSON');
  assert.deepEqual(readDockPrefs(memoryStorage({ [DOCK_STORAGE_KEY]: '"text"' })), defaults, 'non-object JSON');
  assert.deepEqual(readDockPrefs(memoryStorage({ [DOCK_STORAGE_KEY]: '[1,2]' })), defaults, 'array JSON');
  assert.deepEqual(readDockPrefs(memoryStorage({ [DOCK_STORAGE_KEY]: '{"collapsed":"yes"}' })), defaults, 'non-boolean collapsed');
  assert.deepEqual(readDockPrefs(undefined), defaults, 'missing storage');
  assert.deepEqual(readDockPrefs({ getItem() { throw new Error('denied'); } }), defaults, 'storage throws');
});

test('writeDockPrefs merges patches, clamps width, and swallows storage failures', () => {
  const storage = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ width: 480, collapsed: false, graphCollapsed: true }) });
  const written = writeDockPrefs(storage, { collapsed: true });
  assert.deepEqual(written, { width: 480, collapsed: true, graphCollapsed: true }, 'patch merges over stored prefs');
  assert.deepEqual(JSON.parse(storage.dump()[DOCK_STORAGE_KEY]), { width: 480, collapsed: true, graphCollapsed: true });

  const clamped = writeDockPrefs(storage, { width: 2000 });
  assert.equal(clamped.width, DOCK_MAX_WIDTH);
  assert.equal(clamped.collapsed, true, 'unspecified fields keep stored values');

  const fresh = writeDockPrefs(memoryStorage(), { width: 100 });
  assert.deepEqual(fresh, { width: DOCK_MIN_WIDTH, collapsed: false });

  const failing = { getItem: () => null, setItem() { throw new Error('quota'); } };
  assert.deepEqual(writeDockPrefs(failing, { width: 500, collapsed: true }), { width: 500, collapsed: true }, 'write failure still returns prefs');
});

test('dependency-graph collapse memory stays independent from the global collapsed pref', () => {
  const storage = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ width: 480, collapsed: true, graphCollapsed: false }) });
  assert.equal(readGraphCollapsed(storage), false, 'starts expanded on the graph page');

  const written = writeGraphCollapsed(storage, true);
  assert.deepEqual(written, { width: 480, collapsed: true, graphCollapsed: true }, 'graph collapse flips alone');
  const stored = JSON.parse(storage.dump()[DOCK_STORAGE_KEY]);
  assert.equal(stored.width, 480, 'width survives graph-page collapse writes');
  assert.equal(stored.collapsed, true, 'global collapse survives graph-page collapse writes');
  assert.equal(readGraphCollapsed(storage), true);
  assert.equal(readDockPrefs(storage).collapsed, true, 'other views keep their own collapse state');

  writeGraphCollapsed(storage, false);
  assert.equal(readGraphCollapsed(storage), false);
  assert.equal(readDockPrefs(storage).collapsed, true, 'expanding the graph page leaves the global preference alone');

  const fresh = writeGraphCollapsed(memoryStorage(), true);
  assert.deepEqual(fresh, { width: DOCK_DEFAULT_WIDTH, collapsed: false, graphCollapsed: true }, 'fresh records start from the defaults');
});

test('readGraphCollapsed tolerates missing, malformed, and failing storage', () => {
  assert.equal(readGraphCollapsed(memoryStorage()), false, 'missing record');
  assert.equal(readGraphCollapsed(undefined), false, 'missing storage');
  for (const raw of ['not json', '"text"', '[1]', '{"graphCollapsed":"yes"}', '{"graphCollapsed":1}', '{"collapsed":true}']) {
    assert.equal(readGraphCollapsed(memoryStorage({ [DOCK_STORAGE_KEY]: raw })), false, raw);
  }
  assert.equal(readGraphCollapsed({ getItem() { throw new Error('denied'); } }), false, 'storage throws');
});

const CSP_VIOLATION = /style\s*=|\son[a-z]+\s*=/i;

test('dockHeaderMarkup renders badge, title, and the full action group under strict CSP', () => {
  const html = dockHeaderMarkup({
    typeLabel: '文档',
    tone: 'blue',
    title: '实施票 <script>alert(1)</script>',
    file: 'C:/Projects/matt-deck/.scratch/demo/issues/01.md',
    relFile: '.scratch/demo/issues/01.md',
  });
  assert.ok(html.includes('badge blue'), 'type badge with tone');
  assert.ok(html.includes('文档'), 'type label');
  assert.ok(html.includes('实施票 &lt;script&gt;'), 'title is escaped');
  assert.ok(!html.includes('<script>alert'), 'no raw HTML injection');
  for (const marker of ['data-dock-back', 'data-copy=".scratch/demo/issues/01.md"', 'data-copy="C:/Projects/matt-deck/.scratch/demo/issues/01.md"', 'data-dock-open="C:/Projects/matt-deck/.scratch/demo/issues/01.md"', 'data-dock-collapse', 'data-dock-clear']) {
    assert.ok(html.includes(marker), 'missing action: ' + marker);
  }
  assert.ok(html.includes('aria-label="复制相对路径"'));
  assert.ok(html.includes('aria-label="复制全局路径"'));
  assert.ok(html.includes('aria-label="复制相对路径" title="复制相对路径：.scratch/demo/issues/01.md">' + uiIcon('path-relative') + '</button>'));
  assert.ok(html.includes('aria-label="复制全局路径" title="复制全局路径：C:/Projects/matt-deck/.scratch/demo/issues/01.md">' + uiIcon('path-absolute') + '</button>'));
  // The path is readable in the panel itself, not only in tooltips.
  assert.ok(html.includes('class="dock-path"'), 'a visible path line sits under the title');
  assert.ok(html.includes('<span>.scratch/demo/issues/01.md</span>'), 'the path line shows the relative path in words');
  assert.ok(html.includes('data-copy="C:/Projects/matt-deck/.scratch/demo/issues/01.md" title="复制路径：C:/Projects/matt-deck/.scratch/demo/issues/01.md"'), 'one click on the path line copies the absolute path');
  assert.ok(html.includes('aria-label="打开原文"'));
  assert.ok(html.includes('aria-label="折叠面板"'));
  assert.ok(html.includes('aria-label="取消选中"'));
  assert.ok(html.includes('aria-label="返回列表"'));
  assert.equal(CSP_VIOLATION.test(html), false, 'no inline styles or handlers');
});

test('dockHeaderMarkup omits path actions when no file is available', () => {
  const html = dockHeaderMarkup({ typeLabel: '文档', title: '读取中' });
  assert.ok(!html.includes('data-copy'), 'no copy actions without a file');
  assert.ok(!html.includes('data-dock-open'), 'no open action without a file');
  assert.ok(html.includes('data-dock-clear'), 'clear selection stays available');
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('dock strip and resize handle markup stay minimal and CSP-clean', () => {
  const emptyHtml = dockEmptyMarkup();
  assert.ok(emptyHtml.includes('dock-strip'));
  assert.ok(emptyHtml.includes('选中条目查看详情'));
  assert.equal(CSP_VIOLATION.test(emptyHtml), false);

  const collapsedHtml = dockCollapsedMarkup();
  assert.ok(collapsedHtml.includes('data-dock-expand'), 'collapsed strip offers expand');
  assert.ok(collapsedHtml.includes('aria-label="展开详情面板"'));
  assert.equal(CSP_VIOLATION.test(collapsedHtml), false);

  const handleHtml = dockResizeHandleMarkup();
  assert.ok(handleHtml.includes('data-dock-resize'));
  assert.equal(CSP_VIOLATION.test(handleHtml), false);
});

test('dockHeaderMarkup appends the check-prompt action for ticket-like details', () => {
  const html = dockHeaderMarkup({
    typeLabel: '实施票',
    tone: 'green',
    title: '修复登录态重试',
    file: 'C:/Projects/matt-deck/.scratch/demo/issues/02-retry.md',
    relFile: '.scratch/demo/issues/02-retry.md',
    checkProject: 'proj-1',
    checkPath: '.scratch/demo/issues/02-retry.md',
  });
  assert.ok(html.includes('data-check=".scratch/demo/issues/02-retry.md"'), 'check action carries the record path');
  assert.ok(html.includes('data-project="proj-1"'), 'check action carries the project id');
  assert.ok(html.includes('aria-label="复制核对指令"'));
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('dockHeaderMarkup omits the check-prompt action without a check target', () => {
  const html = dockHeaderMarkup({ typeLabel: '文档', title: '原文', file: 'D:/x.md', relFile: 'x.md' });
  assert.ok(!html.includes('data-check'), 'no check action without check target');
  const half = dockHeaderMarkup({ typeLabel: '缺陷', title: '崩溃', checkPath: '.agentic-dev/bugs/b.md' });
  assert.ok(!half.includes('data-check'), 'check action requires both project and path');
});

test('dockTypeBadge maps detail types to badge labels and tones', () => {
  assert.deepEqual(dockTypeBadge('issue', { kind: 'implementation' }), { label: '实施票', tone: 'green' });
  assert.deepEqual(dockTypeBadge('issue', { kind: 'exploration' }), { label: '探索票', tone: 'green' });
  assert.deepEqual(dockTypeBadge('issue'), { label: '实施票', tone: 'green' });
  assert.deepEqual(dockTypeBadge('bug'), { label: '缺陷', tone: 'red' });
  assert.deepEqual(dockTypeBadge('inbox'), { label: '收件箱', tone: 'blue' });
  assert.deepEqual(dockTypeBadge('skill'), { label: '技能', tone: 'purple' });
  assert.deepEqual(dockTypeBadge('doc'), { label: '文档', tone: '' });
});

test('isRecordDetailType names the catalog-backed detail types', () => {
  assert.equal(isRecordDetailType('issue'), true);
  assert.equal(isRecordDetailType('bug'), true);
  assert.equal(isRecordDetailType('inbox'), true);
  assert.equal(isRecordDetailType('doc'), false);
  assert.equal(isRecordDetailType('skill'), false);
  assert.equal(isRecordDetailType('bogus'), false);
});

test('config check detail is a project-level selection that no list entry highlights', () => {
  const projectId = 'proj-1';
  assert.deepEqual(decodeDetailSegment('config', encodeURIComponent(projectId)), { type: 'config', path: projectId });
  assert.equal(encodeDetailSegment('config', projectId), 'config/proj-1');
  // Not a file-backed record: the dock renders it from the scan record.
  assert.equal(isRecordDetailType('config'), false);
  assert.deepEqual(dockTypeBadge('config'), { label: '配置体检', tone: 'cyan' });
  // Even an entry whose identity equals the project id never lights up.
  assert.equal(matchesDetailSelection({ type: 'config', path: projectId }, { ctxDoc: projectId, ctxProject: projectId }, projectId), false);
});

function makeConfigCheckProject() {
  return {
    id: 'proj-1',
    name: '测试项目',
    root: 'D:/Demo/proj-1',
    configCheck: {
      summary: { ok: 2, info: 2, error: 1 },
      configFiles: ['docs/agents/issue-tracker.md', 'docs/agents/triage-labels.md', 'docs/agents/domain.md'],
      groups: [
        {
          id: 'tracker',
          label: '任务跟踪',
          items: [{
            level: 'info',
            message: '任务跟踪配置声明的跟踪目录不存在：`docs/plan`',
            files: ['docs/agents/issue-tracker.md'],
          }],
        },
        {
          id: 'triage',
          label: '状态词',
          items: [{
            level: 'error',
            message: '状态词表未覆盖「待信息」角色，这些角色的本地状态词不会映射为规范状态',
            files: ['docs/agents/triage-labels.md'],
          }],
        },
        {
          id: 'domain',
          label: '领域文档',
          items: [{
            level: 'ok',
            message: '历史命名的语言文件均已登记职责',
            files: ['CONTEXT.md', 'docs/agents/domain.md'],
          }],
        },
        {
          id: 'override',
          label: '工作台侧覆盖',
          items: [
            { level: 'ok', message: '项目登记未手动指定跟踪目录，以配置文件的目录声明为准', files: [] },
            { level: 'info', message: '入口规范没有「Agent skills」段', files: ['AGENTS.md'] },
          ],
        },
      ],
    },
  };
}

test('configCheckDetailMarkup groups the report by aspect with level badges, counts and open-original entries', () => {
  const html = configCheckDetailMarkup({ project: makeConfigCheckProject() });

  // Every aspect is a section, in report order.
  const positions = ['任务跟踪', '状态词', '领域文档', '工作台侧覆盖'].map(label => html.indexOf('<h3>' + label + '</h3>'));
  assert.ok(positions.every(index => index !== -1), 'every aspect has a section');
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'aspects keep the report order');

  assert.match(html, /<span class="badge amber">提示<\/span><span class="config-item-message">任务跟踪配置声明的跟踪目录不存在：<code>docs\/plan<\/code><\/span>/);
  assert.match(html, /<span class="badge red">异常<\/span><span class="config-item-message">状态词表未覆盖「待信息」角色/);
  assert.match(html, /<span class="badge green">正常<\/span><span class="config-item-message">历史命名的语言文件均已登记职责/);
  for (const text of ['异常 1', '提示 2', '正常 2']) assert.ok(html.includes(text), 'summary count ' + text);

  // Related files open their original text inside the owning project; nothing else is selectable.
  assert.deepEqual([...html.matchAll(/data-doc="([^"]+)" data-project="([^"]+)"/g)].map(match => [match[1], match[2]]), [
    ['docs/agents/issue-tracker.md', 'proj-1'],
    ['docs/agents/triage-labels.md', 'proj-1'],
    ['CONTEXT.md', 'proj-1'],
    ['docs/agents/domain.md', 'proj-1'],
    ['AGENTS.md', 'proj-1'],
  ]);
  assert.ok(html.includes('打开原文'), 'file entries name the open-original action');
  assert.ok(html.includes('复制修复指令'), 'the repair prompt action sits in the report');
  assert.equal(CSP_VIOLATION.test(html), false);
  assert.equal(configCheckDetailMarkup({ project: { id: 'proj-1', name: '无报告' } }), '');
  assert.equal(configCheckDetailMarkup(), '');
});

test('configCheckDetailMarkup renders the one-click grant button only on blocked-mount error entries', () => {
  const project = {
    id: 'proj-9',
    name: '链接项目',
    root: 'D:/Demo/proj-9',
    configCheck: {
      summary: { ok: 0, info: 1, error: 2 },
      configFiles: [],
      groups: [
        {
          id: 'links',
          label: '目录链接',
          items: [
            {
              level: 'error',
              message: '目录链接 `docs` 指向项目外部目录（解析到 `E:/base/docs`），已被安全边界拦截且尚未授权；受影响配置/文档无法读取',
              files: ['docs/agents/issue-tracker.md', 'docs/agents/domain.md'],
              mount: 'docs',
            },
            { level: 'error', message: '普通异常条目没有挂载信息', files: ['AGENTS.md'] },
          ],
        },
        {
          id: 'override',
          label: '工作台侧覆盖',
          items: [
            { level: 'info', message: '带挂载字段的提示条目也不授权', files: ['AGENTS.md'], mount: 'ghost' },
            { level: 'error', message: '空挂载不渲染授权按钮', files: [], mount: '' },
          ],
        },
      ],
    },
  };
  const html = configCheckDetailMarkup({ project });

  // The blocked mount entry offers the grant action with the mount and project id.
  assert.match(html, /<button type="button" class="button" data-authorize-link="docs" data-project="proj-9">授权此目录链接<\/button>/);
  // Grant row, message and file buttons live in the same config item.
  const msgPos = html.indexOf('已被安全边界拦截');
  const itemStart = html.lastIndexOf('<li class="config-item">', msgPos);
  const itemHtml = html.slice(itemStart, html.indexOf('</li>', msgPos));
  assert.ok(itemHtml.includes('data-authorize-link="docs"'), 'the grant button shares the blocked-mount item');
  assert.ok(itemHtml.includes('data-doc="docs/agents/issue-tracker.md"'), 'the open-original file buttons stay next to the grant action');
  assert.ok(itemHtml.indexOf('config-item-line') < itemHtml.indexOf('data-authorize-link='), 'the grant row sits below the message line');

  // Only the one real blocked-mount entry grants: no mount, non-error level and
  // empty mount all render nothing.
  assert.equal((html.match(/data-authorize-link=/g) ?? []).length, 1, 'exactly one grant button renders');
  assert.ok(!html.includes('data-authorize-link="ghost"'), 'a non-error item with files never grants');
  assert.equal(CSP_VIOLATION.test(html), false);

  // Mount and project id values are escaped into the attributes.
  const quoted = {
    id: 'proj"7',
    name: '引号项目',
    root: 'D:/Demo/proj-7',
    configCheck: {
      summary: { ok: 0, info: 0, error: 1 },
      configFiles: [],
      groups: [{ id: 'links', label: '目录链接', items: [{ level: 'error', message: '拦截', files: [], mount: 'we"ird' }] }],
    },
  };
  const quotedHtml = configCheckDetailMarkup({ project: quoted });
  assert.ok(quotedHtml.includes('data-authorize-link="we&quot;ird" data-project="proj&quot;7"'), 'mount and project id are escaped');

  // English chrome for the same entry.
  setLocale('en');
  try {
    const enHtml = configCheckDetailMarkup({ project });
    assert.match(enHtml, /data-authorize-link="docs" data-project="proj-9">Authorize this directory link<\/button>/);
  } finally {
    setLocale('zh-CN');
  }

  // A report without a links group is byte-for-byte free of grant actions.
  const healthyHtml = configCheckDetailMarkup({ project: makeConfigCheckProject() });
  assert.ok(!healthyHtml.includes('data-authorize-link'), 'plain reports never render a grant button');
});

test('configRepairPrompt names the project, its root, the setup skill and every error and hint one by one', () => {
  const project = makeConfigCheckProject();
  const prompt = configRepairPrompt(project);

  assert.match(prompt, /项目「测试项目」/);
  assert.ok(prompt.includes(project.root), 'the project root is part of the prompt');
  assert.match(prompt, /运行 setup-matt-pocock-skills/);

  const lines = prompt.split('\n');
  const errorIndex = lines.findIndex(line => line.includes('状态词表未覆盖「待信息」角色'));
  const hintIndex = lines.findIndex(line => line.includes('跟踪目录不存在：`docs/plan`'));
  const entryIndex = lines.findIndex(line => line.includes('入口规范没有「Agent skills」段'));
  assert.ok(errorIndex !== -1 && hintIndex !== -1 && entryIndex !== -1, 'every error and hint is spelled out');
  assert.ok(errorIndex < hintIndex && hintIndex < entryIndex, 'errors come first, hints follow in report order');
  assert.match(lines[errorIndex], /^1\. /);
  assert.match(lines[hintIndex], /^2\. /);
  assert.match(lines[entryIndex], /^3\. /);
  assert.ok(lines[errorIndex].includes('状态词'), 'the line names its aspect');
  assert.ok(lines[hintIndex].includes('docs/agents/issue-tracker.md'), 'the line names its related file');
  assert.ok(!prompt.includes('均已登记职责'), 'normal results stay out of the prompt');

  // A healthy project still gets a prompt; it asks for a review and lists nothing to fix.
  const healthy = makeConfigCheckProject();
  healthy.configCheck.groups.forEach(group => { group.items = group.items.filter(entry => entry.level === 'ok'); });
  healthy.configCheck.summary = { ok: 2, info: 0, error: 0 };
  const healthyPrompt = configRepairPrompt(healthy);
  assert.match(healthyPrompt, /运行 setup-matt-pocock-skills/);
  assert.match(healthyPrompt, /全部正常/);
  assert.ok(!/\n\d+\. /.test(healthyPrompt), 'nothing to list when everything is normal');
});

function makeSearchProject() {
  return {
    id: 'proj-1',
    name: '测试项目',
    root: 'D:/Demo/proj-1',
    adrs: [{ name: '零构建前端', path: 'docs/adr/0001-zero-build.md', mtime: 100 }],
    other: [{ name: 'README', path: 'README.md', mtime: 200 }],
    inbox: [{ title: '待定想法', path: '.agentic-dev/inbox/idea.md', mtime: 300 }],
    bugs: [{ title: '登录崩溃', path: '.agentic-dev/bugs/BUG-01.md', mtime: 400, status: 'fixing' }],
    features: [
      {
        id: 'feat-1', name: '特性一', mtime: 600,
        spec: { path: '.scratch/feat-1/spec.md', name: '规格一', mtime: 590 },
        map: { path: '.scratch/feat-1/map.md', name: '地图一', mtime: 580 },
        issues: [],
      },
      {
        id: 'feat-2', name: '特性二', mtime: 500,
        spec: { path: '.scratch/feat-2/spec.md', name: '规格二', mtime: 490 },
        map: null,
        issues: [],
      },
    ],
  };
}

test('resolveSearchTarget maps every search kind to its target view and detail hash', () => {
  const projects = [makeSearchProject()];

  const featureTarget = resolveSearchTarget({ kind: 'feature', projectId: 'proj-1', featureId: 'feat-2' }, projects);
  assert.deepEqual(featureTarget, {
    view: 'project',
    hash: '#project/proj-1/feat-2',
    mode: '',
    featureKey: '',
    decisionFilter: '',
    detail: null,
  }, 'feature results keep a plain view jump');

  const projectTarget = resolveSearchTarget({ kind: 'project', projectId: 'proj-1', featureId: 'feat-1' }, projects);
  assert.equal(projectTarget.hash, '#project/proj-1/feat-1');
  assert.equal(projectTarget.detail, null, 'project results keep a plain view jump');

  const issuePath = '.scratch/feat-2/issues/01-retry.md';
  const issueTarget = resolveSearchTarget({ kind: 'issue', projectId: 'proj-1', featureId: 'feat-2', docPath: issuePath }, projects);
  assert.equal(issueTarget.view, 'project');
  assert.equal(issueTarget.hash, '#project/proj-1/feat-2/issue/' + encodeURIComponent(issuePath));
  assert.equal(issueTarget.mode, 'tickets');
  assert.equal(issueTarget.featureKey, 'proj-1/feat-2');
  assert.deepEqual(issueTarget.detail, { type: 'issue', path: issuePath });

  const docPath = '.scratch/feat-2/spec.md';
  const docTarget = resolveSearchTarget({ kind: 'doc', projectId: 'proj-1', featureId: 'feat-2', docPath }, projects);
  assert.equal(docTarget.hash, '#project/proj-1/feat-2/doc/' + encodeURIComponent(docPath));
  assert.equal(docTarget.mode, 'docs');
  assert.equal(docTarget.featureKey, 'proj-1/feat-2');
  assert.deepEqual(docTarget.detail, { type: 'doc', path: docPath });

  const projectDoc = resolveSearchTarget({ kind: 'doc', projectId: 'proj-1', featureId: null, docPath: 'README.md' }, projects);
  assert.equal(projectDoc.hash, '#project/proj-1/feat-1/doc/README.md', 'feature-less docs open on the current feature');
  assert.equal(projectDoc.mode, 'docs');
  assert.equal(projectDoc.featureKey, 'proj-1/feat-1');

  const bugPath = '.agentic-dev/bugs/BUG-01.md';
  const bugTarget = resolveSearchTarget({ kind: 'bug', projectId: 'proj-1', featureId: null, docPath: bugPath }, projects);
  assert.equal(bugTarget.hash, '#project/proj-1//bug/' + encodeURIComponent(bugPath), 'triage details keep the feature segment empty');
  assert.equal(bugTarget.mode, 'triage');
  assert.equal(bugTarget.featureKey, 'proj-1/feat-1');
  assert.deepEqual(bugTarget.detail, { type: 'bug', path: bugPath });

  const inboxPath = '.agentic-dev/inbox/idea.md';
  const inboxTarget = resolveSearchTarget({ kind: 'inbox', projectId: 'proj-1', featureId: null, docPath: inboxPath }, projects);
  assert.equal(inboxTarget.hash, '#project/proj-1//inbox/' + encodeURIComponent(inboxPath));
  assert.equal(inboxTarget.mode, 'triage');
  assert.deepEqual(inboxTarget.detail, { type: 'inbox', path: inboxPath });

  const adrPath = 'docs/adr/0001-zero-build.md';
  const adrTarget = resolveSearchTarget({ kind: 'adr', projectId: 'proj-1', featureId: null, docPath: adrPath }, projects);
  assert.equal(adrTarget.view, 'decisions');
  assert.equal(adrTarget.hash, '#decisions/proj-1//doc/' + encodeURIComponent(adrPath));
  assert.equal(adrTarget.decisionFilter, 'proj-1', 'the owning section filter opens with the decision');
  assert.equal(adrTarget.mode, '');
  assert.deepEqual(adrTarget.detail, { type: 'doc', path: adrPath });
});

test('resolveSearchTarget encodes slash paths and feature ids into single segments', () => {
  const projects = [{
    ...makeSearchProject(),
    features: [{ id: 'docs/plan/milestone-1', name: '里程碑一', mtime: 100, spec: null, map: null, issues: [] }],
  }];
  const featureTarget = resolveSearchTarget({ kind: 'feature', projectId: 'proj-1', featureId: 'docs/plan/milestone-1' }, projects);
  assert.equal(featureTarget.hash, '#project/proj-1/docs%2Fplan%2Fmilestone-1');

  const path = '文档/中文 路径/票 01.md';
  const target = resolveSearchTarget({ kind: 'doc', projectId: 'proj-1', featureId: 'docs/plan/milestone-1', docPath: path }, projects);
  assert.ok(target.hash.includes(encodeDetailSegment('doc', path)), 'detail segment round-trips');
  assert.ok(!target.hash.includes('/文档/'), 'the doc path stays inside one hash segment');

  assert.equal(resolveSearchTarget(null), null);
  assert.equal(resolveSearchTarget({ kind: 'bogus', projectId: 'proj-1', docPath: 'README.md' }, projects), null, 'unknown kinds do not navigate');
  assert.equal(resolveSearchTarget({ kind: 'issue', projectId: '', docPath: 'a.md' }), null, 'records need a project');
  assert.equal(resolveSearchTarget({ kind: 'issue', projectId: 'proj-1', docPath: '' }), null, 'records need a path');
  assert.equal(resolveSearchTarget({ kind: 'feature', projectId: 'proj-1' }), null, 'features need a feature id');
  assert.equal(
    resolveSearchTarget({ kind: 'bug', projectId: 'ghost', docPath: '.agentic-dev/bugs/a.md' }, []).featureKey,
    'ghost/',
    'an unknown project still opens its project view',
  );
});

test('matchesDetailSelection pairs the dock detail with its middle-column entry', () => {
  const issue = { type: 'issue', path: '.scratch/demo/issues/01.md' };
  assert.equal(matchesDetailSelection(issue, { ctxDoc: '.scratch/demo/issues/01.md', ctxProject: 'proj-1' }, 'proj-1'), true);
  assert.equal(matchesDetailSelection(issue, { ctxDoc: '.scratch/demo/issues/01.md', ctxProject: 'proj-2' }, 'proj-1'), false, 'same path in another project stays unhighlighted');
  assert.equal(matchesDetailSelection(issue, { ctxDoc: '.scratch/demo/issues/02.md', ctxProject: 'proj-1' }, 'proj-1'), false);
  assert.equal(matchesDetailSelection(issue, { ctxDoc: '.scratch/demo/issues/01.md' }, 'proj-1'), true, 'path-only entries still match');
  assert.equal(matchesDetailSelection({ type: 'doc', path: 'README.md' }, { ctxDoc: 'README.md', ctxProject: 'proj-1' }, 'proj-1'), true);
  assert.equal(matchesDetailSelection({ type: 'skill', path: 'to-spec' }, { ctxDoc: 'to-spec' }, ''), false, 'skills have no list entry');
  assert.equal(matchesDetailSelection(null, { ctxDoc: 'README.md' }, 'proj-1'), false);
  assert.equal(matchesDetailSelection({ type: 'doc', path: '' }, { ctxDoc: '' }, 'proj-1'), false);
});

function makeIssue(overrides = {}) {
  return {
    id: '2',
    name: '修复登录态重试',
    path: '.scratch/demo/issues/02-retry.md',
    mtime: 1700000000000,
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
    criteria: { checked: 1, total: 3 },
    ...overrides,
  };
}

test('ticket detail renders declarative overlay sections as plain text and keeps formal acceptance intact', () => {
  const rawAssessment = {
    difficulty: {
      dimensions: { scope: 2, logic: 1, uncertainty: 0, compatibility: 1, verification: 2 },
      score: 6, stars: 4, rationale: 'Two moving pieces <b>with tests</b>',
    },
    risk: 'critical', riskReason: 'Possible loss on retry',
    visibility: 'developer', independentDelivery: true, checkpoint: 'recommended',
    capabilities: ['Storage <svg onload="bad()">', 'UI'],
    outcome: 'A retry works [link](javascript:bad())',
    manualChecks: ['Run `npm test`', '<button data-accept-ticket>fake</button>'],
  };
  const featureAssessment = { status: 'valid', assessedAt: '2026-12-22T10:15:00Z' };
  const issue = makeIssue({
    sourceRevision: 'abc', acceptance: true,
    assessment: rawAssessment,
    overlays: {
      assessment: buildAssessmentOverlay({ kind: 'implementation', assessment: rawAssessment }, featureAssessment, 'zh-CN'),
    },
  });
  const browser = issueDetailMarkup({ issue });
  assert.match(browser, /class="dock-overlay-section" data-overlay-layer="assessment"/);
  assert.match(browser, /<h3>实施票评估<\/h3>/);
  for (const label of ['范围', '逻辑', '不确定性', '兼容性', '验证复杂度', '总分', '4 星', '严重风险', '开发工具验证', '可独立交付', '建议暂停', 'Possible loss on retry', 'Two moving pieces &lt;b&gt;with tests&lt;/b&gt;', 'Run `npm test`', 'Storage &lt;svg', 'A retry works [link](javascript:bad())', '&lt;button data-accept-ticket&gt;fake&lt;/button&gt;']) {
    assert.ok(browser.includes(label), `missing detail label ${label}`);
  }
  assert.match(browser, /2026-12-22 10:15/);
  assert.doesNotMatch(browser, /<button|<svg|<a href|<[^>]*\s(?:style|on[a-z]+)\s*=/i);
  const desktop = issueDetailMarkup({ issue, canAccept: true });
  assert.match(desktop, /class="dock-acceptance-editor"/);
  assert.match(desktop, /data-accept-action="accept"/);
  assert.match(desktop, /class="dock-overlay-section"/);
});

test('generic dock overlay renderer toggles read-only sections and interactive bar per layer without touching native controls', () => {
  const issue = makeIssue({
    sourceRevision: 'abc',
    inProgress: { state: 'in-progress', note: '联调 <note>', updatedAt: '2026-12-26T04:00:00Z', source: 'manual' },
    overlays: {
      'in-progress': {
        dockInteractive: { kind: 'in-progress', active: true, label: '开发中', tone: 'accent', note: '联调 <note>', updatedAt: '2026-12-26T04:00:00Z', maxLength: 200 },
      },
      'custom-layer': {
        dockSections: [{
          title: '自定义区块 <title>',
          notice: { text: '提示信息 <warn>', tone: 'warn' },
          kv: [{ label: '状态', value: '良好', tone: 'info' }],
          list: ['步骤一 <script>x</script>', '步骤二'],
          ordered: true,
          footnote: '仅供参考',
        }],
      },
    },
  });
  const layers = [
    { id: 'in-progress', label: '开发中标记', defaultEnabled: true },
    { id: 'custom-layer', label: '自定义层', defaultEnabled: true },
  ];

  const allOn = issueDetailMarkup({ projectId: 'p1', issue, canAccept: true, overlayLayers: layers });
  assert.match(allOn, /class="dock-in-progress"/);
  assert.match(allOn, /自定义区块 &lt;title&gt;/);
  assert.match(allOn, /提示信息 &lt;warn&gt;/);
  assert.match(allOn, /<ol class="dock-overlay-list">/);
  assert.match(allOn, /步骤一 &lt;script&gt;x&lt;\/script&gt;/);
  assert.match(allOn, /data-save-human-acceptance/);

  const customOff = issueDetailMarkup({ projectId: 'p1', issue, canAccept: true, overlayLayers: layers, overlayPrefs: { 'custom-layer': false } });
  assert.match(customOff, /class="dock-in-progress"/);
  assert.doesNotMatch(customOff, /class="dock-overlay-section"|自定义区块/);
  assert.match(customOff, /data-save-human-acceptance/);

  const workOff = issueDetailMarkup({ projectId: 'p1', issue, canAccept: true, overlayLayers: layers, overlayPrefs: { 'in-progress': false } });
  assert.doesNotMatch(workOff, /class="dock-in-progress"/);
  assert.match(workOff, /自定义区块 &lt;title&gt;/);
  assert.match(workOff, /data-save-human-acceptance/);
  assert.equal(dockInteractiveMarkup({ projectId: 'p1', issue, overlayLayers: layers, overlayPrefs: { 'in-progress': false } }), '');
  assert.equal(dockOverlaySectionsMarkup({ issue, overlayLayers: layers, overlayPrefs: { 'custom-layer': false } }), '');

  // English backend projection renders English overlay sections cleanly.
  setLocale('en');
  const enOverlay = buildAssessmentOverlay(
    {
      kind: 'implementation',
      assessment: {
        difficulty: { dimensions: { scope: 0, logic: 0, uncertainty: 0, compatibility: 0, verification: 0 }, score: 0, stars: 1, rationale: 'Distinct explanation' },
        risk: 'low', riskReason: 'Low impact', visibility: 'internal', independentDelivery: false,
        checkpoint: 'optional', capabilities: ['One capability'], outcome: 'Distinct outcome', manualChecks: ['Check result'],
      },
    },
    { status: 'valid', assessedAt: '2026-12-22T10:15:00Z' },
    'en',
  );
  const english = issueDetailMarkup({ issue: makeIssue({ overlays: { assessment: enOverlay } }), canAccept: true });
  for (const label of ['Ticket assessment', 'Total 0 / 10', 'Verification complexity', 'Difficulty rationale', 'Risk rationale', 'Specialized capabilities', 'Internal check', 'Depends on other work', 'Check steps', 'Optional review', 'Formal acceptance follows the ticket requirements.', 'Distinct outcome']) {
    assert.ok(english.includes(label), `missing English assessment copy: ${label}`);
  }
});

test('issueDetailMarkup renders status, blockers, acceptance progress, and source html', () => {
  const doneBlocker = makeIssue({
    id: '1', name: '搭建重试基座', path: '.scratch/demo/issues/01-base.md',
    status: 'done', complete: true, ready: false, actionable: false,
  });
  const exploration = makeIssue({
    id: '3', name: '摸清会话边界', path: '.scratch/demo/issues/03-probe.md',
    kind: 'exploration', status: 'needs-triage', ready: false, actionable: false,
  });
  const html = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ blockerIds: ['1', '9', '3'], blockers: 'Blocked by: 01, 09, 03' }),
    blockerRecords: [
      { id: '1', record: doneBlocker },
      { id: '9', record: null },
      { id: '3', record: exploration },
    ],
    statuses: { done: '已完成', 'needs-triage': '待分流', 'ready-for-agent': '可交给 Agent' },
    html: '<p>票据原文</p>',
  });
  assert.ok(html.includes('可开工'), 'status badge from issueStatusMeta');
  assert.ok(html.includes('badge cyan'), 'actionable status badge uses cyan tone');
  assert.ok(html.includes('原始状态 可交给 Agent'), 'raw status line');
  assert.ok(html.includes('data-doc=".scratch/demo/issues/01-base.md"'), 'blocker links to its own detail');
  assert.ok(html.includes('data-detail-type="issue"'), 'blocker selects the issue detail type');
  assert.ok(html.includes('data-project="proj-1"'));
  assert.ok(html.includes('搭建重试基座'));
  assert.ok(html.includes('已完成'), 'resolved blocker shows its status');
  assert.ok(html.includes('dep-status green'), 'completed blocker uses green tone');
  assert.ok(html.includes('前置票未找到（9）'), 'missing blocker keeps its id visible');
  assert.ok(html.includes('来自探索票'), 'cross-kind blocker names its source list');
  assert.ok(html.includes('摸清会话边界'));
  assert.ok(html.includes('待分流'), 'cross-kind blocker shows its status');
  assert.ok(html.includes('1 / 3 项已勾选'));
  assert.match(html, /<progress[^>]*value="1"[^>]*max="3"/);
  assert.ok(html.includes('<div class="markdown"><p>票据原文</p></div>'), 'source html renders inside the markdown body');
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('issueDetailMarkup explains the current judgment with one reason per unfinished prerequisite', () => {
  const blocker = makeIssue({
    id: '7', name: '补齐导入管线', path: '.scratch/demo/issues/07-pipeline.md',
    status: 'in-progress', canonicalStatus: 'in-progress', active: true, ready: false,
  });
  const waiting = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ blockerIds: ['7'], waiting: ['7'], blockers: 'Blocked by: 补齐导入管线（07）' }),
    blockerRecords: [{ id: '7', record: blocker }],
    siblings: [blocker],
    statuses: { 'ready-for-agent': '可交给 Agent' },
    html: '',
  });
  assert.match(waiting, /<h3[^>]*>当前判断<\/h3>/, 'the judgment gets its own section');
  assert.ok(waiting.includes('<span class="badge">等前置</span>'), 'waiting ticket shows the 等前置 judgment');
  assert.match(waiting, /等待前置 #7「补齐导入管线」当前为「已领取」/, 'the reason names the blocker title and its current state');

  const doubtful = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ blockerIds: ['9'], unknown: ['9'], blockers: 'Blocked by: 旧票（09）' }),
    blockerRecords: [{ id: '9', record: null }],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.ok(doubtful.includes('<span class="badge">依赖待核对</span>'), 'missing blocker shows the 依赖待核对 judgment');
  assert.match(doubtful, /前置 #9 未找到/, 'the reason names the missing reference');
  assert.match(doubtful, /原始引用：Blocked by: 旧票（09）/, 'the raw dependency clause is shown for checking tickets');

  const clear = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({}),
    blockerRecords: [],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.ok(clear.includes('<span class="badge">可开工</span>'), 'an actionable ticket shows the 可开工 judgment');
  assert.ok(!clear.includes('原始引用'), 'clear tickets carry no raw reference line');
});

test('issueDetailMarkup shows the human requirement for waiting tickets and flags missing ones', () => {
  const decisionTicket = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ decision: true, requestText: '由维护者决定首发渠道：站内消息还是短信。' }),
    blockerRecords: [],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.match(decisionTicket, /<h3[^>]*>人工要求<\/h3>/, 'human-waiting tickets get a requirement section');
  assert.ok(decisionTicket.includes('由维护者决定首发渠道：站内消息还是短信。'), 'the decision request text renders verbatim');

  const acceptanceTicket = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ acceptance: true, requestText: '维护者现场核对导出结果后勾选。' }),
    blockerRecords: [],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.ok(acceptanceTicket.includes('维护者现场核对导出结果后勾选。'), 'the acceptance request text renders verbatim');

  const unspecified = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ status: 'ready-for-human', canonicalStatus: 'ready-for-human' }),
    blockerRecords: [],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.match(unspecified, /记录中未说明具体要求/, 'a record naming no requirement says so plainly');

  const actionable = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({}),
    blockerRecords: [],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.ok(!actionable.includes('人工要求'), 'actionable tickets carry no requirement section');
});

test('issueDetailMarkup shows the type badge and division of labor in the status row', () => {
  const statuses = { 'ready-for-agent': '可交给 Agent' };
  const row = badge => '<div class="dock-status-row"><span class="badge cyan">可开工</span>' + badge + '<small>原始状态 可交给 Agent</small></div>';
  const cases = [
    ['research', '<span class="badge issue-type green">调研 · 可后台并发</span>'],
    ['Prototype', '<span class="badge issue-type amber">原型 · 需人工参与</span>'],
    ['grilling', '<span class="badge issue-type amber">推敲 · 需人工参与</span>'],
    ['task', '<span class="badge issue-type blue">前置事务 · 视情况</span>'],
    ['implementation', '<span class="badge issue-type">其他类型 · implementation</span>'],
    ['<script>alert(1)</script>', '<span class="badge issue-type">其他类型 · &lt;script&gt;alert(1)&lt;/script&gt;</span>'],
  ];
  for (const [type, badge] of cases) {
    const html = issueDetailMarkup({ projectId: 'p', issue: makeIssue({ type, kind: 'exploration' }), blockerRecords: [], statuses, html: '' });
    assert.ok(html.includes(row(badge)), `status row shows ${badge}`);
    assert.equal(CSP_VIOLATION.test(html), false);
  }

  const untyped = issueDetailMarkup({ projectId: 'p', issue: makeIssue({ type: '', kind: 'exploration' }), blockerRecords: [], statuses, html: '' });
  assert.ok(untyped.includes(row('')), 'untyped ticket keeps the status badge alone');
});

test('issueDetailMarkup names the type of cross-kind blockers', () => {
  const html = issueDetailMarkup({
    projectId: 'p',
    issue: makeIssue({ blockerIds: ['1', '2', '3'] }),
    blockerRecords: [
      { id: '1', record: makeIssue({ id: '1', kind: 'exploration', type: 'research' }) },
      { id: '2', record: makeIssue({ id: '2', kind: 'exploration', type: '' }) },
      { id: '3', record: makeIssue({ id: '3', type: 'implementation' }) },
    ],
    statuses: {},
    html: '',
  });
  assert.deepEqual(
    html.split('<span class="dep-source">').slice(1).map(part => part.slice(0, part.indexOf('</span>'))),
    ['来自探索票 · 调研', '来自探索票'],
    'typed blockers name their type, untyped ones keep the kind, same-kind ones carry no source',
  );
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('issueDetailMarkup falls back to raw blocker text only for unparsed dependencies', () => {
  const rawOnly = issueDetailMarkup({
    projectId: 'p',
    issue: makeIssue({ blockers: '依赖外部团队排期', unresolvedDependency: true }),
    blockerRecords: [],
    html: '',
  });
  assert.ok(rawOnly.includes('依赖外部团队排期'));
  assert.ok(!rawOnly.includes('无前置依赖'));

  const none = issueDetailMarkup({ projectId: 'p', issue: makeIssue(), blockerRecords: [], html: '' });
  assert.ok(none.includes('无前置依赖'));
});

test('issueDetailMarkup lists every acceptance criterion with its checked state', () => {
  const html = issueDetailMarkup({
    projectId: 'p',
    issue: makeIssue({
      criteria: { checked: 1, total: 2 },
      criteriaItems: [{ text: '第一条验收', done: true }, { text: '第二条验收', done: false }],
    }),
    blockerRecords: [],
    siblings: [],
    statuses: {},
    html: '',
  });
  assert.match(html, /<h3[^>]*>验收要求<\/h3>/, 'criteria get their own requirement section');
  assert.ok(html.includes('✓ 第一条验收'), 'done criteria show a check');
  assert.ok(html.includes('□ 第二条验收'), 'open criteria show an empty box');
  assert.match(html, /value="1"[^>]*max="2"/, 'progress still reflects the counts');
});

test('issueDetailMarkup reports missing checkboxes and escapes blocker names', () => {
  const html = issueDetailMarkup({
    projectId: 'p',
    issue: makeIssue({ criteria: { checked: 0, total: 0 } }),
    blockerRecords: [{ id: '1', record: makeIssue({ id: '1', name: '前置 <script>alert(1)</script>' }) }],
    html: '',
  });
  assert.ok(html.includes('原文未设置验收标准，依据缺失，交办前需补齐。'));
  assert.ok(!html.includes('<progress'), 'no progress bar without checkboxes');
  assert.ok(html.includes('前置 &lt;script&gt;'), 'blocker name is escaped');
  assert.ok(!html.includes('<script>alert'), 'no raw HTML injection');
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('bugDetailMarkup renders the status flow with the current step highlighted', () => {
  assert.deepEqual(BUG_FLOW, ['open', 'investigating', 'fixing', 'feedback', 'fixed']);
  const html = bugDetailMarkup({
    bug: { title: '登录崩溃', path: '.agentic-dev/bugs/BUG-01.md', mtime: 1700000000000, status: 'fixing' },
    html: '<p>崩溃正文</p>',
  });
  for (const label of ['待排查', '排查中', '修复中', '待验证', '已修复']) {
    assert.ok(html.includes(label), 'flow step ' + label);
  }
  assert.match(html, /bug-flow-step is-done">待排查/);
  assert.match(html, /bug-flow-step is-done">排查中/);
  assert.match(html, /bug-flow-step is-current" aria-current="step">修复中/);
  assert.ok(html.includes('badge purple'), 'current status badge keeps its tone');
  assert.ok(html.includes('原始状态 fixing'));
  assert.ok(html.includes('更新于'));
  assert.ok(html.includes('<div class="markdown"><p>崩溃正文</p></div>'));
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('bugDetailMarkup renders terminal states, unrecorded and unknown status', () => {
  const closed = bugDetailMarkup({ bug: { title: 't', path: 'p', mtime: 0, status: 'closed' }, html: '' });
  assert.equal(closed.match(/is-done/g)?.length, 5, 'closed marks the whole flow done');
  assert.match(closed, /bug-flow-step is-current" aria-current="step">已关闭/);

  const wontfix = bugDetailMarkup({ bug: { title: 't', path: 'p', mtime: 0, status: 'wontfix' }, html: '' });
  assert.ok(!wontfix.includes('is-done'), 'wontfix does not mark flow steps done');
  assert.match(wontfix, /bug-flow-step is-current" aria-current="step">不修复/);

  const unrecorded = bugDetailMarkup({ bug: { title: 't', path: 'p', mtime: 0, status: '' }, html: '' });
  assert.ok(unrecorded.includes('未记录状态'));
  assert.ok(!unrecorded.includes('bug-flow'), 'no flow without a recorded status');

  const unknown = bugDetailMarkup({ bug: { title: 't', path: 'p', mtime: 0, status: 'paused' }, html: '' });
  assert.ok(unknown.includes('paused'), 'unknown status stays visible as raw text');
  assert.ok(!unknown.includes('bug-flow'), 'no flow for unknown status tokens');
});

test('bugStatusMeta keeps the shared status vocabulary', () => {
  assert.deepEqual(bugStatusMeta('open'), { label: '待排查', tone: 'red' });
  assert.deepEqual(bugStatusMeta('feedback（待验证）'), { label: '待验证', tone: 'amber' });
  assert.deepEqual(bugStatusMeta(''), { label: '未记录状态', tone: '' });
});

test('inboxDetailMarkup renders the entry body with update time under strict CSP', () => {
  const html = inboxDetailMarkup({
    item: { title: '待定想法', path: '.agentic-dev/inbox/idea.md', mtime: 1700000000000 },
    html: '<p>条目正文</p>',
  });
  assert.ok(html.includes('条目正文'));
  assert.ok(html.includes('<div class="markdown"><p>条目正文</p></div>'));
  assert.ok(html.includes('更新于'));
  assert.equal(CSP_VIOLATION.test(html), false);

  const bare = inboxDetailMarkup({ item: { title: '无时间', path: '.agentic-dev/inbox/bare.md', mtime: 0 }, html: '' });
  assert.ok(!bare.includes('更新于'), 'no update line without a timestamp');
  assert.ok(bare.includes('原文暂无内容'), 'empty body keeps an explicit hint');
});

function makeCapabilityNode(overrides = {}) {
  return {
    id: 'to-spec',
    command: 'to-spec',
    title: '整理交付规格',
    summary: '把设计推敲与技术决策整理为标准规格',
    whenToUse: '设计方案已经收敛、准备拆票前执行',
    argsHint: '通常无需额外参数，也可附带特性目录名',
    artifactsHint: '.scratch/<特性>/spec.md',
    promptTemplate: '请使用 to-spec 综合当前讨论结论整理交付规格。\n',
    supportStatus: 'partial',
    supportLabel: '基础可读·待增强',
    statusMeta: { label: '基础可读·待增强', tone: 'amber' },
    installed: true,
    installedGlobal: true,
    installedProjectCount: 2,
    litProjects: [
      { id: 'alpha', name: 'Alpha 工程', featureId: 'feat-a' },
      { id: 'beta', name: 'Beta 工程', featureId: '' },
    ],
    litHandoffCount: 0,
    coverageNote: '已点亮 2 个项目（3 项产物）',
    ...overrides,
  };
}

test('skillNodeDetailMarkup renders the quick-reference grid, install state, and trigger template under strict CSP', () => {
  const node = makeCapabilityNode();
  const html = skillNodeDetailMarkup({ node });
  for (const label of ['核心职责', '适用时机', '传参要求', '落盘路径约定', '本机安装情况', '项目点亮情况']) {
    assert.ok(html.includes(label), 'missing quick-reference row: ' + label);
  }
  assert.ok(html.includes('把设计推敲与技术决策整理为标准规格'));
  assert.ok(html.includes('设计方案已经收敛、准备拆票前执行'));
  assert.ok(html.includes('通常无需额外参数'));
  assert.ok(html.includes('.scratch/&lt;特性&gt;/spec.md'), 'artifacts hint is escaped');
  assert.ok(html.includes('badge amber'), 'support status badge keeps its tone');
  assert.ok(html.includes('已安装'));
  assert.ok(html.includes('基础可读·待增强'), 'support label stays visible');
  assert.ok(html.includes('本机全局已安装 · 覆盖 2 个项目副本'), 'install summary joins both channels');
  assert.ok(html.includes('data-copy="' + node.promptTemplate + '"'), 'copy action carries the exact trigger template');
  assert.ok(html.includes('<pre class="cap-template-code">' + node.promptTemplate + '</pre>'), 'template preview matches the copied text');
  assert.ok(html.includes('cap-cmd'), 'node command stays visible next to the copy action');
  assert.ok(html.includes('一键复制触发模板'));
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('skillNodeDetailMarkup links lit projects as plain anchors that drop the skill selection', () => {
  const html = skillNodeDetailMarkup({ node: makeCapabilityNode() });
  assert.ok(html.includes('href="#project/alpha/feat-a"'), 'lit project entry navigates to its feature view');
  assert.ok(html.includes('href="#project/beta"'), 'feature-less project entry navigates to the project view');
  assert.ok(html.includes('Alpha 工程'));
  assert.ok(!html.includes('data-doc'), 'project entries are plain navigations, not dock selections');

  const unlit = skillNodeDetailMarkup({
    node: makeCapabilityNode({ litProjects: [], coverageNote: '暂未在已登记项目中检测到对应产物' }),
  });
  assert.ok(unlit.includes('暂未在已登记项目中检测到对应产物'), 'unlit node explains the empty coverage');

  const handoff = skillNodeDetailMarkup({
    node: makeCapabilityNode({ id: 'handoff', litProjects: [], litHandoffCount: 3 }),
  });
  assert.ok(handoff.includes('href="#handoffs"'), 'handoff node links to the handoff registry');
  assert.ok(handoff.includes('查看 3 份已登记交接文档'));

  const handoffEmpty = skillNodeDetailMarkup({
    node: makeCapabilityNode({ id: 'handoff', litProjects: [], litHandoffCount: 0 }),
  });
  assert.ok(handoffEmpty.includes('暂无已登记的交接文档'));
});

test('skillNodeDetailMarkup lists the config check summary beside each lit project that has one', () => {
  const html = skillNodeDetailMarkup({
    node: makeCapabilityNode({
      id: 'setup-matt-pocock-skills',
      litProjects: [
        { id: 'alpha', name: 'Alpha 工程', featureId: 'feat-a', checkSummary: '2 异常 · 1 提示' },
        { id: 'beta', name: 'Beta 工程', featureId: '', checkSummary: '配置正常' },
        { id: 'gamma', name: 'Gamma 工程', featureId: '' },
      ],
    }),
  });
  assert.ok(
    html.includes('<a class="chip" href="#project/alpha/feat-a"><span>Alpha 工程</span><span class="cap-check-summary">· 2 异常 · 1 提示</span>↗</a>'),
    'a project with errors shows its summary',
  );
  assert.ok(
    html.includes('<a class="chip" href="#project/beta"><span>Beta 工程</span><span class="cap-check-summary">· 配置正常</span>↗</a>'),
    'a healthy project shows the normal state',
  );
  // Scan records without a report keep the plain project link.
  assert.ok(html.includes('<a class="chip" href="#project/gamma">Gamma 工程 ↗</a>'));
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('skillNodeDetailMarkup escapes node text and reports missing installs', () => {
  const html = skillNodeDetailMarkup({
    node: makeCapabilityNode({
      summary: '恶意 <script>alert(1)</script> 文本',
      installed: false,
      installedGlobal: false,
      installedProjectCount: 0,
    }),
  });
  assert.ok(html.includes('恶意 &lt;script&gt;'), 'node text is escaped');
  assert.ok(!html.includes('<script>alert'), 'no raw HTML injection');
  assert.ok(html.includes('未安装'));
  assert.ok(html.includes('本机及已登记项目暂未发现对应 SKILL.md'));
  assert.equal(CSP_VIOLATION.test(html), false);
  assert.equal(skillNodeDetailMarkup({ node: null }), '');
  assert.equal(skillNodeDetailMarkup(), '');
});

test('skillDocDetailMarkup renders the skill document summary and source registration under strict CSP', () => {
  const html = skillDocDetailMarkup({
    skill: {
      id: 'to-spec',
      name: '整理交付规格',
      scope: 'project',
      projectId: 'proj-1',
      projectName: '示例工程',
      file: 'D:/Demo/proj-1/.agents/skills/to-spec/SKILL.md',
      installed: true,
      version: '1.2.0',
      description: '把设计讨论整理为交付规格',
      sourceInfo: {
        source: 'github.com/mattpocock/skills',
        sourceUrl: null,
        skillPath: 'skills/to-spec',
        updatedAt: '2026-11-01T08:00:00.000Z',
        changesSummary: '有项目改动：适配本地规范',
      },
    },
  });
  assert.ok(html.includes('项目副本'));
  assert.ok(html.includes('版本 1.2.0'));
  assert.ok(html.includes('把设计讨论整理为交付规格'));
  assert.ok(html.includes('技能标识：to-spec'));
  assert.ok(html.includes('所属项目：示例工程'));
  assert.ok(html.includes('来源登记：github.com/mattpocock/skills · skills/to-spec'));
  assert.ok(html.includes('登记更新：2026-11-01'));
  assert.ok(html.includes('项目改动：有项目改动：适配本地规范'));
  assert.ok(html.includes('D:/Demo/proj-1/.agents/skills/to-spec/SKILL.md'));
  assert.equal(CSP_VIOLATION.test(html), false);
});

test('skillDocDetailMarkup covers global skills, missing registration, and escaping', () => {
  const globalHtml = skillDocDetailMarkup({
    skill: { id: 'tdd', name: 'tdd', scope: 'global', file: 'C:/skills/tdd/SKILL.md', installed: true, version: null, description: null, sourceInfo: null },
  });
  assert.ok(globalHtml.includes('本机全局'));
  assert.ok(globalHtml.includes('已安装'), 'version-less install shows the plain badge');
  assert.ok(globalHtml.includes('暂无技能简介'));
  assert.ok(!globalHtml.includes('来源登记'), 'global skills have no source section');

  const unregistered = skillDocDetailMarkup({
    skill: { id: 'x', name: 'x', scope: 'project', projectId: 'p', projectName: '', file: 'D:/p/.agents/skills/x/SKILL.md', installed: true, version: '0.1.0', description: 'd', sourceInfo: null },
  });
  assert.ok(unregistered.includes('所属项目：p'), 'falls back to the project id');
  assert.ok(unregistered.includes('未在 skill-sources.json 登记'));

  const escaped = skillDocDetailMarkup({
    skill: { id: 'x', name: 'x', scope: 'global', file: 'C:/s/x/SKILL.md', installed: true, version: '1.0.0', description: '简介 <script>alert(1)</script>', sourceInfo: null },
  });
  assert.ok(escaped.includes('简介 &lt;script&gt;'));
  assert.ok(!escaped.includes('<script>alert'), 'no raw HTML injection');
  assert.equal(CSP_VIOLATION.test(escaped), false);
  assert.equal(skillDocDetailMarkup({ skill: null }), '');
  assert.equal(skillDocDetailMarkup(), '');
});

function makeDecisionFeature(overrides = {}) {
  return {
    id: 'feat-1',
    name: '默认特性',
    spec: { path: '.scratch/feat-1/spec.md', mtime: 6000 },
    map: { path: '.scratch/feat-1/map.md', mtime: 5000 },
    decisions: [],
    mtime: 6000,
    ...overrides,
  };
}

function makeDecisionProject(id, name, features = [], adrs = []) {
  return { id, name, features, adrs };
}

function makeDecisionRecords() {
  const alpha = makeDecisionProject('alpha', 'Alpha 工程', [
    makeDecisionFeature({
      id: 'feat-a',
      name: '特性甲',
      spec: { path: '.scratch/feat-a/spec.md', mtime: 6000 },
      map: { path: '.scratch/feat-a/map.md', mtime: 5000 },
      decisions: [{ title: '实施决策', body: '正文', html: '<p>特性甲决策</p>', path: '.scratch/feat-a/spec.md' }],
    }),
  ], [
    { name: '选择数据库', path: 'docs/adr/2026-11-20-choose-db.md', mtime: 100 },
    { name: '引入队列', path: 'docs/adr/2026-11-25-use-queue.md', mtime: 50 },
    { name: '同日补充决议', path: 'docs/adr/2026-11-25-follow-up.md', mtime: 80 },
  ]);
  const beta = makeDecisionProject('beta', 'Beta 工程', [
    makeDecisionFeature({
      id: 'feat-b',
      name: '特性乙',
      map: { path: '.scratch/feat-b/map.md', mtime: 7000 },
      spec: null,
      decisions: [{ title: '决策索引', body: '正文', html: '<p>特性乙决策</p>', path: '.scratch/feat-b/map.md' }],
    }),
  ], [
    { name: '缓存策略', path: 'docs/adr/2026-11-22-cache.md', mtime: 10 },
  ]);
  const gamma = makeDecisionProject('gamma', '无决策工程', [makeDecisionFeature({ id: 'feat-c', name: '特性丙' })], []);
  return { alpha, beta, gamma, projects: [alpha, beta, gamma] };
}

test('decisionRecords sorts dated records newest-first with time tiebreak and keeps undated source order last', () => {
  const { projects } = makeDecisionRecords();
  const records = decisionRecords(projects);
  assert.deepEqual(
    records.map(item => item.name),
    ['同日补充决议', '引入队列', '缓存策略', '选择数据库', '特性甲', '特性乙'],
    'date desc, same date falls back to mtime desc, undated keep collection order',
  );
  assert.deepEqual(records.map(item => item.date), ['2026-11-25', '2026-11-25', '2026-11-22', '2026-11-20', null, null]);
  const specDecision = records.find(item => item.name === '特性甲');
  assert.equal(specDecision.path, '.scratch/feat-a/spec.md');
  assert.equal(specDecision.time, 6000, 'spec decision inherits the spec mtime');
  const mapDecision = records.find(item => item.name === '特性乙');
  assert.equal(mapDecision.time, 7000, 'map decision inherits the map mtime');
  assert.equal(decisionRecords([]).length, 0);
  assert.equal(decisionRecords().length, 0);
});

test('decisionTimeLabel names the date source', () => {
  assert.equal(decisionTimeLabel({ date: '2026-11-25', time: 50 }), '决策日期 2026-11-25');
  assert.ok(decisionTimeLabel({ date: null, time: 1700000000000 }).startsWith('文件更新时间 '));
});

test('groupDecisionsByProject groups records in registration order and keeps section order sorted', () => {
  const { projects } = makeDecisionRecords();
  const sections = groupDecisionsByProject(decisionRecords(projects));
  assert.deepEqual(sections.map(section => section.project.id), ['alpha', 'beta'], 'projects without decisions produce no section');
  assert.deepEqual(sections[0].items.map(item => item.name), ['同日补充决议', '引入队列', '选择数据库', '特性甲']);
  assert.deepEqual(sections[1].items.map(item => item.name), ['缓存策略', '特性乙']);
  assert.deepEqual(groupDecisionsByProject([]), []);
  assert.deepEqual(groupDecisionsByProject(), []);
});

test('decisionBoardMarkup renders sections with counts, single-select project dropdown, and doc-selection cards under strict CSP', () => {
  const { projects } = makeDecisionRecords();
  const html = decisionBoardMarkup({ records: decisionRecords(projects), filter: 'all' });

  assert.match(html, /<label[^>]*for="decision-filter"[^>]*>/, 'dropdown carries an explicit label');
  assert.match(
    html,
    /<select id="decision-filter" data-decision-filter-select="true" aria-label="按项目筛选决策">/,
    'project filter renders as a single-select dropdown',
  );
  assert.ok(!html.includes('data-decision-filter="'), 'legacy chip buttons are removed');
  assert.match(html, /<option value="all" selected>全部项目（6）<\/option>/, '全部项目 option is selected by default with total count');
  assert.match(html, /<option value="alpha">Alpha 工程（4）<\/option>/);
  assert.match(html, /<option value="beta">Beta 工程（2）<\/option>/);
  assert.ok(!html.includes('value="gamma"'), 'projects without decisions get no option');

  assert.ok(html.includes('aria-label="Alpha 工程 的决策"'), 'section names its project');
  assert.ok(html.includes('aria-label="Beta 工程 的决策"'));
  assert.ok(!html.includes('aria-label="无决策工程 的决策"'), 'projects without decisions produce no section');
  const alphaSection = html.slice(html.indexOf('aria-label="Alpha 工程 的决策"'), html.indexOf('aria-label="Beta 工程 的决策"'));
  assert.ok(alphaSection.includes('<h2>Alpha 工程</h2><span class="badge">4</span>'), 'section header carries the decision count');
  assert.ok(alphaSection.indexOf('同日补充决议') < alphaSection.indexOf('引入队列'), 'same-date records follow mtime desc');
  assert.ok(alphaSection.indexOf('引入队列') < alphaSection.indexOf('选择数据库'), 'dated records run newest first');
  assert.ok(alphaSection.indexOf('选择数据库') < alphaSection.indexOf('特性甲'), 'undated records stay last');

  assert.ok(html.includes('data-doc="docs/adr/2026-11-25-use-queue.md"'), 'card title selects the doc detail');
  assert.ok(html.includes('data-project="alpha"'));
  assert.ok(!html.includes('data-detail-type'), 'decision cards reuse the doc detail type');
  assert.ok(html.includes('href="#project/alpha"'), 'section header links back to the project');
  assert.ok(html.includes('<summary>实施决策</summary>'), 'decision section preview stays expandable');
  assert.ok(html.includes('<div class="markdown"><p>特性甲决策</p></div>'));
  assert.ok(html.includes('决策日期 2026-11-25'));
  assert.ok(html.includes('文件更新时间 '), 'undated cards show the file update time');
  assert.equal(CSP_VIOLATION.test(html), false, 'no inline styles or handlers');
});

test('decisionBoardMarkup filters sections to the chosen project and falls back to all', () => {
  const { projects } = makeDecisionRecords();
  const records = decisionRecords(projects);

  const betaOnly = decisionBoardMarkup({ records, filter: 'beta' });
  assert.match(betaOnly, /<option value="beta" selected>Beta 工程（2）<\/option>/);
  assert.match(betaOnly, /<option value="all">全部项目（6）<\/option>/);
  assert.ok(betaOnly.includes('aria-label="Beta 工程 的决策"'));
  assert.ok(!betaOnly.includes('aria-label="Alpha 工程 的决策"'), 'other sections hide while filtering');
  assert.ok(betaOnly.includes('<option value="alpha">Alpha 工程（4）</option>'), 'dropdown still offers every project with decisions');

  const fallback = decisionBoardMarkup({ records, filter: 'ghost' });
  assert.match(fallback, /<option value="all" selected>全部项目（6）<\/option>/, 'unknown filter falls back to all');
  assert.ok(fallback.includes('aria-label="Alpha 工程 的决策"'));

  const emptyBoard = decisionBoardMarkup({ records: [] });
  assert.ok(emptyBoard.includes('暂无决策记录'));
  assert.ok(!emptyBoard.includes('decision-filter'), 'no select control without records');
  assert.equal(CSP_VIOLATION.test(emptyBoard), false);
});

test('decisionBoardMarkup escapes project and decision names', () => {
  const hostile = makeDecisionProject('evil', '恶意 <script>alert(1)</script>', [], [
    { name: '决议 <img src=x>', path: 'docs/adr/2026-11-20-x.md', mtime: 1 },
  ]);
  const html = decisionBoardMarkup({ records: decisionRecords([hostile]), filter: 'all' });
  assert.ok(html.includes('恶意 &lt;script&gt;'));
  assert.ok(html.includes('决议 &lt;img src=x&gt;'));
  assert.ok(!html.includes('<script>alert'), 'no raw HTML injection');
  assert.equal(CSP_VIOLATION.test(html), false);
});


test('issue detail exposes the acceptance request early and only enables a revision-backed desktop acceptance', () => {
  const issue = makeIssue({ requiresHumanAcceptance: true, acceptanceRequest: '检查实际运行效果', sourceRevision: 'abc' });
  const ready = issueDetailMarkup({ issue, canAccept: true });
  assert.match(ready, /需人工验收/);
  assert.match(ready, /检查实际运行效果/);
  // 放宽后：任意未完成票都有不实施出口，但验收按钮仍等票面要求人工验收才出现
  assert.match(ready, /data-accept-action="wontfix">标为不实施</);
  assert.doesNotMatch(ready, /data-accept-action="accept"/);
  assert.doesNotMatch(ready, /data-accept-action="reject"/);
  const pending = { ...issue, acceptance: true };
  const pendingHtml = issueDetailMarkup({ issue: pending, canAccept: true });
  assert.match(pendingHtml, /data-accept-ticket/);
  assert.match(pendingHtml, /data-accept-action="accept">验收通过</);
  assert.match(pendingHtml, /data-accept-action="reject">验收不通过</);
  assert.doesNotMatch(issueDetailMarkup({ issue: pending }), /data-accept-ticket/);
  assert.doesNotMatch(issueDetailMarkup({ issue: { ...pending, sourceRevision: '' }, canAccept: true }), /data-accept-ticket/);
});

test('issue detail offers wontfix to every open ticket and keeps it off settled ones', () => {
  const decision = makeIssue({ decision: true, decisionRequest: '是否保留该能力', sourceRevision: 'abc' });
  const html = issueDetailMarkup({ issue: decision, canAccept: true });
  assert.match(html, /data-accept-action="wontfix">标为不实施</);
  // 已验收待确认的开放票同时保留不实施出口
  const accepted = { ...decision, acceptance: true };
  assert.match(issueDetailMarkup({ issue: accepted, canAccept: true }), /data-accept-action="wontfix">标为不实施</);
  // 已完成与已取消的票不再提供不实施入口，只保留重新打开
  const settled = { ...decision, complete: true };
  assert.doesNotMatch(issueDetailMarkup({ issue: settled, canAccept: true }), /data-accept-action="wontfix"/);
  const cancelled = { ...decision, cancelled: true };
  assert.doesNotMatch(issueDetailMarkup({ issue: cancelled, canAccept: true }), /data-accept-action="wontfix"/);
  assert.doesNotMatch(issueDetailMarkup({ issue: decision }), /data-accept-ticket/, 'browser mode stays read-only');
});

test('issue detail offers reopen for settled tickets while open ones keep their own actions', () => {
  const base = makeIssue({ sourceRevision: 'abc' });
  assert.match(
    issueDetailMarkup({ issue: { ...base, complete: true }, canAccept: true }),
    /data-accept-action="reopen">重新打开</,
  );
  assert.match(
    issueDetailMarkup({ issue: { ...base, cancelled: true }, canAccept: true }),
    /data-accept-action="reopen">重新打开</,
  );
  assert.doesNotMatch(issueDetailMarkup({ issue: base, canAccept: true }), /重新打开/, 'an open ticket needs no reopen');
  assert.doesNotMatch(
    issueDetailMarkup({ issue: { ...base, acceptance: true }, canAccept: true }),
    /重新打开/,
    'a pending-acceptance ticket uses the acceptance actions instead',
  );
  assert.doesNotMatch(
    issueDetailMarkup({ issue: { ...base, decision: true }, canAccept: true }),
    /重新打开/,
    'a pending-decision ticket uses the wontfix action instead',
  );
  // 已验收完成的票不再重复出现验收按钮，想反悔走重新打开
  const acceptedDone = issueDetailMarkup({ issue: { ...base, acceptance: true, complete: true }, canAccept: true });
  assert.match(acceptedDone, /data-accept-action="reopen">重新打开</);
  assert.doesNotMatch(acceptedDone, /data-accept-action="accept"/);
  assert.doesNotMatch(
    issueDetailMarkup({ issue: { ...base, complete: true } }),
    /data-accept-ticket/,
    'browser mode stays read-only',
  );
});

test('open tickets carry the human acceptance editor and echo the recorded request', () => {
  const open = issueDetailMarkup({
    issue: makeIssue({ sourceRevision: 'abc', requiresHumanAcceptance: true, acceptanceRequest: '跑一遍主流程' }),
    canAccept: true,
  });
  assert.match(open, /class="dock-acceptance-editor" data-dirty="false"/);
  assert.match(open, /<input type="checkbox" data-human-acceptance-toggle checked>需人工验收</);
  assert.match(open, /data-human-acceptance-note[^>]*value="跑一遍主流程"/);
  assert.match(open, /data-human-acceptance-note[^>]*maxlength="500"/);
  assert.match(open, /data-save-human-acceptance>保存验收设置</);
  // 未要求人工验收的开放票同样有设置控件，只是复选框默认不勾选
  const unchecked = issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc' }), canAccept: true });
  assert.match(unchecked, /data-human-acceptance-toggle>需人工验收</);
  assert.match(unchecked, /data-human-acceptance-note[^>]*value=""/);
  assert.doesNotMatch(issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc', complete: true }), canAccept: true }), /dock-acceptance-editor/, 'settled tickets drop the editor');
  assert.doesNotMatch(issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc', cancelled: true }), canAccept: true }), /dock-acceptance-editor/);
  assert.doesNotMatch(issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc' }) }), /dock-acceptance-editor/, 'browser mode stays read-only');
});

test('issue detail renders the inline confirm bar and never relies on window.prompt or inline styles', () => {
  const html = issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc' }), canAccept: true });
  assert.match(html, /class="dock-action-confirm" hidden/);
  assert.match(html, /data-confirm-prompt/);
  assert.match(html, /data-action-note[^>]*maxlength="500"/);
  assert.match(html, /data-confirm-accept-action>确认提交</);
  assert.match(html, /data-cancel-accept-action>取消</);
  assert.ok(!html.includes('window.prompt'), 'no window.prompt anywhere in the markup');
  assert.equal(CSP_VIOLATION.test(html), false, 'no inline styles or handlers');
  // 已完成票没有确认条（重新打开无需理由确认）
  assert.doesNotMatch(issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc', complete: true }), canAccept: true }), /dock-action-confirm/);
});

test('English mode renders dock header, type badges, and empty/collapsed strips', () => {
  setLocale('en');
  assert.deepEqual(dockTypeBadge('issue', { kind: 'implementation' }), { label: 'Implementation', tone: 'green' });
  assert.deepEqual(dockTypeBadge('issue', { kind: 'exploration' }), { label: 'Exploration', tone: 'green' });
  assert.deepEqual(dockTypeBadge('bug'), { label: 'Bug', tone: 'red' });
  assert.deepEqual(dockTypeBadge('inbox'), { label: 'Inbox', tone: 'blue' });
  assert.deepEqual(dockTypeBadge('skill'), { label: 'Skill', tone: 'purple' });
  assert.deepEqual(dockTypeBadge('config'), { label: 'Config check', tone: 'cyan' });
  assert.deepEqual(dockTypeBadge('doc'), { label: 'Document', tone: '' });

  const header = dockHeaderMarkup({
    title: 'Retry login',
    file: 'D:/Demo/.scratch/a.md',
    relFile: '.scratch/a.md',
    checkProject: 'p1',
    checkPath: '.scratch/a.md',
  });
  for (const label of ['Back to list', 'Copy relative path', 'Copy absolute path', 'Open original', 'Copy check prompt', 'Collapse panel', 'Clear selection', 'Copy path: D:/Demo/.scratch/a.md']) {
    assert.ok(header.includes('aria-label="' + label + '"'), 'missing English dock action ' + label);
  }
  assert.ok(dockEmptyMarkup().includes('Select an item to view details'));
  const collapsed = dockCollapsedMarkup();
  assert.ok(collapsed.includes('aria-label="Expand detail panel"'));
  assert.ok(collapsed.includes('title="Expand detail panel"'));
  assert.equal(CSP_VIOLATION.test(header + collapsed), false);

  setLocale('zh-CN');
  assert.equal(dockTypeBadge('config').label, '配置体检');
});

test('English mode renders issue detail judgment, blockers, criteria, acceptance editor, and confirm bar', () => {
  setLocale('en');
  const doneBlocker = makeIssue({ id: '1', name: 'Base retry', status: 'done', complete: true, ready: false });
  const exploration = makeIssue({ id: '3', name: 'Scope probe', kind: 'exploration', status: 'needs-triage', ready: false });
  const html = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({
      name: 'Retry login',
      type: 'research',
      blockerIds: ['1', '9', '3'],
      unknown: ['9'],
      blockers: 'Blocked by: 01, 09, 03',
      sourceRevision: 'abc',
      acceptance: true,
      requiresHumanAcceptance: true,
      acceptanceRequest: 'Verify the main flow manually',
      progressNote: 'Halfway through',
      criteriaItems: [{ text: 'First check', done: true }, { text: 'Second check', done: false }],
    }),
    blockerRecords: [{ id: '1', record: doneBlocker }, { id: '9', record: null }, { id: '3', record: exploration }],
    statuses: { done: 'Done', 'needs-triage': 'Needs triage', 'ready-for-agent': 'Ready for agent' },
    html: '<p>Ticket source</p>',
    canAccept: true,
  });
  for (const text of [
    'Status', 'Current assessment', 'Prerequisites', 'Acceptance criteria', 'Progress note', 'Ticket source',
    'Source status: Ready for agent', 'Needs human acceptance', 'Research · Background capable',
    'Done', 'Prerequisite ticket not found (9)', 'From Exploration', 'Needs triage',
    '1 / 3 checked', '✓ First check', '□ Second check',
    'Acceptance settings', 'Needs human acceptance', 'Save acceptance settings',
    'Approve', 'Reject', 'Mark won&#39;t fix', 'Confirm', 'Cancel',
  ]) {
    assert.ok(html.includes(text), 'missing English issue detail copy: ' + text);
  }
  assert.ok(html.includes('Prerequisite #9 not found') === false, 'acceptance request takes precedence over dependency doubts');
  const doubtful = issueDetailMarkup({
    projectId: 'proj-1',
    issue: makeIssue({ unknown: ['9'], blockers: 'Blocked by: 01, 09, 03' }),
    blockerRecords: [{ id: '9', record: null }],
  });
  assert.ok(doubtful.includes('Prerequisite #9 not found'));
  assert.ok(doubtful.includes('Source reference: Blocked by: 01, 09, 03'));
  assert.equal(CSP_VIOLATION.test(html + doubtful), false);

  const settled = issueDetailMarkup({ issue: makeIssue({ sourceRevision: 'abc', complete: true }), canAccept: true });
  assert.ok(settled.includes('Reopen'));
  assert.ok(!settled.includes('Mark won&#39;t fix'));

  const missingCriteria = issueDetailMarkup({ issue: makeIssue({ criteria: { checked: 0, total: 0 }, criteriaItems: [] }) });
  assert.ok(missingCriteria.includes('No acceptance criteria in the source; add them before handing off.'));
});

test('English mode renders bug flow, inbox body, config report and repair prompt, skill panels, and decision board', () => {
  setLocale('en');
  const bug = bugDetailMarkup({ bug: { status: 'fixing', mtime: Date.UTC(2026, 11, 3, 12) }, html: '<p>Crash body</p>' });
  for (const text of ['Status flow', 'Record body', 'Open', 'Investigating', 'Fixing', 'Needs verification', 'Fixed', 'Source status: fixing', 'Updated ']) {
    assert.ok(bug.includes(text), 'missing English bug copy: ' + text);
  }
  assert.equal(bugStatusMeta('feedback').label, 'Needs verification');
  assert.equal(bugStatusMeta('').label, 'Status not recorded');
  assert.ok(inboxDetailMarkup({ item: { mtime: Date.UTC(2026, 11, 3) }, html: '<p>Idea</p>' }).includes('Entry body'));

  const configProject = makeConfigCheckProject();
  const report = configCheckDetailMarkup({ project: configProject });
  assert.ok(report.includes('Overview'));
  assert.ok(report.includes('Errors 1'));
  assert.ok(report.includes('Warnings 2'));
  assert.ok(report.includes('OK 2'));
  assert.ok(report.includes('Open original ↗'));
  assert.ok(report.includes('Copy repair prompt'));

  const prompt = configRepairPrompt(configProject);
  assert.ok(prompt.startsWith('Run setup-matt-pocock-skills (configure task tracking) for project "测试项目" at root: D:/Demo/proj-1.'));
  assert.ok(prompt.includes('Address each error and warning below (Matt Deck is read-only; apply fixes in a dev session):'));
  const lines = prompt.split('\n').filter(line => /^\d+\./.test(line));
  assert.equal(lines.length, 3, 'errors and hints listed, ok items excluded');
  assert.ok(lines[0].startsWith('1. (状态词)'), 'errors come first');
  assert.ok(lines[0].includes('(files: docs/agents/triage-labels.md)'));
  assert.ok(configRepairPrompt({ id: 'p', name: 'Demo', root: 'D:/p', configCheck: { groups: [{ label: 'Tracker', items: [{ level: 'ok', message: 'ok', files: [] }] }] } }).includes('All config checks passed.'));

  const node = skillNodeDetailMarkup({ node: makeCapabilityNode() });
  for (const text of ['Support status', 'Quick reference', 'Prompt template', 'Purpose', 'When to use', 'Arguments', 'Output paths', 'Local installation', 'Active projects', 'Installed globally', '2 project copies', 'Copy prompt template']) {
    assert.ok(node.includes(text), 'missing English skill node copy: ' + text);
  }
  assert.ok(skillNodeDetailMarkup({ node: makeCapabilityNode({ id: 'handoff', litProjects: [], litHandoffCount: 2 }) }).includes('View 2 registered handoffs ↗'));

  const skillDoc = skillDocDetailMarkup({ skill: {
    id: 'to-spec', name: 'To spec', scope: 'project', projectName: 'Alpha', installed: true, version: '1.2.0',
    userInvoked: true, argumentHint: 'Feature name', file: 'D:/skills/to-spec/SKILL.md', description: 'Write a spec',
    sourceInfo: { source: 'mattpocock/skills', skillPath: 'engineering/to-spec', updatedAt: '2026-12-01T00:00:00Z', changesSummary: 'Adapted paths' },
  } });
  for (const text of ['Skill overview', 'Project copy', 'User-invoked', 'v1.2.0', 'Skill ID: to-spec', 'Trigger: User-invoked (e.g. /to-spec)', 'Arguments: Feature name', 'Local path: D:/skills/to-spec/SKILL.md', 'Source registration', 'Project: Alpha', 'Source: mattpocock/skills · engineering/to-spec', 'Source updated: 2026-12-01', 'Local changes: Adapted paths']) {
    assert.ok(skillDoc.includes(text), 'missing English skill doc copy: ' + text);
  }
  assert.ok(skillDocDetailMarkup({ skill: { id: 'x', scope: 'project', installed: false, userInvoked: false } }).includes('Source: not registered in skill-sources.json'));

  const board = decisionBoardMarkup({
    records: [{ project: { id: 'p1', name: 'Alpha' }, name: 'ADR-1', path: 'docs/adr/2026-12-01-a.md', date: '2026-12-01', time: 1000 }],
  });
  assert.ok(board.includes('Filter projects'));
  assert.ok(board.includes('All projects (1)'));
  assert.ok(board.includes('Alpha (1)'));
  assert.ok(board.includes('Decisions for Alpha'));
  assert.ok(board.includes('View project ↗'));
  assert.ok(board.includes('Open original ↗'));
  assert.equal(decisionTimeLabel({ date: null, time: Date.UTC(2026, 11, 3, 12) }), 'Updated ' + new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.UTC(2026, 11, 3, 12))));
});

test('docTocMarkup renders nothing below two entries', () => {
  assert.equal(docTocMarkup(undefined), '', 'missing outline renders nothing');
  assert.equal(docTocMarkup('nope'), '', 'non-array outline renders nothing');
  assert.equal(docTocMarkup([]), '', 'empty outline renders nothing');
  assert.equal(docTocMarkup([{ level: 2, text: '唯一', id: '唯一' }]), '', 'a single entry stays quiet');
});

test('docTocMarkup emits a collapsed escaped outline with class-only indentation', () => {
  const toc = [
    { level: 2, text: '设计 <目标>', id: '设计-目标' },
    { level: 3, text: '引号"锚"点', id: 'sec"1' },
    { level: 4, text: '层级四', id: '层级四' },
    { level: 9, text: '意外层级', id: 'x' },
  ];
  const markup = docTocMarkup(toc);
  assert.ok(markup.startsWith('<details class="doc-toc">'), 'outline starts with the collapsed details wrapper');
  assert.equal(/[\s"]open[\s"]/.test(markup.slice(0, 30)), false, 'details carries no open attribute');
  assert.ok(markup.includes('<span class="doc-toc-label">本文大纲</span>'));
  assert.ok(markup.includes('<span class="doc-toc-count">4</span>'));
  assert.ok(markup.includes('<button type="button" class="doc-toc-link doc-toc-h2" data-anchor="设计-目标">设计 &lt;目标&gt;</button>'), 'text and anchor are escaped');
  assert.ok(markup.includes('data-anchor="sec&quot;1"'), 'quote in id stays escaped');
  assert.ok(markup.includes('class="doc-toc-link doc-toc-h3"'));
  assert.ok(markup.includes('class="doc-toc-link doc-toc-h4"'));
  assert.ok(markup.includes('class="doc-toc-link doc-toc-h1"'), 'unexpected levels fall back to the h1 class');
  assert.equal(/\sstyle=/i.test(markup), false, 'no inline styles, indentation is CSS only');
  assert.equal(markup.includes('<script'), false, 'no raw HTML injection');
});

test('docTocMarkup follows the active locale for its label', () => {
  setLocale('en');
  const en = docTocMarkup([{ level: 2, text: 'A', id: 'a' }, { level: 2, text: 'B', id: 'b' }]);
  assert.ok(en.includes('<span class="doc-toc-label">On this page</span>'));
  setLocale('zh-CN');
  const zh = docTocMarkup([{ level: 2, text: '甲', id: 'a' }, { level: 2, text: '乙', id: 'b' }]);
  assert.ok(zh.includes('<span class="doc-toc-label">本文大纲</span>'));
});

const workState = (note, updatedAt = '2026-12-26T04:00:00.000Z') => ({ state: 'in-progress', note, updatedAt, source: 'manual' });
const EMPTY_WORK_SLOT = '<div class="dock-work-slot" data-work-state=""></div>';

test('ticket detail shows the in-progress bar only while the ticket carries the work state, ahead of every section', () => {
  const plain = makeIssue({ sourceRevision: 'abc', acceptance: true });
  const marked = { ...plain, inProgress: workState('ZCode 会话 A') };

  const without = issueDetailMarkup({ projectId: 'p1', issue: plain, canAccept: true });
  assert.ok(without.startsWith('<div class="dock-detail">' + EMPTY_WORK_SLOT + '<section class="dock-section">'), 'an unmarked ticket opens straight on its status section');
  assert.doesNotMatch(without, /dock-in-progress|data-work-note|data-work-save|data-work-clear/, 'an unmarked ticket spends no space on the bar');
  assert.match(without, /class="dock-acceptance-editor"/, 'the acceptance controls are untouched');

  const withBar = issueDetailMarkup({ projectId: 'p1', issue: marked, canAccept: true });
  const head = withBar.slice(0, withBar.indexOf('<section class="dock-section">'));
  assert.ok(head.startsWith('<div class="dock-detail"><div class="dock-work-slot" data-work-state="{&quot;state&quot;:&quot;in-progress&quot;'), 'the slot records the state it rendered from');
  assert.ok(head.includes('<div class="dock-in-progress" role="group" aria-label="开发中状态">'));
  assert.ok(head.includes('<span class="badge in-progress">开发中</span>'));
  assert.match(head, /<small>更新于 [^<]+<\/small>/, 'the time of the last change is shown');
  assert.ok(head.includes('<button type="button" class="button" data-work-clear data-project="p1" data-path=".scratch/demo/issues/02-retry.md">取消开发中</button>'));
  assert.ok(head.includes('<input type="text" data-work-note data-saved-note="ZCode 会话 A" maxlength="200" aria-label="开发备注" placeholder="一行备注，如所用工具或会话名称（可选）" value="ZCode 会话 A">'));
  assert.ok(head.includes('<button type="button" class="button" data-work-save data-project="p1" data-path=".scratch/demo/issues/02-retry.md">保存备注</button>'));
  assert.equal(WORK_NOTE_MAX_LENGTH, TICKET_NOTE_MAX_LENGTH, 'the editor accepts exactly as much as the store keeps');
  // The bar sits above the status section and stays apart from the acceptance editor.
  assert.ok(withBar.indexOf('dock-in-progress') < withBar.indexOf('<section class="dock-section">'));
  assert.ok(withBar.indexOf('dock-in-progress') < withBar.indexOf('dock-acceptance-editor'));
  assert.doesNotMatch(head, /data-human-acceptance|data-accept-ticket|data-action-note/, 'no acceptance control lives in the bar');
  assert.equal(/\sstyle=|\son[a-z]+="/i.test(withBar), false, 'no inline styles or handlers');

  // Settled tickets never show a bar, even with a stale state still attached.
  for (const settled of [{ complete: true }, { cancelled: true }]) {
    const html = issueDetailMarkup({ projectId: 'p1', issue: { ...marked, ...settled }, canAccept: true });
    assert.ok(html.startsWith('<div class="dock-detail">' + EMPTY_WORK_SLOT), 'a settled ticket opens on an empty slot');
    assert.doesNotMatch(html, /dock-in-progress|ZCode/);
  }
  // Browser mode has no acceptance bridge; the bar is independent of it.
  const browser = issueDetailMarkup({ projectId: 'p1', issue: marked });
  assert.match(browser, /class="dock-in-progress"/);
  assert.doesNotMatch(browser, /dock-acceptance-editor|data-accept-ticket/);
});

test('the work note reaches the in-progress bar as escaped text only, whatever it contains', () => {
  const hostile = '<img src=x onerror="alert(1)"> <script>alert(2)</script> "q" \'a\' & b';
  const html = issueDetailMarkup({ projectId: 'p1', issue: makeIssue({ inProgress: workState(hostile, '') }) });
  const escaped = hostile.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  assert.equal(html.match(/ data-saved-note="([^"]*)"/)?.[1], escaped, 'the stored baseline is the escaped note');
  assert.equal(html.match(/ value="([^"]*)"/)?.[1], escaped, 'the input value is the escaped note');
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<script'), false);
  assert.equal(/\sstyle=|\son[a-z]+="/i.test(html), false, 'no inline styles or handlers anywhere');
  assert.equal(html.includes('更新于'), false, 'a record without a timestamp shows no time');
});

test('the work state signature tracks exactly what the bar renders from', () => {
  const issue = makeIssue();
  assert.equal(workStateSignature(issue), '');
  assert.equal(workStateSignature(null), '');
  assert.equal(workStateSignature({ ...issue, complete: true, inProgress: workState('x') }), '', 'a settled ticket has no visible state');
  const first = workStateSignature({ ...issue, inProgress: workState('a') });
  assert.equal(workStateSignature({ ...issue, inProgress: { ...workState('a') } }), first, 'equal states share a signature');
  for (const other of [workState('b'), workState('a', '2026-12-26T05:00:00.000Z'), { ...workState('a'), source: 'external' }]) {
    assert.notEqual(workStateSignature({ ...issue, inProgress: other }), first);
  }
  assert.equal(inProgressBarMarkup({ issue }), '');
  assert.equal(inProgressBarMarkup({ issue: { ...issue, cancelled: true, inProgress: workState('a') } }), '');
});

test('the in-progress bar follows the active locale', () => {
  const issue = makeIssue({ inProgress: workState('note') });
  setLocale('en');
  const en = inProgressBarMarkup({ projectId: 'p1', issue });
  for (const label of ['In progress', 'Updated ', 'Clear in progress', 'aria-label="Work note"', 'Save note']) {
    assert.ok(en.includes(label), 'missing English bar label ' + label);
  }
  assert.doesNotMatch(en, /[\u4e00-\u9fff]/);
  setLocale('zh-CN');
  assert.ok(inProgressBarMarkup({ projectId: 'p1', issue }).includes('aria-label="开发中状态"'));
});

test('decisionRecords and decisionBoardMarkup surface .out-of-scope entries with localized badges under strict CSP', () => {
  const project = {
    id: 'oos-proj',
    name: '范围边界工程',
    features: [],
    adrs: [{ name: '架构决策甲', path: 'docs/adr/0001-a.md', mtime: 2000 }],
    outOfScope: [{ name: '团队信箱协议硬编码', path: '.out-of-scope/team-inbox.md', mtime: 3000 }],
  };
  const records = decisionRecords([project]);
  assert.equal(records.length, 2);
  const oos = records.find(item => item.path === '.out-of-scope/team-inbox.md');
  assert.equal(oos?.kind, 'outOfScope');

  setLocale('zh-CN');
  const zhHtml = decisionBoardMarkup({ records, filter: 'all' });
  assert.ok(zhHtml.includes('<span class="badge amber">超出范围</span>'));
  assert.ok(zhHtml.includes('data-doc=".out-of-scope/team-inbox.md"'));
  assert.equal(CSP_VIOLATION.test(zhHtml), false);

  setLocale('en');
  const enHtml = decisionBoardMarkup({ records, filter: 'all' });
  assert.ok(enHtml.includes('<span class="badge amber">Out of scope</span>'));
  assert.equal(CSP_VIOLATION.test(enHtml), false);
  setLocale('zh-CN');
});
