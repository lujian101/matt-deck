import { isActionable, isCheckingIssueRecord, statusToken } from './actions.mjs';
import { t } from './i18n.mjs';

// Kept under its long-standing name for existing importers; the predicate
// itself lives in the shared judgment module.
export const isCheckingIssue = isCheckingIssueRecord;

export function issueStatusMeta(issue, statuses = {}) {
  if (issue.acceptance) return { label: t('status.awaitingAcceptance'), tone: 'amber' };
  if (issue.decision) return { label: t('status.awaitingDecision'), tone: 'purple' };
  if (issue.complete) return { label: issue.kind === 'exploration' ? t('status.resolved') : t('status.done'), tone: 'green' };
  if (issue.cancelled) return { label: statuses[issue.canonicalStatus] || statuses[issue.status] || t('status.cancelled'), tone: '' };
  if (isCheckingIssue(issue)) return { label: t('status.checking'), tone: 'amber' };
  if (issue.waiting?.length) return { label: t('status.blocked'), tone: 'red' };
  if (issue.active) return { label: /^(?:claimed|已认领)$/i.test(statusToken(issue)) ? t('status.claimed') : t('status.inProgress'), tone: 'blue' };
  if (issue.progressing) return { label: t('status.progressing'), tone: 'blue' };
  if (isActionable(issue)) return { label: t('status.actionable'), tone: 'cyan' };
  return { label: statuses[issue.canonicalStatus] || statuses[issue.status] || issue.status || t('common.unrecordedStatus'), tone: '' };
}

// Standard exploration ticket types: raw `Type:` value (matched case-insensitively),
// localized label, human/agent division of labor and tone. Getters keep exported
// metadata live when the active locale changes without rebuilding references.
const ISSUE_TYPES = [
  { id: 'research', get label() { return t('ticketType.research'); }, get division() { return t('ticketType.researchDivision'); }, tone: 'green' },
  { id: 'prototype', get label() { return t('ticketType.prototype'); }, get division() { return t('ticketType.needsHuman'); }, tone: 'amber' },
  { id: 'grilling', get label() { return t('ticketType.grilling'); }, get division() { return t('ticketType.needsHuman'); }, tone: 'amber' },
  { id: 'task', get label() { return t('ticketType.task'); }, get division() { return t('ticketType.depends'); }, tone: 'blue' },
];

/**
 * Type lookup for a ticket's raw `Type:` value. Standard types return their label,
 * division of labor and tone; any other non-empty value is labelled as another type
 * and keeps its text in `value`; an empty value returns null so no badge is shown.
 * This is display only and does not decide whether a ticket is an exploration ticket.
 */
export function issueTypeMeta(type) {
  const value = String(type ?? '').trim();
  if (!value) return null;
  return ISSUE_TYPES.find(item => item.id === value.toLowerCase())
    ?? { id: '', label: t('ticketType.other'), division: '', tone: '', value };
}

// Task board statuses in display order. The status of a task row follows the
// coloured dot opening its status cell; `unmarked` is a row whose cell opens
// with no known dot. Tones are the badge tone classes of the stylesheet.
export const TASK_STATUSES = [
  { id: 'not-started', get label() { return t('taskStatus.notStarted'); }, tone: 'red' },
  { id: 'in-progress', get label() { return t('taskStatus.inProgress'); }, tone: 'amber' },
  { id: 'paused', get label() { return t('taskStatus.paused'); }, tone: 'purple' },
  { id: 'done', get label() { return t('taskStatus.done'); }, tone: 'green' },
  { id: 'cancelled', get label() { return t('taskStatus.cancelled'); }, tone: '' },
  { id: 'unmarked', get label() { return t('taskStatus.unmarked'); }, tone: '' },
];

/**
 * Label and tone of a task board status. A status the workbench does not know
 * reads as unmarked, so a row is never left without a badge.
 */
export function taskStatusMeta(status) {
  return TASK_STATUSES.find(item => item.id === status) ?? TASK_STATUSES[TASK_STATUSES.length - 1];
}

/**
 * Source annotation of a blocker from the other ticket kind, e.g. "来自探索票 · 调研".
 * The type name follows the kind when the blocker has one; custom types show their value.
 */
