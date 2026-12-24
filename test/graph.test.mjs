import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampZoom,
  collectCrossDependencies,
  computeDependencyChain,
  computeDragOffset,
  computeFitZoom,
  computeGraphLayers,
  computeRoutedEdgePath,
  crossSourceLabel,
  issueStatusMeta,
  issueTypeMeta,
  TASK_STATUSES,
  taskStatusMeta,
} from '../public/graph.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

function makeIssue(id, overrides = {}) {
  return {
    id: String(id),
    name: '票据 ' + id,
    path: '.scratch/feat/issues/0' + id + '.md',
    kind: 'implementation',
    status: 'open',
    blockerIds: [],
    waiting: [],
    unknown: [],
    cyclic: false,
    complete: false,
    cancelled: false,
    active: false,
    ready: true,
    acceptance: false,
    decision: false,
    actionable: false,
    unresolvedDependency: false,
    ...overrides,
  };
}

test('cycle A <-> B and downstream C, D stay in cycle layer (-1) rather than layer 0', () => {
  const a = makeIssue(1, { blockerIds: ['2'], cyclic: true });
  const b = makeIssue(2, { blockerIds: ['1'], cyclic: true });
  const c = makeIssue(3, { blockerIds: ['1'], waiting: ['1'], cyclic: false });
  const d = makeIssue(4, { blockerIds: ['3'], waiting: ['3'], cyclic: false });
  const start = makeIssue(5, { actionable: true });

  const layers = computeGraphLayers([a, b, c, d, start]);
  assert.equal(layers.length, 2);

  assert.equal(layers[0].level, 0);
  assert.equal(layers[0].title, '起点与外部前置');
  assert.deepEqual(layers[0].items.map(item => item.id), ['5']);

  assert.equal(layers[1].level, -1);
  assert.equal(layers[1].title, '循环依赖及下游待核对');
  assert.deepEqual(layers[1].items.map(item => item.id), ['1', '2', '3', '4']);
});

test('detects unflagged cycles and mixed normal + cyclic blockers without falling into layer 0', () => {
  const normal = makeIssue(1, { actionable: true });
  const cycA = makeIssue(2, { blockerIds: ['3'], cyclic: false });
  const cycB = makeIssue(3, { blockerIds: ['2'], cyclic: false });
  const mixed = makeIssue(4, { blockerIds: ['1', '2'], cyclic: false });

  const layers = computeGraphLayers([normal, cycA, cycB, mixed]);
  assert.deepEqual(
    layers.map(layer => ({ level: layer.level, ids: layer.items.map(i => i.id) })),
    [
      { level: 0, ids: ['1'] },
      { level: -1, ids: ['2', '3', '4'] },
    ],
  );
});

test('cross-group cycle blocks downstream ticket in the other group', () => {
  const exp1 = makeIssue(1, { kind: 'exploration', blockerIds: ['2'], cyclic: true });
  const exp2 = makeIssue(2, { kind: 'exploration', blockerIds: ['1'], cyclic: true });
  const imp1 = makeIssue(3, { kind: 'implementation', blockerIds: ['1'], waiting: ['1'] });
  const imp2 = makeIssue(4, { kind: 'implementation', actionable: true });

  const all = [exp1, exp2, imp1, imp2];
  const impLayers = computeGraphLayers([imp1, imp2], all);

  assert.deepEqual(
    impLayers.map(layer => ({ level: layer.level, ids: layer.items.map(i => i.id) })),
    [
      { level: 0, ids: ['4'] },
      { level: -1, ids: ['3'] },
    ],
  );
});

test('non-cyclic cross-type prerequisite keeps implementation ticket at layer 0 and layers downstream normally', () => {
  const exp = makeIssue(1, { kind: 'exploration', complete: true, status: 'resolved' });
  const imp1 = makeIssue(2, { kind: 'implementation', blockerIds: ['1'], actionable: true });
  const imp2 = makeIssue(3, { kind: 'implementation', blockerIds: ['2'], waiting: ['2'] });

  const all = [exp, imp1, imp2];
  const impLayers = computeGraphLayers([imp1, imp2], all);

  assert.deepEqual(
    impLayers.map(layer => ({ level: layer.level, title: layer.title, ids: layer.items.map(i => i.id) })),
    [
      { level: 0, title: '起点与外部前置', ids: ['2'] },
      { level: 1, title: '第 2 层', ids: ['3'] },
    ],
  );
});

