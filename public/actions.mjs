// Shared ticket judgment used by the overview, the dependency graph and the
// local query command, so every surface reads one decision from the same
// parsed records. Pure functions only: the module runs in the browser, the
// desktop shell and plain Node.

import { getLocale, normalizeLocale, t } from './i18n.mjs';

// Status tokens that mean "ready to start". Unlike the catalog scan's broader
// `ready` set, the canonical ready-for-human role is deliberately excluded:
// a ticket waiting for a person never enters the actionable list.
const READY_PATTERN = /^(ready-for-agent|ready|open|todo|待开始)$/i;

// All current-action ids the shared judgment can return, also the allowed
// values of the query command's --action filter.
export const ISSUE_ACTION_IDS = Object.freeze([
  'actionable',
  'waiting',
  'checking',
  'awaiting-human',
  'awaiting-acceptance',
  'awaiting-decision',
  'awaiting-review',
  'claimed',
  'progressing',
  'done',
  'cancelled',
  'idle',
]);

// Status the way the workbench shows it: the mapped canonical status when
// there is one, otherwise the raw status; parenthetical notes are dropped.
export function statusToken(issue) {
  return String(issue?.canonicalStatus || issue?.status || '').replace(/\s*[（(].*$/, '').trim();
}

// A ticket whose canonical status is ready-for-human waits for a person to
// act first, so it is never actionable regardless of its dependencies.
export function awaitsHumanIssue(issue) {
  return statusToken(issue).toLowerCase() === 'ready-for-human';
}

export function isReadyIssue(issue) {
  return READY_PATTERN.test(statusToken(issue));
}

export function isCheckingIssueRecord(issue) {
  return Boolean(issue?.unknown?.length || issue?.cyclic || issue?.unresolvedDependency);
}

// A record exists in the body while the ticket status is not terminal: the
// work was likely done without writing the status line back. This is a review
// prompt only — never treated as completion and never releases downstream
// prerequisites.
export function needsStatusReview(issue) {
  return Boolean(issue?.hasImplementationRecord && !issue?.complete && !issue?.cancelled);
}

/**
 * The strict actionable predicate behind both the overview entry and the
 * query command: the status is an explicit ready signal (ready-for-human
 * excluded), nothing waits for a person, no prerequisite is unfinished,
 * missing, unresolvable or cyclic, and no one has claimed the ticket. A
 * ticket lacking a clear actionable basis (needs-triage, needs-info, an
 * unrecognised status) never qualifies.
 */
export function isActionable(issue) {
  return Boolean(issue)
    && isReadyIssue(issue)
    && !awaitsHumanIssue(issue)
    && !issue.acceptance
    && !issue.decision
    && !issue.active
    && !issue.complete
    && !issue.cancelled
    && !issue.progressing
    && !needsStatusReview(issue)
    && !(issue.waiting?.length)
    && !(issue.unknown?.length)
    && !issue.unresolvedDependency
    && !issue.cyclic;
}

function blockerActionLabel(blocker, siblings, locale) {
  const found = (siblings ?? []).find(item => String(item.id) === String(blocker));
  if (!found) return t('common.notFound', undefined, locale);
  return issueAction(found, { issues: siblings, locale }).label;
}

/**
 * Current action and its short reasons for one ticket. `issues` is the list
 * of sibling tickets of the same feature, used to name waiting prerequisites.
 * Reason text is written for direct display: the overview list, the dock and
 * the query command all render it verbatim in the active (or given) locale.
 */
export function issueAction(issue, { issues = [], locale } = {}) {
  const resolved = normalizeLocale(locale) || getLocale();
  const reasons = [];
  const reviewPending = needsStatusReview(issue);
  const statusText = statusToken(issue) || t('common.unrecorded', undefined, resolved);
  let id;
  if (issue.acceptance) {
    id = 'awaiting-acceptance';
    reasons.push(t('judgment.acceptanceRequested', undefined, resolved));
  } else if (issue.decision) {
    id = 'awaiting-decision';
    reasons.push(t('judgment.decisionRequested', undefined, resolved));
  } else if (issue.complete) {
    id = 'done';
    reasons.push(issue.kind === 'exploration' ? t('judgment.explorationResolved', undefined, resolved) : t('judgment.ticketCompleted', undefined, resolved));
  } else if (issue.cancelled) {
    id = 'cancelled';
    reasons.push(t('judgment.cancelledRecord', undefined, resolved));
  } else if (issue.unknown?.length) {
    id = 'checking';
    for (const blocker of issue.unknown) reasons.push(t('judgment.missingBlocker', { id: blocker }, resolved));
  } else if (issue.unresolvedDependency) {
    id = 'checking';
    reasons.push(t('judgment.unresolvedDependency', undefined, resolved));
  } else if (issue.cyclic) {
    id = 'checking';
    reasons.push(t('judgment.cyclicDependency', undefined, resolved));
  } else if (issue.waiting?.length) {
    id = 'waiting';
    for (const blocker of issue.waiting) {
      reasons.push(t('judgment.waitingOnBlocker', {
        id: blocker,
        name: blockerName(blocker, issues, resolved),
        status: blockerActionLabel(blocker, issues, resolved),
      }, resolved));
    }
  } else if (issue.active) {
    id = 'claimed';
    reasons.push(t('judgment.claimedActive', undefined, resolved));
  } else if (issue.progressing) {
    id = 'progressing';
    reasons.push(String(issue.progressReason || '').trim() || t('judgment.progressFallback', undefined, resolved));
  } else if (reviewPending && isReadyIssue(issue)) {
    id = 'awaiting-review';
    reasons.push(t('judgment.recordNeedsReview', { status: statusText }, resolved));
  } else if (isActionable(issue)) {
    id = 'actionable';
    reasons.push(t('judgment.readyToStart', undefined, resolved));
  } else if (awaitsHumanIssue(issue)) {
    id = 'awaiting-human';
    reasons.push(t('judgment.awaitsHuman', undefined, resolved));
  } else {
    id = 'idle';
    reasons.push(t('judgment.idleStatus', { status: statusText }, resolved));
  }
  if (reviewPending && id !== 'awaiting-review') {
    reasons.push(id === 'awaiting-human'
      ? t('judgment.recordAwaitingHumanAcceptance', undefined, resolved)
      : t('judgment.recordNeedsReview', { status: statusText }, resolved));
  }
  return { id, label: actionLabel(id, issue, resolved), reasons };
}

function blockerName(blocker, siblings, locale) {
  const found = (siblings ?? []).find(item => String(item.id) === String(blocker));
  return found ? found.name : t('common.notFound', undefined, locale);
}

export function actionLabel(id, issue = {}, locale = getLocale()) {
  switch (id) {
    case 'actionable': return t('status.actionable', undefined, locale);
    case 'waiting': return t('status.waiting', undefined, locale);
    case 'checking': return t('status.checking', undefined, locale);
    case 'awaiting-human': return t('status.awaitingHuman', undefined, locale);
    case 'awaiting-acceptance': return t('status.awaitingAcceptance', undefined, locale);
    case 'awaiting-decision': return t('status.awaitingDecision', undefined, locale);
    case 'awaiting-review': return t('status.awaitingReview', undefined, locale);
    case 'claimed': return t('status.claimed', undefined, locale);
    case 'progressing': return t('status.progressing', undefined, locale);
    case 'done': return issue.kind === 'exploration' ? t('status.resolved', undefined, locale) : t('status.done', undefined, locale);
    case 'cancelled': return t('status.cancelled', undefined, locale);
    default: return t('status.idle', undefined, locale);
  }
}

/**
 * Unique, machine-readable reference of one ticket inside the registration:
 * `projectId:featureId#ticketId`. Feature ids are project-relative tracker
 * paths, so the same ticket number under different specs never collides.
 */
export function ticketRef(projectId, featureId, issueId) {
  return String(projectId) + ':' + String(featureId) + '#' + String(issueId);
}

/** Inverse of ticketRef; null when the reference is malformed. */
export function parseTicketRef(ref) {
  const match = String(ref ?? '').match(/^([^:]+):([^#]+)#(\d+)$/);
  if (!match) return null;
  return { projectId: match[1], featureId: match[2], issueId: match[3] };
}