export function crossSourceLabel(issue) {
  const meta = issueTypeMeta(issue.type);
  const typeName = meta?.id ? meta.label : meta?.value;
  const kind = issue.kind === 'exploration' ? t('graph.explorationTicket') : t('graph.implementationTicket');
  return t('graph.crossSource', { kind }) + (typeName ? ' · ' + typeName : '');
}

export function levelTitle(level) {
  if (level < 0) return t('graph.levelCycle');
  return level ? t('graph.levelN', { level: level + 1 }) : t('graph.levelStart');
}

/**
 * Layer tickets for the dependency graph.
 * Any ticket that is cyclic, part of an unflagged cycle, or directly/transitively
 * blocked by a cyclic ticket (within `issues` or across `allIssues`) is placed in
 * level -1 ("循环依赖及下游待核对") rather than falling into layer 0.
 */
export function computeGraphLayers(issues, allIssues = issues) {
  const allById = new Map(allIssues.map(issue => [issue.id, issue]));
  const byId = new Map(issues.map(issue => [issue.id, issue]));

  const cycleMemo = new Map();
  const cycleVisiting = new Set();
  function isCycleAffected(id) {
    if (cycleMemo.has(id)) return cycleMemo.get(id);
    const item = allById.get(id);
    if (!item) return false;
    if (item.cyclic || cycleVisiting.has(id)) {
      cycleMemo.set(id, true);
      return true;
    }
    cycleVisiting.add(id);
    let affected = false;
    for (const blockerId of item.blockerIds ?? []) {
      if (allById.has(blockerId) && isCycleAffected(blockerId)) {
        affected = true;
        break;
      }
    }
    cycleVisiting.delete(id);
    cycleMemo.set(id, affected);
    return affected;
  }

  const depths = new Map();
  function depth(issue) {
    if (depths.has(issue.id)) return depths.get(issue.id);
    if (isCycleAffected(issue.id)) {
      depths.set(issue.id, -1);
      return -1;
    }
    let level = 0;
    for (const blockerId of issue.blockerIds ?? []) {
      if (!byId.has(blockerId)) continue;
      const parentDepth = depth(byId.get(blockerId));
      if (parentDepth < 0) {
        level = -1;
        break;
      }
      level = Math.max(level, 1 + parentDepth);
    }
    depths.set(issue.id, level);
    return level;
  }

  const grouped = Map.groupBy(issues, depth);
  return [...grouped]
    .sort(([a], [b]) => (a < 0 ? Infinity : a) - (b < 0 ? Infinity : b))
    .map(([level, items]) => ({ level, title: levelTitle(level), isCycle: level < 0, items }));
}

export function collectCrossDependencies(issues, statuses = {}) {
  const byId = new Map(issues.map(issue => [issue.id, issue]));
  const cross = [];
  for (const issue of issues) {
    for (const blockerId of issue.blockerIds ?? []) {
      const blocker = byId.get(blockerId);
      if (!blocker || blocker.kind === issue.kind) continue;
      cross.push({
        issue,
        blocker,
        sourceLabel: blocker.kind === 'exploration' ? t('graph.explorationTicket') : t('graph.implementationTicket'),
        targetLabel: issue.kind === 'exploration' ? t('graph.explorationTicket') : t('graph.implementationTicket'),
        blockerStatus: issueStatusMeta(blocker, statuses),
      });
    }
  }
  return cross;
}

/**
 * Compute all transitive upstream prerequisites, downstream dependents,
 * and connecting directed edges ("sourceId->targetId") for `focusId`.
 */
