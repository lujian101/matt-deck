import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { buildDocMenuItems, buildIssueOverlayMenuItems } from '../public/context-menu.mjs';
import { dockInteractiveOverlaysMarkup, dockOverlaySectionsMarkup } from '../public/dock.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';
import {
  OVERLAY_PROJECT_PREFS_STORAGE_KEY,
  computeHorizontalFit,
  computeRowVisibility,
  effectiveOverlayPrefs,
  moveOverlayLayer,
  overlayRowsMarkup,
  projectOverlayLayers,
  readProjectOverlayPrefs,
  resolveIssueOverlays,
  sortOverlayLayers,
  writeProjectOverlayPrefs,
} from '../public/overlays.mjs';
import { projectPage } from '../public/app.js';

const previousLocale = getLocale();

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    _map: map,
  };
}

function makeSixOptionLayer(id = 'tags', { label = '关注维度', source = 'project', selection = 'multiple', allowNote = true, autoClearWhen = [], stateError } = {}) {
  return {
    id,
    label,
    defaultEnabled: true,
    kind: 'custom',
    source,
    ...(stateError ? { stateError } : {}),
    interactive: {
      selection,
      allowNote,
      autoClearWhen,
      options: [
        { id: 'opt-1', label: '选项一', tone: 'accent' },
        { id: 'opt-2', label: '选项二', tone: 'info' },
        { id: 'opt-3', label: '选项三', tone: 'warn' },
        { id: 'opt-4', label: '选项四', tone: 'danger' },
        { id: 'opt-5', label: '选项五', tone: 'neutral' },
        { id: 'opt-6', label: '选项六', tone: 'accent' },
      ],
    },
  };
}

function makeIssue(overrides = {}) {
  return {
    id: '01',
    name: '示例实施票',
    path: '.scratch/feat/issues/01-demo.md',
    kind: 'implementation',
    status: 'ready-for-agent',
    canonicalStatus: 'ready-for-agent',
    actionable: true,
    ready: true,
    active: false,
    progressing: false,
    complete: false,
    cancelled: false,
    acceptance: false,
    decision: false,
    requiresHumanAcceptance: false,
    waiting: [],
    blockerIds: [],
    criteria: { checked: 1, total: 3 },
    ...overrides,
  };
}

beforeEach(() => setLocale('zh-CN'));
afterEach(() => setLocale(previousLocale));

describe('per-project overlay preferences and ordering', () => {
  it('persists independent switches and order per project and stably appends new layers', () => {
    const storage = makeMemoryStorage();
    const initial = {
      projA: { enabled: { b: false, a: true }, order: ['c', 'b', 'a'] },
      projB: { enabled: { a: false }, order: ['a', 'c'] },
    };
    writeProjectOverlayPrefs(storage, initial);

    const raw = JSON.parse(storage.getItem(OVERLAY_PROJECT_PREFS_STORAGE_KEY));
    assert.deepEqual(raw.projA.order, ['c', 'b', 'a']);
    assert.equal(raw.projA.enabled.b, false);
    assert.equal(raw.projB.enabled.a, false);

    const reloaded = readProjectOverlayPrefs(storage);
    assert.deepEqual(reloaded, initial);

    const backendLayers = [
      { id: 'a', label: 'A', defaultEnabled: true },
      { id: 'b', label: 'B', defaultEnabled: true },
      { id: 'c', label: 'C', defaultEnabled: true },
      { id: 'd-new', label: 'D', defaultEnabled: true },
      { id: 'e-new', label: 'E', defaultEnabled: true },
    ];
    const sortedA = sortOverlayLayers(backendLayers, reloaded.projA.order);
    assert.deepEqual(sortedA.map(l => l.id), ['c', 'b', 'a', 'd-new', 'e-new']);
    const sortedB = sortOverlayLayers(backendLayers, reloaded.projB.order);
    assert.deepEqual(sortedB.map(l => l.id), ['a', 'c', 'b', 'd-new', 'e-new']);
  });

  it('ignores corrupted storage and prototype-polluting keys', () => {
    const bad = makeMemoryStorage({ [OVERLAY_PROJECT_PREFS_STORAGE_KEY]: '{not json' });
    assert.deepEqual(readProjectOverlayPrefs(bad), {});

    const hostile = makeMemoryStorage({
      [OVERLAY_PROJECT_PREFS_STORAGE_KEY]: JSON.stringify({
        __proto__: { enabled: { a: false }, order: ['a'] },
        proj: { enabled: { __proto__: false, ok: true, bad: 'yes' }, order: ['__proto__', 'x', 'x', 123, 'y'] },
      }),
    });
    const parsed = readProjectOverlayPrefs(hostile);
    assert.equal(Object.hasOwn(parsed, '__proto__'), false);
    assert.deepEqual(parsed.proj, { enabled: { ok: true }, order: ['x', 'y'] });
  });

  it('moves layers up/down cleanly while preserving temporarily absent layer positions', () => {
    const visible = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const savedOrder = ['ghost', 'c', 'a', 'b'];
    const ordered = sortOverlayLayers(visible, savedOrder);
    assert.deepEqual(ordered.map(l => l.id), ['c', 'a', 'b']);

    const movedUp = moveOverlayLayer(visible, savedOrder, 'a', 'up');
    assert.deepEqual(movedUp.slice(0, 3), ['a', 'c', 'b']);
    assert.ok(movedUp.includes('ghost'), 'temporarily absent layer stays remembered');

    const movedDown = moveOverlayLayer(visible, ['a', 'b', 'c'], 'b', 'down');
    assert.deepEqual(movedDown, ['a', 'c', 'b']);

    assert.deepEqual(moveOverlayLayer(visible, ['a', 'b', 'c'], 'a', 'up'), ['a', 'b', 'c']);
    assert.deepEqual(moveOverlayLayer(visible, ['a', 'b', 'c'], 'c', 'down'), ['a', 'b', 'c']);
  });

  it('falls back to global prefs when a project has no explicit override', () => {
    const effA = effectiveOverlayPrefs('projA', {
      overlayPrefs: { assessment: false, shared: true },
      projectOverlayPrefs: { projA: { enabled: { assessment: true }, order: ['shared', 'assessment'] } },
    });
    assert.equal(effA.enabledMap.assessment, true);
    assert.equal(effA.enabledMap.shared, true);
    assert.deepEqual(effA.order, ['shared', 'assessment']);

    const effB = effectiveOverlayPrefs('projB', {
      overlayPrefs: { assessment: false },
      projectOverlayPrefs: { projA: { enabled: { assessment: true }, order: ['shared', 'assessment'] } },
    });
    assert.equal(effB.enabledMap.assessment, false);
    assert.deepEqual(effB.order, []);
  });
});