test('collectCrossDependencies surfaces source group, status, and clickable doc references', () => {
  const exp = makeIssue(1, { kind: 'exploration', name: '探索原型', complete: true, status: 'resolved' });
  const imp = makeIssue(2, { kind: 'implementation', name: '正式落地', blockerIds: ['1'], status: 'needs-triage', ready: false });
  const expBlocked = makeIssue(3, { kind: 'exploration', name: '后续调研', blockerIds: ['2'], waiting: ['2'] });

  const cross = collectCrossDependencies([exp, imp, expBlocked], { 'needs-triage': '待分流' });
  assert.equal(cross.length, 2);

  assert.equal(cross[0].sourceLabel, '探索票');
  assert.equal(cross[0].targetLabel, '实施票');
  assert.equal(cross[0].blocker.path, exp.path);
  assert.equal(cross[0].blockerStatus.label, '已解决');
  assert.equal(cross[0].blockerStatus.tone, 'green');

  assert.equal(cross[1].sourceLabel, '实施票');
  assert.equal(cross[1].targetLabel, '探索票');
  assert.equal(cross[1].blocker.path, imp.path);
  assert.equal(cross[1].blockerStatus.label, '待分流');
});

test('computeDependencyChain highlights transitive upstream, downstream, and edges while excluding shortcuts and unrelated nodes', () => {
  // 1 -> 2 -> 3 -> 4, plus shortcut 1 -> 3, plus unrelated 5 -> 6
  const issues = [
    makeIssue(1),
    makeIssue(2, { blockerIds: ['1'] }),
    makeIssue(3, { blockerIds: ['2', '1'] }),
    makeIssue(4, { blockerIds: ['3'] }),
    makeIssue(5),
    makeIssue(6, { blockerIds: ['5'] }),
  ];

  const chain = computeDependencyChain(issues, '2');
  assert.ok(chain);
  assert.deepEqual([...chain.upstream], ['1']);
  assert.deepEqual([...chain.downstream].sort(), ['3', '4']);
  assert.deepEqual([...chain.upstreamEdges], ['1->2']);
  assert.deepEqual([...chain.downstreamEdges].sort(), ['2->3', '3->4']);
  assert.equal(chain.upstreamEdges.has('1->3'), false);
  assert.equal(chain.downstreamEdges.has('1->3'), false);
  assert.equal(chain.upstream.has('5'), false);
  assert.equal(chain.downstream.has('6'), false);
});

test('computeDependencyChain terminates cleanly on cycles and includes cycle peers and downstream nodes', () => {
  const issues = [
    makeIssue(1, { blockerIds: ['2'], cyclic: true }),
    makeIssue(2, { blockerIds: ['1'], cyclic: true }),
    makeIssue(3, { blockerIds: ['1'], waiting: ['1'] }),
  ];

  const chain = computeDependencyChain(issues, '1');
  assert.ok(chain);
  assert.deepEqual([...chain.upstream], ['2']);
  assert.deepEqual([...chain.downstream].sort(), ['2', '3']);
  assert.ok(chain.upstreamEdges.has('2->1'));
  assert.ok(chain.downstreamEdges.has('1->2'));
  assert.ok(chain.downstreamEdges.has('1->3'));
});

test('issueStatusMeta matches expected labels and tones', () => {
  assert.deepEqual(issueStatusMeta(makeIssue(1, { acceptance: true })), { label: '待人工验收', tone: 'amber' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { decision: true })), { label: '待拍板', tone: 'purple' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { complete: true, kind: 'implementation' })), { label: '已完成', tone: 'green' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { complete: true, kind: 'exploration' })), { label: '已解决', tone: 'green' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { cyclic: true })), { label: '依赖待核对', tone: 'amber' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { unknown: ['9'] })), { label: '依赖待核对', tone: 'amber' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { unresolvedDependency: true })), { label: '依赖待核对', tone: 'amber' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { waiting: ['2'] })), { label: '有阻塞', tone: 'red' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { active: true })), { label: '推进中', tone: 'blue' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { active: true, status: 'claimed' })), { label: '已领取', tone: 'blue' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { progressing: true })), { label: '已记录进展', tone: 'blue' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { actionable: true })), { label: '可开工', tone: 'cyan' });
  assert.deepEqual(
    issueStatusMeta(makeIssue(1, { status: 'open', canonicalStatus: 'needs-triage', ready: false }), { open: '待推进', 'needs-triage': '待分流' }),
    { label: '待分流', tone: '' },
  );
  assert.deepEqual(
    issueStatusMeta(makeIssue(1, { status: 'custom-skip', canonicalStatus: 'wontfix', cancelled: true }), { wontfix: '不实施' }),
    { label: '不实施', tone: '' },
  );
  assert.deepEqual(
    issueStatusMeta(makeIssue(1, { status: '', cancelled: true })),
    { label: '已取消', tone: '' },
  );
});