export function computeDependencyChain(issues, focusId) {
  const byId = new Map(issues.map(issue => [issue.id, issue]));
  if (!byId.has(focusId)) return null;

  const dependents = new Map();
  for (const issue of issues) {
    for (const blockerId of issue.blockerIds ?? []) {
      if (!byId.has(blockerId)) continue;
      let list = dependents.get(blockerId);
      if (!list) {
        list = new Set();
        dependents.set(blockerId, list);
      }
      list.add(issue.id);
    }
  }

  const upstream = new Set();
  const upstreamEdges = new Set();
  const upQueue = [focusId];
  const upVisited = new Set([focusId]);
  while (upQueue.length) {
    const currentId = upQueue.shift();
    const current = byId.get(currentId);
    for (const blockerId of current?.blockerIds ?? []) {
      if (!byId.has(blockerId)) continue;
      upstreamEdges.add(blockerId + '->' + currentId);
      if (blockerId !== focusId) upstream.add(blockerId);
      if (!upVisited.has(blockerId)) {
        upVisited.add(blockerId);
        upQueue.push(blockerId);
      }
    }
  }

  const downstream = new Set();
  const downstreamEdges = new Set();
  const downQueue = [focusId];
  const downVisited = new Set([focusId]);
  while (downQueue.length) {
    const currentId = downQueue.shift();
    for (const depId of dependents.get(currentId) ?? []) {
      downstreamEdges.add(currentId + '->' + depId);
      if (depId !== focusId) downstream.add(depId);
      if (!downVisited.has(depId)) {
        downVisited.add(depId);
        downQueue.push(depId);
      }
    }
  }

  return { focusId, upstream, downstream, upstreamEdges, downstreamEdges };
}

/**
 * Clamp a canvas zoom factor into [min, max] with 2-decimal stability.
 */
export function clampZoom(zoom, { min = 0.45, max = 1.6 } = {}) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (zoom === Infinity) return hi;
  if (zoom === -Infinity) return lo;
  const fallback = Math.min(hi, Math.max(lo, 1));
  if (zoom === null || zoom === undefined || typeof zoom === 'boolean') return Math.round(fallback * 100) / 100;
  const num = Number(zoom);
  if (!Number.isFinite(num)) return Math.round(fallback * 100) / 100;
  const clamped = Math.min(hi, Math.max(lo, num));
  return Math.round(clamped * 100) / 100;
}

/**
 * Compute an overview zoom ratio fitting logical content into the scroll viewport without upscaling small graphs.
 */
export function computeFitZoom({
  contentWidth,
  contentHeight,
  viewportWidth,
  viewportHeight,
  padding = 24,
  min = 0.45,
  max = 1,
} = {}) {
  if (!(contentWidth > 0) || !(contentHeight > 0) || !(viewportWidth > 0) || !(viewportHeight > 0)) {
    return clampZoom(1, { min, max });
  }
  const availW = Math.max(1, viewportWidth - padding * 2);
  const availH = Math.max(1, viewportHeight - padding * 2);
  const ratio = Math.min(availW / contentWidth, availH / contentHeight, max);
  return clampZoom(ratio, { min, max });
}

function normalizeRect(rect) {
  const left = Number(rect?.left ?? 0);
  const top = Number(rect?.top ?? 0);
  const width = Number.isFinite(rect?.width)
    ? rect.width
    : Math.max(0, Number(rect?.right ?? left) - left);
  const height = Number.isFinite(rect?.height)
    ? rect.height
    : Math.max(0, Number(rect?.bottom ?? top) - top);
  const right = Number.isFinite(rect?.right) ? rect.right : left + width;
  const bottom = Number.isFinite(rect?.bottom) ? rect.bottom : top + height;
  return { left, top, right, bottom, width, height };
}

/**
 * Compute an edge path in logical canvas coordinates, routing around intermediate obstacle cards on multi-layer hops.
 */