describe('unified overlay rows without 3-badge truncation', () => {
  it('keeps all 6 interactive multi-select options in definition order and appends removed historical items', () => {
    const layer = makeSixOptionLayer('tags');
    const issue = makeIssue({
      overlays: {
        tags: {
          badges: [
            { label: '静态前缀', tone: 'info' },
            { label: '选项六', tone: 'accent' },
            { label: '选项三', tone: 'warn' },
            { label: '选项一', tone: 'accent' },
            { label: '选项五', tone: 'neutral' },
            { label: '选项二', tone: 'info' },
            { label: '选项四', tone: 'danger' },
            { label: '旧选项名称', tone: 'neutral' },
          ],
          tooltipLines: ['这是一条备注'],
          interactive: {
            selected: ['opt-6', 'opt-3', 'opt-1', 'opt-5', 'opt-2', 'opt-4', 'old-gone'],
            items: [
              { id: 'opt-6', label: '选项六', tone: 'accent', removed: false },
              { id: 'opt-3', label: '选项三', tone: 'warn', removed: false },
              { id: 'opt-1', label: '选项一', tone: 'accent', removed: false },
              { id: 'opt-5', label: '选项五', tone: 'neutral', removed: false },
              { id: 'opt-2', label: '选项二', tone: 'info', removed: false },
              { id: 'opt-4', label: '选项四', tone: 'danger', removed: false },
              { id: 'old-gone', label: '旧选项名称', tone: 'neutral', removed: true },
            ],
            note: '这是一条备注',
            recordVersion: 'v1',
          },
        },
      },
    });

    const resolved = resolveIssueOverlays(issue, { layers: [layer] });
    assert.equal(resolved.rows.length, 1);
    const row = resolved.rows[0];
    assert.equal(row.layerId, 'tags');
    assert.equal(row.label, '关注维度');
    assert.equal(row.isInteractive, true);
    assert.deepEqual(row.items.map(item => item.label), [
      '静态前缀',
      '选项一',
      '选项二',
      '选项三',
      '选项四',
      '选项五',
      '选项六',
      '旧选项名称',
    ]);
    assert.equal(row.items.at(-1).removed, true);
    assert.equal(row.items.at(-1).tone, 'neutral');
    assert.equal(row.note, '这是一条备注');
    assert.ok(resolved.searchText.includes('选项六'));
    assert.ok(resolved.searchText.includes('旧选项名称'));
    assert.ok(resolved.searchText.includes('这是一条备注'));
  });

  it('orders rows by project preference and omits disabled and empty layers completely', () => {
    const layers = [
      { id: 'layer-a', label: '甲层', defaultEnabled: true, source: 'user' },
      { id: 'layer-empty', label: '空层', defaultEnabled: true, source: 'project' },
      { id: 'layer-hidden', label: '隐藏层', defaultEnabled: true, source: 'project' },
      { id: 'layer-b', label: '乙层', defaultEnabled: true, source: 'project' },
    ];
    const issue = makeIssue({
      overlays: {
        'layer-a': { badges: [{ label: 'A1', tone: 'info' }], tooltipLines: ['提示A'] },
        'layer-hidden': { active: { label: '不应显示', tone: 'danger' }, badges: [{ label: 'H1', tone: 'danger' }], tooltipLines: ['隐藏提示'] },
        'layer-b': { badges: [{ label: 'B1', tone: 'warn' }], tooltipLines: ['提示B'] },
      },
    });
    const order = ['layer-b', 'layer-empty', 'layer-hidden', 'layer-a'];
    const prefs = { 'layer-hidden': false };
    const resolved = resolveIssueOverlays(issue, { prefs, layers: sortOverlayLayers(layers, order) });

    assert.deepEqual(resolved.rows.map(r => r.layerId), ['layer-b', 'layer-a']);
    assert.equal(resolved.active, null);
    assert.ok(!resolved.searchText.includes('H1'));
    assert.ok(!resolved.tooltipLines.some(line => line.includes('隐藏提示')));
  });
});