test('task statuses share one ordered table of labels and tones, and an unknown status reads as unmarked', () => {
  assert.deepEqual(TASK_STATUSES.map(({ id, label, tone }) => [id, label, tone]), [
    ['not-started', '待开始', 'red'],
    ['in-progress', '开发中', 'amber'],
    ['paused', '暂停', 'purple'],
    ['done', '已完成', 'green'],
    ['cancelled', '已取消', ''],
    ['unmarked', '未标注', ''],
  ]);
  for (const { id } of TASK_STATUSES) assert.equal(taskStatusMeta(id).id, id);
  for (const unknown of ['awaiting-review', '', undefined, null]) {
    assert.equal(taskStatusMeta(unknown).id, 'unmarked', String(unknown) + ' reads as unmarked');
  }
});

test('clampZoom handles valid values, bounds, negative values, and non-finite inputs', () => {
  assert.equal(clampZoom(1), 1);
  assert.equal(clampZoom(0.45), 0.45);
  assert.equal(clampZoom(1.6), 1.6);
  assert.equal(clampZoom(0.1), 0.45);
  assert.equal(clampZoom(-2), 0.45);
  assert.equal(clampZoom(3.2), 1.6);
  assert.equal(clampZoom(NaN), 1);
  assert.equal(clampZoom(Infinity), 1.6);
  assert.equal(clampZoom(-Infinity), 0.45);
  assert.equal(clampZoom(null), 1);
});

test('computeFitZoom fits large graphs within viewport without upscaling small graphs', () => {
  assert.equal(
    computeFitZoom({ contentWidth: 500, contentHeight: 300, viewportWidth: 900, viewportHeight: 700 }),
    1,
  );
  assert.equal(
    computeFitZoom({ contentWidth: 1600, contentHeight: 600, viewportWidth: 848, viewportHeight: 700, padding: 24 }),
    0.5,
  );
  assert.equal(
    computeFitZoom({ contentWidth: 3000, contentHeight: 2000, viewportWidth: 400, viewportHeight: 300 }),
    0.45,
  );
});

test('computeRoutedEdgePath preserves adjacent bezier, staggers same-column edges, and routes around multi-layer obstacles', () => {
  const col0 = { left: 20, top: 80, width: 272, height: 140 };
  const col1Top = { left: 338, top: 60, width: 272, height: 140 };
  const col1Low = { left: 338, top: 260, width: 272, height: 140 };
  const col2 = { left: 656, top: 80, width: 272, height: 140 };

  const adjacent = computeRoutedEdgePath({
    source: col0,
    target: col1Top,
    obstacles: [col1Low, col2],
  });
  assert.equal(adjacent.mode, 'bezier');
  assert.equal(adjacent.routed, false);

  const sameCol0 = computeRoutedEdgePath({
    source: col1Top,
    target: col1Low,
    obstacles: [],
    laneIndex: 0,
  });
  const sameCol1 = computeRoutedEdgePath({
    source: col1Top,
    target: col1Low,
    obstacles: [],
    laneIndex: 1,
  });
  assert.equal(sameCol0.mode, 'bezier');
  assert.ok(sameCol1.points[1].x > sameCol0.points[1].x);

  const routedTop = computeRoutedEdgePath({
    source: col0,
    target: col2,
    obstacles: [col1Top],
    laneIndex: 0,
  });
  assert.equal(routedTop.mode, 'routed');
  assert.equal(routedTop.routed, true);
  assert.equal(routedTop.channel, 'top');
  assert.ok(routedTop.channelY < col1Top.top);

  const col1Tall = { left: 338, top: 10, width: 272, height: 230 };
  const col0Low = { left: 20, top: 160, width: 272, height: 140 };
  const col2Low = { left: 656, top: 160, width: 272, height: 140 };
  const routedBottom = computeRoutedEdgePath({
    source: col0Low,
    target: col2Low,
    obstacles: [col1Tall],
    laneIndex: 0,
  });
  assert.equal(routedBottom.mode, 'routed');
  assert.equal(routedBottom.channel, 'bottom');
  assert.ok(routedBottom.channelY > col1Tall.top + col1Tall.height);

  const lane1 = computeRoutedEdgePath({ source: col0Low, target: col2Low, obstacles: [col1Tall], laneIndex: 1 });
  const lane2 = computeRoutedEdgePath({ source: col0Low, target: col2Low, obstacles: [col1Tall], laneIndex: 2 });
  assert.ok(lane1.channelY > routedBottom.channelY);
  assert.ok(lane2.channelY > lane1.channelY);
});