export function computeRoutedEdgePath({
  source,
  target,
  obstacles = [],
  laneIndex = 0,
  isSelf = false,
  arrow = 7,
} = {}) {
  const s = normalizeRect(source);
  const t = normalizeRect(target);
  const lane = Math.max(0, Number.isFinite(laneIndex) ? laneIndex : 0);

  if (isSelf || Math.abs(s.left - t.left) < 16) {
    const goingDown = s.top <= t.top;
    const x1 = s.right;
    const x2 = t.right;
    const y1 = s.top + Math.min(isSelf ? 28 : goingDown ? 32 : 44, s.height / 2);
    const y2 = t.top + Math.min(isSelf ? 48 : goingDown ? 44 : 32, t.height / 2);
    const ctrlX = Math.max(x1, x2) + (isSelf ? 20 : goingDown ? 17 : 25) + lane * 10;
    const endX = x2 + (arrow - 2);
    return {
      mode: 'bezier',
      routed: false,
      channel: 'sameCol',
      points: [
        { x: x1, y: y1 },
        { x: ctrlX, y: y1 },
        { x: ctrlX, y: y2 },
        { x: endX, y: y2 },
      ],
      tip: { x: x2, y: y2, backX: x2 + arrow },
    };
  }

  const forward = s.right < t.left;
  const x1 = forward ? s.right : s.left;
  const y1 = s.top + Math.min(38, s.height / 2);
  const x2 = forward ? t.left : t.right;
  const y2 = t.top + Math.min(38, t.height / 2);
  const endX = forward ? x2 - (arrow - 2) : x2 + (arrow - 2);
  const backX = forward ? x2 - arrow : x2 + arrow;

  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const inSpan = (Array.isArray(obstacles) ? obstacles : [])
    .map(normalizeRect)
    .filter(obs => obs.width > 0 && obs.height > 0 && obs.right > minX + 4 && obs.left < maxX - 4);

  const bandTop = Math.min(y1, y2) - 10;
  const bandBottom = Math.max(y1, y2) + 10;
  const blocked = inSpan.some(obs => obs.bottom > bandTop && obs.top < bandBottom);

  if (!blocked) {
    const mid = (x1 + x2) / 2;
    return {
      mode: 'bezier',
      routed: false,
      channel: 'direct',
      points: [
        { x: x1, y: y1 },
        { x: mid, y: y1 },
        { x: mid, y: y2 },
        { x: endX, y: y2 },
      ],
      tip: { x: x2, y: y2, backX },
    };
  }

  const minTop = Math.min(...inSpan.map(obs => obs.top));
  const maxBottom = Math.max(...inSpan.map(obs => obs.bottom));
  const minObsLeft = Math.min(...inSpan.map(obs => obs.left));
  const maxObsRight = Math.max(...inSpan.map(obs => obs.right));
  const margin = 16 + lane * 10;
  const topY = minTop - margin;
  const bottomY = maxBottom + margin;
  const topDist = Math.abs(y1 - topY) + Math.abs(y2 - topY);
  const bottomDist = Math.abs(y1 - bottomY) + Math.abs(y2 - bottomY);
  const useTop = topY >= 6 && topDist <= bottomDist;
  const channel = useTop ? 'top' : 'bottom';
  const channelY = useTop ? topY : bottomY;

  const stagger = (lane % 3) * 4;
  let exitX;
  let enterX;
  if (forward) {
    const gapLeft = Math.max(12, minObsLeft - x1);
    const gapRight = Math.max(12, x2 - maxObsRight);
    exitX = Math.min(x1 + Math.min(22, gapLeft * 0.65) + stagger, minObsLeft - 4);
    if (exitX <= x1 + 4) exitX = (x1 + minObsLeft) / 2;
    enterX = Math.max(x2 - Math.min(22, gapRight * 0.65) - stagger, maxObsRight + 4);
    if (enterX >= x2 - 4) enterX = (maxObsRight + x2) / 2;
  } else {
    const gapRight = Math.max(12, x1 - maxObsRight);
    const gapLeft = Math.max(12, minObsLeft - x2);
    exitX = Math.max(x1 - Math.min(22, gapRight * 0.65) - stagger, maxObsRight + 4);
    if (exitX >= x1 - 4) exitX = (x1 + maxObsRight) / 2;
    enterX = Math.min(x2 + Math.min(22, gapLeft * 0.65) + stagger, minObsLeft - 4);
    if (enterX <= x2 + 4) enterX = (minObsLeft + x2) / 2;
  }

  return {
    mode: 'routed',
    routed: true,
    channel,
    channelY,
    points: [
      { x: x1, y: y1 },
      { x: exitX, y: y1 },
      { x: exitX, y: channelY },
      { x: enterX, y: channelY },
      { x: enterX, y: y2 },
      { x: endX, y: y2 },
    ],
    tip: { x: x2, y: y2, backX },
  };
}

/**
 * Convert pointer delta in screen pixels to logical canvas card offset at the given zoom ratio.
 */
export function computeDragOffset(baseOffset = { x: 0, y: 0 }, deltaX = 0, deltaY = 0, zoom = 1) {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const baseX = Number.isFinite(baseOffset?.x) ? baseOffset.x : 0;
  const baseY = Number.isFinite(baseOffset?.y) ? baseOffset.y : 0;
  return {
    x: Math.round((baseX + (Number(deltaX) || 0) / scale) * 100) / 100,
    y: Math.round((baseY + (Number(deltaY) || 0) / scale) * 100) / 100,
  };
}
