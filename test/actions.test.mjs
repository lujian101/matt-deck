import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ISSUE_ACTION_IDS,
  awaitsHumanIssue,
  isActionable,
  issueAction,
  needsStatusReview,
  parseTicketRef,
  statusToken,
  ticketRef,
} from '../public/actions.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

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
    progressing: false,
    progressReason: '',
    hasImplementationRecord: false,
    criteria: { checked: 0, total: 0 },
    ...overrides,
  };
}

test('statusToken prefers the canonical mapped status and drops parenthetical notes', () => {
  assert.equal(statusToken(makeIssue({ status: '可实施（回归中）', canonicalStatus: 'ready-for-agent' })), 'ready-for-agent');
  assert.equal(statusToken(makeIssue({ status: 'Ready（等待窗口）' })), 'Ready');
  assert.equal(statusToken(makeIssue({ status: '' })), '');
});

test('a plain ready-for-agent ticket with clear prerequisites is actionable', () => {
  const issue = makeIssue();
  assert.equal(isActionable(issue), true);
  assert.deepEqual(issueAction(issue), {
    id: 'actionable',
    label: '可开工',
    reasons: ['前置均已满足，可直接开工'],
  });
});

test('ready-for-human waits for a person even without any blocker', () => {
  const issue = makeIssue({ status: 'ready-for-human', canonicalStatus: 'ready-for-human', ready: true });
  assert.equal(awaitsHumanIssue(issue), true);
  assert.equal(isActionable(issue), false);
  const action = issueAction(issue);
  assert.equal(action.id, 'awaiting-human');
  assert.equal(action.label, '待人工处理');
  assert.match(action.reasons[0], /待人工/);
});

test('tickets lacking a clear actionable basis never enter the actionable list', () => {
  for (const status of ['needs-triage', 'needs-info', 'blocked-info', '审查中', '']) {
    const issue = makeIssue({ status, ready: false });
    assert.equal(isActionable(issue), false, 'status ' + JSON.stringify(status));
    assert.equal(issueAction(issue).id, 'idle', 'status ' + JSON.stringify(status));
  }
  assert.match(issueAction(makeIssue({ status: 'blocked-info', ready: false })).reasons[0], /blocked-info/);
});

test('claimed, completed, cancelled and progressing tickets are not actionable', () => {
  assert.equal(isActionable(makeIssue({ active: true, ready: false, status: 'in-progress', canonicalStatus: 'in-progress' })), false);
  assert.equal(issueAction(makeIssue({ active: true, ready: false, status: 'in-progress', canonicalStatus: 'in-progress' })).id, 'claimed');
  assert.equal(issueAction(makeIssue({ complete: true, ready: false, status: 'resolved' })).label, '已完成');
  assert.equal(issueAction(makeIssue({ complete: true, ready: false, status: 'resolved', kind: 'exploration' })).label, '已解决');
  assert.equal(issueAction(makeIssue({ cancelled: true, ready: false, status: 'wontfix', canonicalStatus: 'wontfix' })).id, 'cancelled');
  const progressing = makeIssue({ progressing: true, progressReason: '进度回执：已改完一半' });
  assert.equal(isActionable(progressing), false);
  assert.equal(issueAction(progressing).label, '已记录进展');
  assert.deepEqual(issueAction(progressing).reasons, ['进度回执：已改完一半']);
  assert.equal(issueAction(makeIssue({ active: true, progressing: true })).id, 'claimed');
});