test('computeDragOffset converts screen delta to logical coordinates across zoom scales', () => {
  assert.deepEqual(computeDragOffset({ x: 10, y: 20 }, 30, -15, 0.5), { x: 70, y: -10 });
  assert.deepEqual(computeDragOffset({ x: 10, y: 20 }, 30, -15, 1), { x: 40, y: 5 });
  assert.deepEqual(computeDragOffset({ x: 0, y: 0 }, 45, 30, 1.5), { x: 30, y: 20 });
});

test('English mode localizes status meta, live task statuses, exploration types, cross-source labels, and graph layers', () => {
  setLocale('en');
  assert.deepEqual(issueStatusMeta(makeIssue(1, { acceptance: true })), { label: 'Awaiting acceptance', tone: 'amber' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { decision: true })), { label: 'Awaiting decision', tone: 'purple' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { waiting: ['2'] })), { label: 'Blocked', tone: 'red' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { active: true })), { label: 'In progress', tone: 'blue' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { active: true, status: 'claimed' })), { label: 'Claimed', tone: 'blue' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { active: true, status: '已认领' })), { label: 'Claimed', tone: 'blue' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { cyclic: true })), { label: 'Check dependencies', tone: 'amber' });
  assert.deepEqual(issueStatusMeta(makeIssue(1, { actionable: true })), { label: 'Ready to start', tone: 'cyan' });

  assert.deepEqual(TASK_STATUSES.map(({ id, label, tone }) => [id, label, tone]), [
    ['not-started', 'Not started', 'red'],
    ['in-progress', 'In development', 'amber'],
    ['paused', 'Paused', 'purple'],
    ['done', 'Done', 'green'],
    ['cancelled', 'Cancelled', ''],
    ['unmarked', 'Unmarked', ''],
  ]);
  assert.equal(taskStatusMeta('unknown').label, 'Unmarked');

  const research = issueTypeMeta('Research');
  assert.equal(research.label, 'Research');
  assert.equal(research.division, 'Background capable');
  assert.equal(issueTypeMeta('custom-type').label, 'Other type');
  assert.equal(crossSourceLabel(makeIssue(1, { kind: 'exploration', type: 'research' })), 'From Exploration · Research');
  assert.equal(crossSourceLabel(makeIssue(1, { kind: 'implementation' })), 'From Implementation');

  const layers = computeGraphLayers([
    makeIssue(1),
    makeIssue(2, { blockerIds: ['1'] }),
    makeIssue(3, { blockerIds: ['2'], cyclic: true }),
  ]);
  assert.deepEqual(layers.map(layer => layer.title), ['Start & external prerequisites', 'Layer 2', 'Cycle & downstream to check']);

  const cross = collectCrossDependencies([
    makeIssue(1, { kind: 'exploration', complete: true }),
    makeIssue(2, { kind: 'implementation', blockerIds: ['1'] }),
  ]);
  assert.equal(cross[0].sourceLabel, 'Exploration');
  assert.equal(cross[0].targetLabel, 'Implementation');
  assert.equal(cross[0].blockerStatus.label, 'Resolved');

  setLocale('zh-CN');
  assert.equal(TASK_STATUSES[0].label, '待开始');
  assert.equal(crossSourceLabel(makeIssue(1, { kind: 'exploration', type: 'research' })), '来自探索票 · 调研');
});