describe('horizontal and vertical overflow math', () => {
  it('reserves exact +N pill width and never leaves a row empty', () => {
    const fitAll = computeHorizontalFit({
      itemWidths: [40, 40, 40],
      labelWidth: 30,
      availWidth: 200,
      gap: 4,
      moreWidthFor: () => 44,
    });
    assert.deepEqual(fitAll, { visibleCount: 3, overflowCount: 0, truncateFirst: false });

    // Tight width: 30 + 4 + 40 + 4 + 40 + 4 + 44 = 166 <= 170, while 3 items + label = 30+4+40+4+40+4+40 = 162... try 155!
    // label(30) + item0(40) + item1(40) + more(44) + 3*gap(12) = 166 > 155 -> only 1 item fits + "+2" pill!
    const fitOne = computeHorizontalFit({
      itemWidths: [40, 40, 40],
      labelWidth: 30,
      availWidth: 155,
      gap: 4,
      moreWidthFor: () => 44,
    });
    assert.deepEqual(fitOne, { visibleCount: 1, overflowCount: 2, truncateFirst: false });

    // Ultra narrow: even first long item exceeds available width with +2 pill.
    const fitNarrow = computeHorizontalFit({
      itemWidths: [180, 50, 50],
      labelWidth: 30,
      availWidth: 140,
      gap: 4,
      moreWidthFor: () => 44,
    });
    assert.deepEqual(fitNarrow, { visibleCount: 1, overflowCount: 2, truncateFirst: true });

    // Single oversized item: truncate with no +0 pill.
    const fitSingle = computeHorizontalFit({
      itemWidths: [220],
      labelWidth: 30,
      availWidth: 140,
      gap: 4,
      moreWidthFor: () => 44,
    });
    assert.deepEqual(fitSingle, { visibleCount: 1, overflowCount: 0, truncateFirst: true });
  });

  it('bounds vertical non-empty rows and distinguishes folded layer count', () => {
    assert.deepEqual(computeRowVisibility({
      rowHeights: [22, 22, 22],
      gap: 4,
      moreHeight: 20,
      maxRows: 3,
      maxHeight: 100,
    }), { visibleRows: 3, overflowLayers: 0 });

    assert.deepEqual(computeRowVisibility({
      rowHeights: [22, 22, 22, 22, 22],
      gap: 4,
      moreHeight: 20,
      maxRows: 3,
      maxHeight: 74,
    }), { visibleRows: 2, overflowLayers: 3 });

    // Graph compact mode (maxRows = 2, 3 non-empty rows -> 1 visible + 2 folded layers).
    assert.deepEqual(computeRowVisibility({
      rowHeights: [20, 20, 20],
      gap: 4,
      moreHeight: 18,
      maxRows: 2,
      maxHeight: 44,
    }), { visibleRows: 1, overflowLayers: 2 });
  });
});