test('unfinished known prerequisites make the ticket wait and name the blocker state', () => {
  const sibling = makeIssue({ id: '2', name: '补齐配置入口', status: 'in-progress', canonicalStatus: 'in-progress', active: true, ready: false });
  const issue = makeIssue({ waiting: ['2'] });
  assert.equal(isActionable(issue), false);
  const action = issueAction(issue, { issues: [issue, sibling] });
  assert.equal(action.id, 'waiting');
  assert.equal(action.label, '等前置');
  assert.match(action.reasons[0], /#2「补齐配置入口」/);
  assert.match(action.reasons[0], /已领取/);
});

test('missing, unresolvable and cyclic dependencies all read as 依赖待核对', () => {
  const missing = makeIssue({ unknown: ['7'] });
  assert.equal(issueAction(missing).id, 'checking');
  assert.match(issueAction(missing).reasons[0], /#7 未找到/);

  const unresolvable = makeIssue({ unresolvedDependency: true });
  assert.equal(issueAction(unresolvable).id, 'checking');
  assert.match(issueAction(unresolvable).reasons[0], /无法识别/);

  const cyclic = makeIssue({ cyclic: true });
  assert.equal(issueAction(cyclic).id, 'checking');
  assert.match(issueAction(cyclic).reasons[0], /循环/);

  assert.equal(isActionable(missing), false);
  assert.equal(isActionable(unresolvable), false);
  assert.equal(isActionable(cyclic), false);
});

test('acceptance and decision requests take precedence and read as human actions', () => {
  assert.equal(issueAction(makeIssue({ acceptance: true })).id, 'awaiting-acceptance');
  assert.equal(issueAction(makeIssue({ decision: true })).id, 'awaiting-decision');
  assert.equal(issueAction(makeIssue({ acceptance: true })).label, '待人工验收');
  assert.equal(issueAction(makeIssue({ decision: true })).label, '待拍板');
});

test('recorded tickets with a ready status read as 状态待核对 and leave the actionable list', () => {
  const issue = makeIssue({ status: 'open', hasImplementationRecord: true });
  assert.equal(needsStatusReview(issue), true);
  assert.equal(isActionable(issue), false);
  const action = issueAction(issue);
  assert.equal(action.id, 'awaiting-review');
  assert.equal(action.label, '状态待核对');
  assert.deepEqual(action.reasons, ['正文已有实施或验收记录，状态仍为「open」，请核对是否未回写']);
});

test('recorded ready-for-human tickets keep awaiting-human and explain the record', () => {
  const issue = makeIssue({ status: 'ready-for-human', canonicalStatus: 'ready-for-human', ready: true, hasImplementationRecord: true });
  const action = issueAction(issue);
  assert.equal(action.id, 'awaiting-human');
  assert.deepEqual(action.reasons, [
    '状态为待人工，需人工先作决定或执行人工步骤',
    '正文已有实施或验收记录，待人工验收或确认',
  ]);
});

test('recorded tickets keep blocked, claimed and progressing states while noting the record', () => {
  const blocker = makeIssue({ id: '2', name: '前置', complete: true, ready: false });
  const waiting = makeIssue({ status: 'open', waiting: ['2'], hasImplementationRecord: true });
  const waitingAction = issueAction(waiting, { issues: [waiting, blocker] });
  assert.equal(waitingAction.id, 'waiting');
  assert.equal(waitingAction.reasons.length, 2);
  assert.match(waitingAction.reasons[1], /实施或验收记录/);

  const progressing = issueAction(makeIssue({ progressing: true, progressReason: '进度回执：已改完', hasImplementationRecord: true }));
  assert.equal(progressing.id, 'progressing');
  assert.deepEqual(progressing.reasons, ['进度回执：已改完', '正文已有实施或验收记录，状态仍为「ready-for-agent」，请核对是否未回写']);

  const complete = issueAction(makeIssue({ complete: true, status: 'done', hasImplementationRecord: true }));
  assert.equal(complete.id, 'done');
  assert.deepEqual(complete.reasons, ['票据已完成']);

  const cancelled = issueAction(makeIssue({ cancelled: true, status: 'wontfix', canonicalStatus: 'wontfix', hasImplementationRecord: true }));
  assert.equal(cancelled.id, 'cancelled');
  assert.equal(cancelled.reasons.length, 1);
});

test('ticket references are unique per project and spec and round-trip', () => {
  const ref = ticketRef('deck', '.scratch/agent-project-manager', '01');
  assert.equal(ref, 'deck:.scratch/agent-project-manager#01');
  assert.deepEqual(parseTicketRef(ref), { projectId: 'deck', featureId: '.scratch/agent-project-manager', issueId: '01' });
  assert.equal(parseTicketRef('deck:.scratch/agent-project-manager'), null);
  assert.equal(parseTicketRef('garbage'), null);
  // The same number under another spec is a different ticket.
  assert.notEqual(ticketRef('deck', '.scratch/agent-project-manager', '01'), ticketRef('deck', '.scratch/other', '01'));
});

test('every action id has a label and a filter entry', () => {
  for (const id of ISSUE_ACTION_IDS) {
    assert.notEqual(issueAction({ status: '' , id }).label ?? actionLabelOf(id), '', id);
  }
  function actionLabelOf(actionId) {
    return issueAction(makeIssue({ id: actionId })).label;
  }
});

test('English mode localizes every action label and judgment reason while preserving ids', () => {
  setLocale('en');
  assert.deepEqual(issueAction(makeIssue()), {
    id: 'actionable',
    label: 'Ready to start',
    reasons: ['All prerequisites met; ready to start'],
  });
  const sibling = makeIssue({ id: '2', name: 'Import pipeline', active: true, ready: false });
  const waiting = issueAction(makeIssue({ waiting: ['2', '9'] }), { issues: [sibling] });
  assert.equal(waiting.label, 'Waiting on blockers');
  assert.deepEqual(waiting.reasons, [
    'Waiting on prerequisite #2 "Import pipeline" (currently Claimed)',
    'Waiting on prerequisite #9 "Not found" (currently Not found)',
  ]);
  assert.deepEqual(issueAction(makeIssue({ unknown: ['7'] })).reasons, ['Prerequisite #7 not found']);
  assert.equal(issueAction(makeIssue({ cyclic: true })).reasons[0], 'Prerequisite dependencies form a cycle');
  assert.equal(issueAction(makeIssue({ unresolvedDependency: true })).reasons[0], 'Dependency entry could not be parsed; check the source reference');
  assert.equal(issueAction(makeIssue({ acceptance: true })).label, 'Awaiting acceptance');
  assert.equal(issueAction(makeIssue({ decision: true })).label, 'Awaiting decision');
  const recorded = issueAction(makeIssue({ status: 'open', hasImplementationRecord: true }));
  assert.equal(recorded.id, 'awaiting-review');
  assert.equal(recorded.label, 'Status needs review');
  assert.deepEqual(recorded.reasons, ['Implementation or acceptance record found while the status is still "open"; check whether it was not written back']);
  assert.equal(issueAction(makeIssue({ status: 'ready-for-human', canonicalStatus: 'ready-for-human' })).label, 'Needs human action');
  assert.equal(issueAction(makeIssue({ complete: true })).label, 'Done');
  assert.equal(issueAction(makeIssue({ complete: true, kind: 'exploration' })).label, 'Resolved');
  assert.equal(issueAction(makeIssue({ cancelled: true })).label, 'Cancelled');
  assert.equal(issueAction(makeIssue({ status: 'needs-triage', ready: false })).reasons[0], 'Status "needs-triage" has no clear actionable basis');

  setLocale('zh-CN');
  assert.equal(issueAction(makeIssue()).label, '可开工');
});