describe('cards, graph, menu, context menu and dock integration', () => {
  it('renders identical ordered non-empty rows on list cards and graph nodes with CSP-safe buttons', () => {
    const layerA = makeSixOptionLayer('layer-a', { label: '维度甲' });
    const layerB = { id: 'layer-b', label: '维度乙', defaultEnabled: true, source: 'user' };
    const layerHidden = { id: 'layer-hidden', label: '隐藏层', defaultEnabled: true, source: 'project' };
    const layerEmpty = { id: 'layer-empty', label: '空层', defaultEnabled: true, source: 'project' };
    const issue = makeIssue({
      overlays: {
        'layer-a': {
          badges: [
            { label: '选项五', tone: 'neutral' },
            { label: '选项二', tone: 'info' },
            { label: '选项六', tone: 'accent' },
            { label: '选项一', tone: 'accent' },
          ],
          interactive: {
            selected: ['opt-5', 'opt-2', 'opt-6', 'opt-1'],
            items: [
              { id: 'opt-5', label: '选项五', tone: 'neutral', removed: false },
              { id: 'opt-2', label: '选项二', tone: 'info', removed: false },
              { id: 'opt-6', label: '选项六', tone: 'accent', removed: false },
              { id: 'opt-1', label: '选项一', tone: 'accent', removed: false },
            ],
            note: '保留备注',
            recordVersion: 'rv1',
          },
        },
        'layer-b': { badges: [{ label: '外部重点', tone: 'warn' }] },
        'layer-hidden': { badges: [{ label: '隐藏标记', tone: 'danger' }] },
      },
    });
    const project = {
      id: 'demo',
      name: 'Demo',
      root: 'D:/tmp/demo',
      overlayLayers: [layerA, layerB, layerHidden, layerEmpty],
      features: [{ id: 'feat-1', title: 'Feature 1', issues: [issue] }],
    };
    const viewState = {
      mode: 'tickets',
      overlayPrefs: {},
      projectOverlayPrefs: {
        demo: {
          enabled: { 'layer-hidden': false },
          order: ['layer-b', 'layer-empty', 'layer-hidden', 'layer-a'],
        },
      },
      overlayMenuOpen: true,
    };

    const ticketsHtml = projectPage(project, 'feat-1', viewState);
    const graphHtml = projectPage(project, 'feat-1', { ...viewState, mode: 'graph' });

    for (const [label, html] of [['tickets', ticketsHtml], ['graph', graphHtml]]) {
      const idxB = html.indexOf('data-overlay-row="layer-b"');
      const idxA = html.indexOf('data-overlay-row="layer-a"');
      assert.ok(idxB > -1 && idxA > idxB, label + ': rows follow project order');
      assert.equal(html.includes('data-overlay-row="layer-hidden"'), false, label + ': hidden layer omitted');
      assert.equal(html.includes('data-overlay-row="layer-empty"'), false, label + ': empty layer omitted');
      assert.ok(html.includes('选项一') && html.includes('选项六'), label + ': interactive marks not truncated to 3');
      const rowA = html.slice(idxA, html.indexOf('</div>', idxA));
      assert.ok(rowA.indexOf('选项一') < rowA.indexOf('选项二') && rowA.indexOf('选项二') < rowA.indexOf('选项五') && rowA.indexOf('选项五') < rowA.indexOf('选项六'), label + ': definition order');
      assert.match(html, /data-overlay-layers-more="true"[^>]*data-doc=/, label + ': focusable button for folded layers');
      assert.doesNotMatch(html, /\sstyle=|\son[a-z]+="/i, label + ': CSP safe');
    }
    assert.match(graphHtml, /class="issue-overlays is-compact"/);
    assert.match(ticketsHtml, /data-overlay-layer-move="layer-b" data-overlay-move-dir="up"[^>]*disabled/);
    assert.match(ticketsHtml, /data-overlay-layer-move="layer-a" data-overlay-move-dir="down"[^>]*disabled/);

    // Verify overlayRowsMarkup emits per-row accessible overflow buttons.
    const rowsHtml = overlayRowsMarkup(resolveIssueOverlays(issue, { layers: projectOverlayLayers(project, {}, { order: ['layer-b', 'layer-a'] }), prefs: { 'layer-hidden': false } }).rows, {
      projectId: 'demo',
      issuePath: issue.path,
    });
    assert.match(rowsHtml, /data-overlay-row-more="layer-a"/);
  });

  it('builds context menu interactive overlay actions with note preservation and browser read-only guard', () => {
    const project = { id: 'p1', name: 'P1', root: 'D:/tmp/p1' };
    const multi = makeSixOptionLayer('multi', { label: '关注点', selection: 'multiple' });
    const single = makeSixOptionLayer('single', { label: '进度', selection: 'single' });
    const hidden = makeSixOptionLayer('hidden', { label: '隐藏', selection: 'single' });
    const autoClear = makeSixOptionLayer('done-clear', { label: '清理层', selection: 'single', autoClearWhen: ['complete'] });
    const issue = makeIssue({
      complete: true,
      overlays: {
        multi: {
          interactive: {
            selected: ['opt-4', 'opt-2', 'old-removed'],
            items: [
              { id: 'opt-4', label: '选项四', tone: 'danger', removed: false },
              { id: 'opt-2', label: '选项二', tone: 'info', removed: false },
              { id: 'old-removed', label: '旧项', tone: 'neutral', removed: true },
            ],
            note: '不要丢掉我',
            recordVersion: 'rv-multi',
          },
        },
        single: {
          interactive: {
            selected: ['opt-1'],
            items: [{ id: 'opt-1', label: '选项一', tone: 'accent', removed: false }],
            note: '单选备注',
            recordVersion: 'rv-single',
          },
        },
      },
    });
    const layers = [single, multi, hidden, autoClear];
    const prefs = { hidden: false };

    const desktopItems = buildIssueOverlayMenuItems({ project, issue, overlayLayers: layers, overlayPrefs: prefs, canWriteOverlay: true });
    assert.equal(desktopItems.some(i => i.payload?.layerId === 'hidden'), false, 'disabled layer omitted');
    const opt3Multi = desktopItems.find(i => i.id === 'overlay-multi-opt-3');
    assert.ok(opt3Multi, 'has option 3 for multi layer');
    assert.deepEqual(opt3Multi.payload.selected, ['opt-2', 'opt-3', 'opt-4', 'old-removed'], 'preserves removed legacy id until explicit clear');
    assert.equal(opt3Multi.payload.note, '不要丢掉我', 'preserves note when toggling multi option');
    assert.equal(opt3Multi.payload.seenRecordVersion, 'rv-multi');

    const opt2Single = desktopItems.find(i => i.id === 'overlay-single-opt-2');
    assert.deepEqual(opt2Single.payload.selected, ['opt-2']);
    assert.equal(opt2Single.payload.note, '单选备注', 'preserves note when switching single option');
    const clearSingle = desktopItems.find(i => i.id === 'overlay-single-clear');
    assert.deepEqual(clearSingle.payload.selected, []);
    assert.equal(clearSingle.payload.note, '', 'clears note when clearing marks');

    const blockedOpt = desktopItems.find(i => i.id === 'overlay-done-clear-opt-1');
    assert.equal(blockedOpt.disabled, true, 'autoClearWhen blocks new mark');

    // Browser read-only: visible, checked state preserved, all disabled!
    const browserItems = buildDocMenuItems({
      project,
      relPath: issue.path,
      kind: 'issue',
      issue,
      overlayLayers: layers,
      overlayPrefs: prefs,
      canWriteOverlay: false,
    });
    const browserOpt = browserItems.find(i => i.id === 'overlay-single-opt-1');
    assert.ok(browserOpt, 'browser still shows enabled interactive layer state');
    assert.equal(browserOpt.checked, true);
    assert.equal(browserOpt.disabled, true, 'browser stays strictly read-only');
  });

  it('renders dock interactive layers in order with all 6 options and hides disabled layers', () => {
    const l1 = makeSixOptionLayer('l1', { label: '第一层' });
    const l2 = makeSixOptionLayer('l2', { label: '第二层' });
    const issue = makeIssue({
      overlays: {
        l1: {
          dockSections: [{ title: '只读一', list: ['a'] }],
          interactive: { selected: ['opt-6', 'opt-1'], items: [{ id: 'opt-6', label: '选项六', tone: 'accent' }, { id: 'opt-1', label: '选项一', tone: 'accent' }], note: '笔记', recordVersion: 'v1' },
        },
        l2: {
          dockSections: [{ title: '只读二', list: ['b'] }],
        },
      },
    });
    const html = dockInteractiveOverlaysMarkup({
      projectId: 'p1',
      issue,
      overlayPrefs: { l1: false },
      overlayLayers: [l2, l1],
      canWriteOverlay: true,
    }) + dockOverlaySectionsMarkup({
      issue,
      overlayPrefs: { l1: false },
      overlayLayers: [l2, l1],
    });
    assert.equal(html.includes('data-overlay-interactive-layer="l1"'), false);
    assert.equal(html.includes('只读一'), false);
    assert.ok(html.includes('data-overlay-interactive-layer="l2"'));
    assert.ok(html.includes('data-overlay-option="opt-6"'));
    assert.ok(html.includes('只读二'));
  });
});
