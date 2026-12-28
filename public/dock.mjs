/**
 * Docked detail panel foundation: pure helpers shared by the browser frontend and
 * Node tests. No DOM access lives here — markup builders return HTML strings and
 * preference helpers accept a localStorage-like object, so the module stays
 * transport- and environment-agnostic. All markup is emitted without inline
 * styles or inline event handlers to hold the strict CSP.
 */

import { uiIcon } from './icons.mjs';
import { issueAction } from './actions.mjs';
import { compareStrings, formatDate, formatDateTime, t } from './i18n.mjs';
import { crossSourceLabel, issueStatusMeta, issueTypeMeta } from './graph.mjs';
import { OVERLAY_TONES, isOverlayLayerEnabled } from './overlays.mjs';
import { esc, pickCurrentFeature } from './search.mjs';

export const DOCK_STORAGE_KEY = 'matt-dock';
export const DOCK_MIN_WIDTH = 320;
export const DOCK_MAX_WIDTH = 1100;
export const DOCK_DEFAULT_WIDTH = 400;
export const DOCK_WIDE_QUERY = '(min-width: 881px)';
export const DETAIL_TYPES = Object.freeze(['doc', 'issue', 'bug', 'inbox', 'skill', 'config']);

/** Detail types backed by catalog records (tickets, bugs, inbox entries). */
export const isRecordDetailType = type => type === 'issue' || type === 'bug' || type === 'inbox';

const bugStatuses = {
  open: { get label() { return t('bugStatus.open'); }, tone: 'red' },
  investigating: { get label() { return t('bugStatus.investigating'); }, tone: 'blue' },
  fixing: { get label() { return t('bugStatus.fixing'); }, tone: 'purple' },
  feedback: { get label() { return t('bugStatus.feedback'); }, tone: 'amber' },
  fixed: { get label() { return t('bugStatus.fixed'); }, tone: 'green' },
  closed: { get label() { return t('bugStatus.closed'); }, tone: 'green' },
  wontfix: { get label() { return t('bugStatus.wontfix'); }, tone: '' },
};

/** Ordered bug lifecycle rendered as the status flow inside the bug detail body. */
export const BUG_FLOW = Object.freeze(['open', 'investigating', 'fixing', 'feedback', 'fixed']);

export function bugStatusMeta(status) {
  const raw = String(status ?? '').trim();
  const token = raw.replace(/\s*[（(].*$/, '').trim().toLowerCase();
  if (!token) return { label: t('common.unrecordedStatus'), tone: '' };
  return bugStatuses[token] ?? { label: raw, tone: '' };
}

/**
 * Serialize a panel selection as the trailing hash segments "type/encoded-path".
 * Returns '' for unknown types or empty paths so callers never emit broken routes.
 */
export function encodeDetailSegment(type, filePath) {
  const kind = String(type ?? '');
  const file = String(filePath ?? '');
  if (!DETAIL_TYPES.includes(kind) || !file) return '';
  return kind + '/' + encodeURIComponent(file);
}

/**
 * Parse the trailing hash segments back into a selection. Any illegal shape
 * (unknown type, missing or malformed encoded path) falls back to no selection.
 */
export function decodeDetailSegment(typeSegment, pathSegment) {
  const kind = String(typeSegment ?? '');
  if (!DETAIL_TYPES.includes(kind)) return null;
  if (typeof pathSegment !== 'string' || !pathSegment) return null;
  let file;
  try {
    file = decodeURIComponent(pathSegment);
  } catch {
    return null;
  }
  if (!file) return null;
  return { type: kind, path: file };
}

const projectHash = (projectId, featureId = '') =>
  '#project/' + encodeURIComponent(projectId) + (featureId ? '/' + encodeURIComponent(featureId) : '');

const detailHash = (projectId, featureId, detailSegment) =>
  projectHash(projectId, featureId) + (featureId ? '/' : '//') + detailSegment;

const searchTarget = (hash, { view = 'project', mode = '', featureKey = '', decisionFilter = '', detail = null } = {}) => ({
  view,
  hash,
  mode,
  featureKey,
  decisionFilter,
  detail,
});

const featureFor = (project, featureId) => {
  if (!featureId) return pickCurrentFeature(project) ?? null;
  const features = project?.features ?? [];
  return features.find(feature => feature.id === featureId)
    ?? features.find(feature => String(feature.id).endsWith('/' + featureId))
    ?? pickCurrentFeature(project)
    ?? null;
};

/**
 * Map a global-search index entry to the cross-view deep link that opens it in
 * the docked panel. The result carries the target hash, the project tab that
 * must be active (`mode`), the feature key `projectPage` compares against when
 * deciding whether to reset its tab, the decision-page project filter needed to
 * expose the owning section, and the detail identity used for list highlighting.
 * Project and feature entries keep plain view jumps without a detail selection.
 */
export function resolveSearchTarget(item, projects = []) {
  if (!item || typeof item !== 'object') return null;
  const projectId = String(item.projectId ?? '');
  if (!projectId) return null;
  if (item.kind === 'project') {
    return searchTarget(projectHash(projectId, item.featureId || ''));
  }
  if (item.kind === 'feature') {
    if (!item.featureId) return null;
    return searchTarget(projectHash(projectId, item.featureId));
  }
  const docPath = String(item.docPath ?? '');
  if (!docPath) return null;
  if (item.kind === 'adr') {
    return searchTarget(
      '#decisions/' + encodeURIComponent(projectId) + '//' + encodeDetailSegment('doc', docPath),
      { view: 'decisions', decisionFilter: projectId, detail: { type: 'doc', path: docPath } },
    );
  }
  const project = (projects ?? []).find(entry => entry?.id === projectId) ?? null;
  if (item.kind === 'issue') {
    const feature = featureFor(project, item.featureId);
    const featureId = feature?.id ?? '';
    return searchTarget(detailHash(projectId, featureId, encodeDetailSegment('issue', docPath)), {
      mode: 'tickets',
      featureKey: projectId + '/' + featureId,
      detail: { type: 'issue', path: docPath },
    });
  }
  if (item.kind === 'bug' || item.kind === 'inbox') {
    const feature = featureFor(project, '');
    const featureId = feature?.id ?? '';
    return searchTarget(detailHash(projectId, '', encodeDetailSegment(item.kind, docPath)), {
      // Triage records belong to the project rather than a feature, so the
      // feature segment stays empty and the list view keeps the current feature.
      mode: 'triage',
      featureKey: projectId + '/' + featureId,
      detail: { type: item.kind, path: docPath },
    });
  }
  if (item.kind === 'doc') {
    const feature = featureFor(project, item.featureId);
    const featureId = feature?.id ?? '';
    return searchTarget(detailHash(projectId, featureId, encodeDetailSegment('doc', docPath)), {
      mode: 'docs',
      featureKey: projectId + '/' + featureId,
      detail: { type: 'doc', path: docPath },
    });
  }
  return null;
}

/**
 * Decide whether a middle-column entry (exposing its record identity through
 * `data-ctx-doc`/`data-ctx-project`) is the entry currently open in the dock.
 * The path must match; when both sides know a project it must match too, so
 * same-named files in different projects never light up together. Skill details
 * and the config check have no list entry to highlight.
 */
export function matchesDetailSelection(detail, { ctxDoc = '', ctxProject = '' } = {}, projectId = '') {
  if (!detail || detail.type === 'skill' || detail.type === 'config' || !detail.path) return false;
  if (!ctxDoc || ctxDoc !== detail.path) return false;
  if (!ctxProject) return true;
  return Boolean(projectId) && ctxProject === projectId;
}

/**
 * Clamp a panel width into the allowed 320-1100 storage range. Non-finite
 * input falls back to the default width so corrupted prefs never break the
 * layout, and an invalid or too-small ceiling falls back to the full storage
 * maximum so callers can never clamp below the panel minimum.
 */
export function clampDockWidth(value, maxWidth = DOCK_MAX_WIDTH) {
  const width = Number(value);
  if (!Number.isFinite(width)) return DOCK_DEFAULT_WIDTH;
  const limit = Number(maxWidth);
  const effectiveMax = Number.isFinite(limit) && limit >= DOCK_MIN_WIDTH ? limit : DOCK_MAX_WIDTH;
  return Math.min(effectiveMax, Math.max(DOCK_MIN_WIDTH, Math.round(width)));
}

// Reading reserve kept for the middle workspace column, aligned with the
// stylesheet's 1200px medium-screen breakpoint.
const DOCK_WIDE_VIEWPORT = 1200;
const DOCK_MAIN_RESERVE_WIDE = 420;
const DOCK_MAIN_RESERVE_MEDIUM = 300;

/**
 * Largest panel width the viewport can hand out while keeping the middle
 * column readable: the space left after the measured sidebar minus a reserved
 * reading width (420px from 1200px up, 300px between the dock's wide
 * breakpoint and 1200px), floored at the panel minimum and capped at the
 * storage maximum. A non-finite viewport counts as a 1200px window; stored
 * prefs keep the full storage range — this limit only shapes rendering.
 */
export function dockWidthLimit(viewportWidth, sidebarWidth = 0) {
  const viewport = Number.isFinite(Number(viewportWidth)) ? Number(viewportWidth) : DOCK_WIDE_VIEWPORT;
  const available = viewport - Math.max(0, Number(sidebarWidth) || 0);
  const reserveMain = viewport >= DOCK_WIDE_VIEWPORT ? DOCK_MAIN_RESERVE_WIDE : DOCK_MAIN_RESERVE_MEDIUM;
  return Math.max(DOCK_MIN_WIDTH, Math.min(DOCK_MAX_WIDTH, Math.floor(available - reserveMain)));
}

const defaultDockPrefs = () => ({ width: DOCK_DEFAULT_WIDTH, collapsed: false });

function parseDockPrefs(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return defaultDockPrefs();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultDockPrefs();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultDockPrefs();
  return { width: clampDockWidth(parsed.width), collapsed: parsed.collapsed === true };
}

/**
 * Read persisted panel prefs from a localStorage-like object. Any storage or
 * parse failure falls back to defaults so the panel always renders.
 */
export function readDockPrefs(storage) {
  try {
    return parseDockPrefs(storage?.getItem?.(DOCK_STORAGE_KEY));
  } catch {
    return defaultDockPrefs();
  }
}

/**
 * Merge a patch into the persisted prefs. Unknown stored keys are preserved so
 * later iterations (e.g. per-view collapse memory) can share the same record.
 * Storage failures are swallowed; the merged prefs are always returned.
 */
export function writeDockPrefs(storage, patch = {}) {
  const current = readDockPrefs(storage);
  let extras = {};
  try {
    const raw = storage?.getItem?.(DOCK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) extras = parsed;
  } catch {
    extras = {};
  }
  const next = {
    ...extras,
    width: patch.width === undefined ? current.width : clampDockWidth(patch.width),
    collapsed: patch.collapsed === undefined ? current.collapsed : patch.collapsed === true,
  };
  if (patch.graphCollapsed !== undefined) next.graphCollapsed = patch.graphCollapsed === true;
  try {
    storage?.setItem?.(DOCK_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Quota or permission failures only skip persistence; in-memory prefs still apply.
  }
  return next;
}

/**
 * Read the dependency-graph page's own collapse memory. It shares the
 * `matt-dock` record but lives under a separate `graphCollapsed` key so folding
 * the panel while inspecting a graph never changes the other views' behavior.
 * Any storage or parse failure falls back to "expanded".
 */
export function readGraphCollapsed(storage) {
  try {
    const raw = storage?.getItem?.(DOCK_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw.trim()) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.graphCollapsed === true);
  } catch {
    return false;
  }
}

/** Persist the dependency-graph page's collapse memory without touching width or global collapse. */
export function writeGraphCollapsed(storage, collapsed) {
  return writeDockPrefs(storage, { graphCollapsed: collapsed === true });
}

const dockAction = (attrs, iconName, label, fallbackGlyph = '', title = '') =>
  '<button type="button" class="icon dock-action" ' + attrs + ' aria-label="' + esc(label) + '" title="' + esc(title || label) + '">' +
  (iconName ? uiIcon(iconName) : '<span aria-hidden="true">' + fallbackGlyph + '</span>') + '</button>';

/**
 * Header badge for a detail selection. Issue badges distinguish exploration
 * tickets from implementation tickets; unknown types fall back to the doc badge.
 */
export function dockTypeBadge(type, record = null) {
  if (type === 'issue') return { label: record?.kind === 'exploration' ? t('dock.explorationTicket') : t('dock.implementationTicket'), tone: 'green' };
  if (type === 'bug') return { label: t('dock.bug'), tone: 'red' };
  if (type === 'inbox') return { label: t('dock.inbox'), tone: 'blue' };
  if (type === 'skill') return { label: t('dock.skill'), tone: 'purple' };
  if (type === 'config') return { label: t('dock.config'), tone: 'cyan' };
  return { label: t('dock.doc'), tone: '' };
}

/**
 * Type badge for a ticket's raw `Type:` value, e.g. "调研 · 可后台并发", shared by
 * ticket cards, the detail status row and the map page. The text names the division
 * of labor so it never relies on color alone; a custom type shows its own value after
 * the "其他类型" label; untyped tickets render nothing.
 */
export function issueTypeBadge(type) {
  const meta = issueTypeMeta(type);
  if (!meta) return '';
  const text = meta.label + ' · ' + (meta.division || meta.value);
  return '<span class="badge issue-type' + (meta.tone ? ' ' + esc(meta.tone) : '') + '">' + esc(text) + '</span>';
}

/**
 * Whether a ticket currently shows the workbench-local "in progress" state:
 * the snapshot attached one (`issue.inProgress`) and the ticket itself is
 * still open. A settled ticket never shows it, even if a stale state lingers.
 */
export const isInProgress = issue => Boolean(issue?.inProgress) && !issue.complete && !issue.cancelled;

/**
 * Compact "in progress" badge of a ticket, for the cards, the graph nodes and
 * the detail panel alike. It leads the badge row ahead of the status badge and
 * stays apart from the assessment badges below the title; a work note is not
 * shown here but offered as plain-text tooltip by the caller.
 */
function resolveIssueWorkDisplay(issue, workStates = null) {
  const interactive = issue?.overlays?.['in-progress']?.dockInteractive;
  const stateId = interactive?.stateId || issue?.inProgress?.state || 'in-progress';
  const matched = Array.isArray(workStates) ? workStates.find(item => item?.id === stateId) : null;
  const deleted = Boolean(interactive?.deleted) || (Boolean(Array.isArray(workStates) && workStates.length) && !matched);
  const label = matched?.label
    || interactive?.label
    || issue?.inProgress?.label
    || t('ticketInProgress.badge');
  const tone = normalizeOverlayTone(matched?.tone || interactive?.tone || issue?.inProgress?.tone || (deleted ? 'neutral' : 'accent'));
  return { stateId, label, tone, deleted };
}

export function inProgressBadge(issue, workStates = null) {
  if (!isInProgress(issue)) return '';
  const { label, tone } = resolveIssueWorkDisplay(issue, workStates);
  const toneClass = tone && tone !== 'accent' ? ' overlay-tone-' + esc(tone) : '';
  return '<span class="badge in-progress' + toneClass + '">' + esc(label) + '</span>';
}

/**
 * Plain-text tooltip of a ticket's work note, or '' when there is none.
 */
export const workNoteText = issue => (isInProgress(issue) ? String(issue.inProgress.note ?? '').trim() : '');

/** Longest work note the editor accepts; the overlay store caps its notes at the same length. */
export const WORK_NOTE_MAX_LENGTH = 200;

/**
 * Fingerprint of the work state a bar was rendered from ('' when none), so the
 * app can tell whether the bar needs re-rendering without comparing markup.
 */
export const workStateSignature = issue => (isInProgress(issue) ? JSON.stringify(issue.inProgress) : '');

/**
 * Light status bar at the top of a ticket detail while the ticket is in
 * progress: the state badge, the time of the last change, a one-line work-note
 * editor and the action that clears the mark. Nothing is rendered for a
 * ticket without the work state, so an unmarked ticket keeps its reading
 * space. The note is user text and only ever appears as an escaped attribute
 * value, never as markup; `data-saved-note` carries the stored text so the
 * app can tell an unsaved edit from a settled one.
 */
export function inProgressBarMarkup({ projectId = '', issue, workStates = null } = {}) {
  if (!isInProgress(issue)) return '';
  const note = String(issue.inProgress.note ?? '');
  const target = ' data-project="' + esc(projectId) + '" data-path="' + esc(issue.path) + '"';
  const states = Array.isArray(workStates) && workStates.length ? workStates : null;
  const display = resolveIssueWorkDisplay(issue, states);
  const showStateSelect = Boolean(states && (states.length > 1 || display.deleted || states[0]?.id !== 'in-progress'));
  let stateControl = '';
  if (showStateSelect) {
    const options = [];
    if (display.deleted) {
      options.push('<option value="' + esc(display.stateId) + '" selected>' + esc(t('overlays.workStates.removedOption', { label: display.label })) + '</option>');
    }
    for (const item of states) {
      if (!item?.id || !item?.label) continue;
      options.push('<option value="' + esc(item.id) + '"' + (!display.deleted && item.id === display.stateId ? ' selected' : '') + '>' + esc(item.label) + '</option>');
    }
    stateControl = '<select class="dock-work-state-select" data-work-state-select' + target + ' aria-label="' + esc(t('overlays.workStates.switchAria')) + '">' + options.join('') + '</select>';
  }
  const clearLabel = showStateSelect ? t('ticketInProgress.clearWorkAction') : t('ticketInProgress.clearAction');
  const barToneClass = display.tone && display.tone !== 'accent' ? ' overlay-tone-' + esc(display.tone) : '';
  return '<div class="dock-in-progress' + barToneClass + '" role="group" aria-label="' + esc(t('ticketInProgress.barLabel')) + '">' +
    '<div class="dock-in-progress-head">' + inProgressBadge(issue, states) + stateControl +
    (issue.inProgress.updatedAt ? '<small>' + esc(t('ticketInProgress.updatedAt', { time: formatDateTime(issue.inProgress.updatedAt) })) + '</small>' : '') +
    '<button type="button" class="button" data-work-clear' + target + '>' + esc(clearLabel) + '</button></div>' +
    '<div class="dock-in-progress-note">' +
    '<input type="text" data-work-note data-saved-note="' + esc(note) + '" maxlength="' + WORK_NOTE_MAX_LENGTH + '"' +
    ' aria-label="' + esc(t('ticketInProgress.noteLabel')) + '" placeholder="' + esc(t('ticketInProgress.notePlaceholder')) + '" value="' + esc(note) + '">' +
    '<button type="button" class="button" data-work-save' + target + '>' + esc(t('ticketInProgress.saveNote')) + '</button>' +
    '</div></div>';
}

/**
 * Panel header: type badge + title + icon action group. The back action only
 * shows on narrow screens (CSS-gated); path actions appear once a file is known;
 * ticket-like details (checkProject + checkPath) gain the check-prompt action.
 * When a file is known, a visible path line under the title shows it in words
 * (relative form, absolute form in the tooltip) and one click copies it, so
 * the path is readable in the panel itself instead of only in tooltips.
 */
export function dockHeaderMarkup({ typeLabel = t('dock.doc'), tone = '', title = '', file = '', relFile = '', checkProject = '', checkPath = '' } = {}) {
  const actions =
    dockAction('data-dock-back="true"', 'arrow-left', t('dock.back')) +
    '<span class="dock-actions">' +
    (relFile ? dockAction('data-copy="' + esc(relFile) + '"', 'path-relative', t('common.copyRelativePath'), '', t('common.copyRelativePathFor', { path: relFile })) : '') +
    (file ? dockAction('data-copy="' + esc(file) + '"', 'path-absolute', t('common.copyAbsolutePath'), '', t('common.copyAbsolutePathFor', { path: file })) : '') +
    (file ? dockAction('data-dock-open="' + esc(file) + '"', 'external-link', t('common.openOriginalAction')) : '') +
    (checkProject && checkPath ? dockAction('data-check="' + esc(checkPath) + '" data-project="' + esc(checkProject) + '"', 'clipboard-check', t('common.copyCheckPrompt')) : '') +
    dockAction('data-dock-collapse="true"', 'minimize', t('dock.collapsePanel')) +
    dockAction('data-dock-clear="true"', '', t('dock.clearSelection'), '×') +
    '</span>';
  const copyTarget = file || relFile;
  const pathTitle = copyTarget ? t('common.copyPathFor', { path: copyTarget }) : '';
  const pathLine = copyTarget
    ? '<button type="button" class="dock-path" data-copy="' + esc(copyTarget) + '" title="' + esc(pathTitle) + '" aria-label="' + esc(pathTitle) + '">' +
      uiIcon('path-relative') + '<span>' + esc(relFile || file) + '</span></button>'
    : '';
  return '<div class="dock-head"><div class="dock-head-bar">' + actions + '</div>' +
    '<div class="dock-title-row">' + (typeLabel ? '<span class="badge ' + esc(tone) + '">' + esc(typeLabel) + '</span>' : '') +
    '<h2 class="dock-title">' + esc(title) + '</h2></div>' + pathLine + '</div>';
}

/**
 * Collapsed outline for the top of a rendered document body. Fewer than two
 * h2–h4 entries (or anything that is not an array) renders nothing so short
 * documents stay quiet. Entries are buttons reusing the shared `data-anchor`
 * jump; indentation is CSS-class only — never inline styles — and everything
 * user-visible goes through `esc`.
 */
export function docTocMarkup(toc) {
  if (!Array.isArray(toc) || toc.length < 2) return '';
  const items = toc.map(item => {
    const level = Number(item?.level);
    const depth = level >= 2 && level <= 4 ? level : 1;
    return '<li><button type="button" class="doc-toc-link doc-toc-h' + depth + '" data-anchor="' + esc(item?.id) + '">' +
      esc(item?.text) + '</button></li>';
  }).join('');
  return '<details class="doc-toc"><summary><span class="doc-toc-label">' + esc(t('dock.tableOfContents')) +
    '</span><span class="doc-toc-count">' + toc.length + '</span></summary>' +
    '<ul class="doc-toc-list">' + items + '</ul></details>';
}

const detailSection = (label, inner) =>
  '<section class="dock-section"><h3>' + esc(label) + '</h3>' + inner + '</section>';

const detailSource = html => html
  ? '<div class="markdown">' + html + '</div>'
  : '<p class="dock-none">' + esc(t('dock.emptySource')) + '</p>';

const updatedLine = mtime => Number.isFinite(mtime) && mtime > 0
  ? '<small>' + esc(t('common.updatedAt', { date: formatDate(mtime) })) + '</small>'
  : '';

const normalizeOverlayTone = tone => (typeof tone === 'string' && OVERLAY_TONES.includes(tone) ? tone : 'neutral');

/**
 * Render the top interactive overlay bar (currently the local in-progress work
 * bar) only when its owning overlay layer is enabled and the ticket carries an
 * active interactive overlay.
 */
export function dockInteractiveMarkup({ projectId = '', issue, overlayPrefs = {}, overlayLayers = [], workStates = null, showQuickMark = false } = {}) {
  if (!issue || !isOverlayLayerEnabled('in-progress', overlayPrefs, overlayLayers)) return '';
  const interactive = issue.overlays?.['in-progress']?.dockInteractive;
  if (interactive && interactive.kind === 'in-progress' && interactive.active) {
    return inProgressBarMarkup({
      projectId,
      workStates,
      issue: {
        ...issue,
        inProgress: issue.inProgress ?? {
          state: interactive.stateId || 'in-progress',
          label: interactive.label,
          tone: interactive.tone,
          note: interactive.note ?? '',
          updatedAt: interactive.updatedAt ?? '',
          source: 'manual',
        },
      },
    });
  }
  if (isInProgress(issue)) return inProgressBarMarkup({ projectId, issue, workStates });
  if (showQuickMark && !issue.complete && !issue.cancelled && projectId && issue.path) {
    const states = Array.isArray(workStates) && workStates.length
      ? workStates
      : [{ id: 'in-progress', label: t('ticketInProgress.badge'), tone: 'accent' }];
    const target = ' data-project="' + esc(projectId) + '" data-path="' + esc(issue.path) + '"';
    if (states.length === 1) {
      return '<div class="dock-work-quick">' +
        '<button type="button" class="button" data-work-quick-set="' + esc(states[0].id) + '"' + target + '>' +
        esc(t('contextMenu.setWorkState', { state: states[0].label })) + '</button></div>';
    }
    const opts = '<option value="">' + esc(t('overlays.workStates.quickMarkPlaceholder')) + '</option>' +
      states.map(item => '<option value="' + esc(item.id) + '">' + esc(item.label) + '</option>').join('');
    return '<div class="dock-work-quick">' +
      '<select class="dock-work-state-select" data-work-state-quick' + target + ' aria-label="' + esc(t('overlays.workStates.quickMarkPlaceholder')) + '">' +
      opts + '</select></div>';
  }
  return '';
}

/**
 * Generic declarative renderer for read-only overlay sections (`dockSections`)
 * across all enabled overlay layers. Renders only plain-text primitives:
 * section heading, optional status notice, key-value rows (`kv`), bulleted or
 * ordered lists (`list`), and optional footnote.
 */
export function dockOverlaySectionsMarkup({ issue, overlayPrefs = {}, overlayLayers = [] } = {}) {
  const overlays = issue?.overlays;
  if (!overlays || typeof overlays !== 'object' || Array.isArray(overlays)) return '';
  const orderedIds = [];
  for (const layer of overlayLayers ?? []) {
    if (layer?.id && !orderedIds.includes(layer.id)) orderedIds.push(layer.id);
  }
  for (const id of Object.keys(overlays)) {
    if (id && !orderedIds.includes(id)) orderedIds.push(id);
  }

  const blocks = [];
  for (const layerId of orderedIds) {
    if (!isOverlayLayerEnabled(layerId, overlayPrefs, overlayLayers)) continue;
    const sections = overlays[layerId]?.dockSections;
    if (!Array.isArray(sections) || !sections.length) continue;
    for (const section of sections) {
      if (!section || typeof section !== 'object' || !section.title) continue;
      const parts = ['<h3>' + esc(section.title) + '</h3>'];
      if (section.notice?.text) {
        const tone = normalizeOverlayTone(section.notice.tone);
        parts.push('<p class="dock-overlay-notice overlay-tone-' + esc(tone) + '" role="status">' + esc(section.notice.text) + '</p>');
      }
      if (Array.isArray(section.kv) && section.kv.length) {
        parts.push('<dl class="dock-overlay-kv">' + section.kv.map(row => {
          if (!row?.label || !row?.value) return '';
          const valueHtml = row.tone
            ? '<span class="badge overlay-tone-' + esc(normalizeOverlayTone(row.tone)) + '">' + esc(row.value) + '</span>'
            : esc(row.value);
          return '<div><dt>' + esc(row.label) + '</dt><dd>' + valueHtml + '</dd></div>';
        }).join('') + '</dl>');
      }
      if (Array.isArray(section.list) && section.list.length) {
        const tag = section.ordered ? 'ol' : 'ul';
        parts.push('<' + tag + ' class="dock-overlay-list">' +
          section.list.map(item => '<li class="dock-raw">' + esc(item) + '</li>').join('') +
          '</' + tag + '>');
      }
      if (section.footnote) {
        parts.push('<small class="dock-overlay-footnote">' + esc(section.footnote) + '</small>');
      }
      blocks.push('<section class="dock-overlay-section" data-overlay-layer="' + esc(layerId) + '">' + parts.join('') + '</section>');
    }
  }
  return blocks.join('');
}

/**
 * Issue detail body: status, the shared current-action judgment with its
 * per-reason lines (plus the raw dependency clause for checking tickets),
 * the human acceptance editor and result buttons, the inline confirm bar,
 * generic overlay sections, blockers, acceptance-checkbox progress, and the
 * rendered source.
 */
export function issueDetailMarkup({ projectId = '', issue, blockerRecords = [], siblings = [], statuses = {}, html = '', canAccept = false, overlayPrefs = {}, overlayLayers = [], workStates = null, showQuickMark = false } = {}) {
  if (!issue) return '';
  const meta = issueStatusMeta(issue, statuses);
  const rawStatus = statuses[issue.canonicalStatus] || statuses[issue.status] || issue.status || t('common.unrecorded');
  const statusRow = '<div class="dock-status-row"><span class="badge ' + esc(meta.tone) + '">' + esc(meta.label) + '</span>' +
    (issue.requiresHumanAcceptance && !issue.complete && !issue.cancelled ? '<span class="badge amber">' + esc(t('common.requiresHumanAcceptance')) + '</span>' : '') + issueTypeBadge(issue.type) + '<small>' + esc(t('dock.rawStatus', { status: rawStatus })) + '</small></div>';

  let blockersInner;
  if (blockerRecords.length) {
    blockersInner = '<div class="deps">' + blockerRecords.map(({ id, record }) => {
      if (!record) return '<span>' + esc(t('graph.missingBlocker', { id })) + '</span>';
      const status = issueStatusMeta(record, statuses);
      const cross = record.kind !== issue.kind;
      return '<button type="button" class="link' + (cross ? ' dep-cross' : '') + '" data-doc="' + esc(record.path) +
        '" data-project="' + esc(projectId) + '" data-detail-type="issue">' +
        (cross ? '<span class="dep-source">' + esc(crossSourceLabel(record)) + '</span>' : '') +
        '<span class="dep-name">' + esc(record.name) + '</span>' +
        '<span class="dep-status ' + esc(status.tone) + '">' + esc(status.label) + '</span></button>';
    }).join('') + '</div>';
  } else if (issue.unresolvedDependency && String(issue.blockers ?? '').trim()) {
    blockersInner = '<p class="dock-raw">' + esc(String(issue.blockers).trim()) + '</p>';
  } else {
    blockersInner = '<p class="dock-none">' + esc(t('graph.noBlockers')) + '</p>';
  }

  const { checked = 0, total = 0 } = issue.criteria ?? {};
  const criteriaItems = Array.isArray(issue.criteriaItems) ? issue.criteriaItems : [];
  // Every acceptance criterion as written: an empty record says the basis is
  // missing, so a dispatching maintainer knows to complete it before handing off.
  const criteriaLines = criteriaItems.length
    ? criteriaItems.map(item => '<p class="dock-raw">' + (item.done ? '✓ ' : '□ ') + esc(item.text) + '</p>').join('')
    : '<p class="dock-none">' + esc(t('dock.criteriaMissing')) + '</p>';
  const criteriaInner = (total
    ? '<div class="dock-progress-row"><progress aria-label="' + esc(t('dock.criteriaProgressAria')) + '" value="' + esc(checked) + '" max="' + esc(total) + '"></progress>' +
      '<small>' + esc(t('common.itemsChecked', { checked, total })) + '</small></div>'
    : '') + criteriaLines;

  const note = String(issue.progressNote ?? '').trim();
  const progressSection = note
    ? detailSection(t('dock.progressReceipt'), '<p class="dock-raw">' + esc(note) + '</p>')
    : '';

  // The shared judgment (same one the overview entries and the query command
  // use) with one line per reason; a ticket with several unfinished
  // prerequisites or several dependency doubts shows them all here. Checking
  // tickets also carry their raw dependency clause so the doubtful reference
  // can be traced back in the source record.
  const judgment = issueAction(issue, { issues: siblings });
  const judgmentRows = judgment.reasons.map(reason => '<p class="dock-raw">' + esc(reason) + '</p>').join('');
  const rawReference = judgment.id === 'checking' && String(issue.blockers ?? '').trim()
    ? '<p class="dock-raw dock-raw-ref">' + esc(t('dock.rawReference', { ref: String(issue.blockers).trim() })) + '</p>'
    : '';
  const judgmentSection = detailSection(t('dock.judgmentSection'),
    '<div class="dock-status-row"><span class="badge">' + esc(judgment.label) + '</span></div>' +
    judgmentRows + rawReference);

  // Human-waiting tickets carry the requirement as written in the record
  // (待拍板 / 待人工验收 section body), so the maintainer can read the exact
  // action requested; a record naming no concrete requirement says so plainly.
  let requestSection = '';
  if (judgment.id.startsWith('awaiting-')) {
    const requestText = String(issue.requestText || (issue.acceptance ? issue.acceptanceRequest : '') || '').trim();
    const requestInner = requestText
      ? requestText.split(/\r?\n/).filter(line => line.trim()).map(line => '<p class="dock-raw">' + esc(line.trim()) + '</p>').join('')
      : '<p class="dock-none">' + esc(t('dock.noRequestText')) + '</p>';
    requestSection = detailSection(t('dock.humanRequest'), requestInner);
  }

  const acceptanceRequest = String(issue.acceptanceRequest ?? '').trim();
  const acceptanceRequestSection = acceptanceRequest && !issue.complete && !issue.cancelled
    && (!issue.acceptance || acceptanceRequest !== String(issue.requestText ?? '').trim())
    ? detailSection(t('dock.acceptanceNotes'), acceptanceRequest.split(/\r?\n/).filter(line => line.trim()).map(line => '<p class="dock-raw">' + esc(line.trim()) + '</p>').join(''))
    : '';

  // Human acceptance wiring for revision-backed tickets under the desktop
  // bridge: open tickets carry the acceptance editor and the human-result
  // buttons (the acceptance pair once the ticket asks for acceptance, wontfix
  // for every open ticket); settled tickets only offer reopen. Reject and
  // wontfix collect their reason in an inline confirm bar — never a prompt.
  const canAct = canAccept && Boolean(issue.sourceRevision);
  const openIssue = !issue.complete && !issue.cancelled;
  const acceptanceEditor = canAct && openIssue
    ? detailSection(t('dock.acceptanceSettings'),
      '<div class="dock-acceptance-editor" data-dirty="false">' +
      '<label class="dock-acceptance-toggle"><input type="checkbox" data-human-acceptance-toggle' +
      (issue.requiresHumanAcceptance ? ' checked' : '') + '>' + esc(t('common.requiresHumanAcceptance')) + '</label>' +
      '<input type="text" data-human-acceptance-note maxlength="500" placeholder="' + esc(t('dock.acceptanceNotePlaceholder')) + '" value="' +
      esc(String(issue.acceptanceRequest ?? '')) + '">' +
      '<button type="button" class="button" data-save-human-acceptance>' + esc(t('dock.saveAcceptanceSettings')) + '</button>' +
      '</div>')
    : '';
  const confirmBar = canAct && openIssue
    ? '<div class="dock-action-confirm" hidden>' +
      '<p class="dock-confirm-prompt" data-confirm-prompt></p>' +
      '<input type="text" data-action-note maxlength="500" placeholder="' + esc(t('dock.actionNotePlaceholder')) + '">' +
      '<div class="dock-confirm-buttons">' +
      '<button type="button" class="button primary" data-confirm-accept-action>' + esc(t('dock.confirmSubmit')) + '</button>' +
      '<button type="button" class="button" data-cancel-accept-action>' + esc(t('common.cancel')) + '</button>' +
      '</div></div>'
    : '';
  const humanResultActions = !canAct ? '' : openIssue
    ? '<div class="dock-actions">' +
      (issue.acceptance
        ? '<button type="button" class="button primary" data-accept-ticket data-accept-action="accept">' + esc(t('dock.acceptPass')) + '</button>' +
          '<button type="button" class="button" data-accept-ticket data-accept-action="reject">' + esc(t('dock.acceptReject')) + '</button>'
        : '') +
      '<button type="button" class="button" data-accept-ticket data-accept-action="wontfix">' + esc(t('dock.markWontfix')) + '</button>' +
      '</div>' + confirmBar
    : '<div class="dock-actions">' +
      '<button type="button" class="button" data-accept-ticket data-accept-action="reopen">' + esc(t('dock.reopen')) + '</button>' +
      '</div>';

  const workEnabled = isOverlayLayerEnabled('in-progress', overlayPrefs, overlayLayers);
  // The interactive overlay bar leads the detail; its own slot lets the app
  // refresh or hide it when its layer is toggled without re-rendering the rest.
  return '<div class="dock-detail">' +
    '<div class="dock-work-slot" data-work-state="' + esc(workEnabled ? workStateSignature(issue) : '') + '">' + dockInteractiveMarkup({ projectId, issue, overlayPrefs, overlayLayers, workStates, showQuickMark }) + '</div>' +
    detailSection(t('dock.statusSection'), statusRow) +
    judgmentSection +
    requestSection +
    acceptanceRequestSection +
    acceptanceEditor +
    humanResultActions +
    '<div class="dock-overlay-sections-slot">' + dockOverlaySectionsMarkup({ issue, overlayPrefs, overlayLayers }) + '</div>' +
    detailSection(t('dock.blockersSection'), blockersInner) +
    detailSection(t('dock.criteriaSection'), criteriaInner) +
    progressSection +
    detailSection(t('dock.ticketSource'), detailSource(html)) +
    '</div>';
}

function bugFlowMarkup(status) {
  const token = String(status ?? '').trim().replace(/\s*[（(].*$/, '').trim().toLowerCase();
  if (!token) return '';
  const terminal = token === 'closed' || token === 'wontfix' ? token : '';
  const currentIndex = terminal ? -1 : BUG_FLOW.indexOf(token);
  if (!terminal && currentIndex === -1) return '';
  const parts = BUG_FLOW.map((step, index) => {
    const state = terminal
      ? (terminal === 'closed' ? 'is-done' : '')
      : index < currentIndex ? 'is-done' : index === currentIndex ? 'is-current' : '';
    return '<span class="bug-flow-step' + (state ? ' ' + state : '') + '"' + (state === 'is-current' ? ' aria-current="step"' : '') + '>' +
      esc(bugStatuses[step].label) + '</span>';
  });
  if (terminal) {
    parts.push('<span class="bug-flow-step is-current" aria-current="step">' + esc(bugStatuses[terminal].label) + '</span>');
  }
  return '<div class="bug-flow">' + parts.join('<span class="bug-flow-arrow" aria-hidden="true">→</span>') + '</div>';
}

/**
 * Bug detail body: lifecycle flow with the current step highlighted (terminal
 * states append their own step), the raw status line, update time, and the
 * rendered record body.
 */
export function bugDetailMarkup({ bug, html = '' } = {}) {
  if (!bug) return '';
  const meta = bugStatusMeta(bug.status);
  const statusRow = '<div class="dock-status-row"><span class="badge ' + esc(meta.tone) + '">' + esc(meta.label) + '</span>' +
    '<small>' + esc(t('dock.rawStatus', { status: String(bug.status ?? '').trim() || t('common.unrecorded') })) + '</small>' + updatedLine(bug.mtime) + '</div>';
  return '<div class="dock-detail">' +
    detailSection(t('dock.bugFlowSection'), statusRow + bugFlowMarkup(bug.status)) +
    detailSection(t('dock.bugRecordBody'), detailSource(html)) +
    '</div>';
}

/**
 * Inbox entry body: update time when known, plus the rendered entry text.
 */
export function inboxDetailMarkup({ item, html = '' } = {}) {
  if (!item) return '';
  const updated = updatedLine(item.mtime);
  return '<div class="dock-detail">' +
    (updated ? '<div class="dock-status-row">' + updated + '</div>' : '') +
    detailSection(t('dock.inboxBody'), detailSource(html)) +
    '</div>';
}

/** Display name and tone of a config check result level. */
const CONFIG_LEVELS = {
  ok: { get label() { return t('dock.configOk'); }, tone: 'green' },
  info: { get label() { return t('dock.configInfo'); }, tone: 'amber' },
  error: { get label() { return t('dock.configError'); }, tone: 'red' },
};

/** Escape text for markup and show backticked spans as inline code. */
const inlineCode = text => esc(text).replace(/`([^`\n]+)`/g, '<code>$1</code>');

/**
 * Repair prompt for one project's config check: names the project and its
 * root, asks the development session to run the setup skill there, and lists
 * every error and hint one by one, errors first. Normal results stay out.
 */
export function configRepairPrompt(project) {
  const check = project?.configCheck;
  if (!check) return '';
  const head = t('dock.configRepairHead', { name: project.name || project.id, root: project.root });
  const findings = check.groups.flatMap(group =>
    group.items.filter(item => item.level !== 'ok').map(item => ({ ...item, aspect: group.label })));
  const ordered = [...findings.filter(item => item.level === 'error'), ...findings.filter(item => item.level === 'info')];
  if (!ordered.length) {
    return head + t('dock.configRepairHealthy');
  }
  return head + t('dock.configRepairIntro') + '\n\n' +
    ordered.map((item, index) => t('dock.configRepairItem', { index: index + 1, aspect: item.aspect, message: item.message }) +
      (item.files.length ? t('dock.configRepairFiles', { files: item.files.join(t('common.listSeparator')) }) : '')).join('\n');
}

/**
 * Config check report body, rendered straight from the scan record without a
 * document request: level counts, one section per aspect with a level badge
 * and message per result, and an open-original entry for each related file.
 * The repair prompt rides on the copy action at the bottom.
 */
export function configCheckDetailMarkup({ project } = {}) {
  const check = project?.configCheck;
  if (!project?.id || !check) return '';
  const fileEntry = file =>
    '<button type="button" class="button config-file" data-doc="' + esc(file) + '" data-project="' + esc(project.id) + '">' +
    '<span class="config-file-path">' + esc(file) + '</span><span class="config-file-open">' + esc(t('common.openOriginal')) + '</span></button>';
  const resultMarkup = item => {
    const { level, message, files } = item;
    const meta = CONFIG_LEVELS[level] ?? { label: String(level), tone: '' };
    // A blocked mount entry carries `mount` (plus level 'error'): one click
    // grants that relative directory link. Plain findings — even with related
    // files — never offer the grant action.
    const grant = typeof item.mount === 'string' && item.mount !== '' && level === 'error'
      ? '<div class="config-item-files"><button type="button" class="button" data-authorize-link="' + esc(item.mount) + '" data-project="' + esc(project.id) + '">' +
        esc(t('dock.authorizeLink')) + '</button></div>'
      : '';
    return '<li class="config-item"><div class="config-item-line"><span class="badge ' + esc(meta.tone) + '">' + esc(meta.label) + '</span>' +
      '<span class="config-item-message">' + inlineCode(message) + '</span></div>' + grant +
      (files.length ? '<div class="config-item-files">' + files.map(fileEntry).join('') + '</div>' : '') + '</li>';
  };
  const { ok, info, error } = check.summary;
  const counts = '<div class="dock-status-row"><span class="badge red">' + esc(t('dock.configCountError', { count: error })) + '</span>' +
    '<span class="badge amber">' + esc(t('dock.configCountInfo', { count: info })) + '</span><span class="badge green">' + esc(t('dock.configCountOk', { count: ok })) + '</span></div>';
  return '<div class="dock-detail config-check">' +
    detailSection(t('dock.configOverview'), counts) +
    check.groups.map(group => detailSection(group.label, '<ul class="config-group">' + group.items.map(resultMarkup).join('') + '</ul>')).join('') +
    '<div class="config-actions"><button type="button" class="button primary" data-copy="' + esc(configRepairPrompt(project)) + '">' + esc(t('dock.copyRepairPrompt')) + '</button></div>' +
    '</div>';
}

const projectLinkHref = (id, featureId) =>
  '#project/' + encodeURIComponent(id) + (featureId ? '/' + encodeURIComponent(featureId) : '');

/**
 * Capability-map node quick reference for the dock: support and install badges,
 * the duty/when/args/artifacts grid, lit-project entry links (plain anchors, so
 * following one navigates to the project view and drops the skill selection),
 * and the trigger-template copy box. All data comes from
 * `computeCapabilityCoverage`; no extra scanning happens here.
 */
export function skillNodeDetailMarkup({ node } = {}) {
  if (!node) return '';
  const installDesc = node.installed
    ? [
        node.installedGlobal ? t('skills.installedGlobalDesc') : '',
        node.installedProjectCount ? t('skills.installedCopiesDesc', { count: node.installedProjectCount }) : '',
      ].filter(Boolean).join(' · ')
    : t('skills.notInstalledDesc');
  const projectLinks = node.id === 'handoff'
    ? (node.litHandoffCount > 0
        ? '<a class="chip" href="#handoffs">' + esc(t('skills.viewHandoffs', { count: node.litHandoffCount })) + '</a>'
        : '<span class="hint">' + esc(t('skills.noHandoffsHint')) + '</span>')
    : (node.litProjects?.length
        ? node.litProjects.map(proj =>
            '<a class="chip" href="' + esc(projectLinkHref(proj.id, proj.featureId)) + '">' +
            // A project with a config check report shows its summary beside the name.
            (proj.checkSummary
              ? '<span>' + esc(proj.name) + '</span><span class="cap-check-summary">· ' + esc(proj.checkSummary) + '</span>↗'
              : esc(proj.name) + ' ↗') +
            '</a>',
          ).join('')
        : '<span class="hint">' + esc(node.coverageNote) + '</span>');
  const statusRow = '<div class="dock-status-row">' +
    '<span class="badge ' + esc(node.statusMeta?.tone ?? '') + '">' + esc(node.statusMeta?.label ?? '') + '</span>' +
    '<span class="badge' + (node.installed ? ' blue' : '') + '">' + esc(node.installed ? t('skills.installed') : t('skills.missing')) + '</span>' +
    '</div>' +
    (node.supportLabel ? '<p class="dock-none">' + esc(node.supportLabel) + '</p>' : '');
  const grid = '<dl class="cap-detail-grid">' +
    '<div><dt>' + esc(t('skills.nodeDuty')) + '</dt><dd>' + esc(node.summary) + '</dd></div>' +
    '<div><dt>' + esc(t('skills.nodeWhen')) + '</dt><dd>' + esc(node.whenToUse) + '</dd></div>' +
    '<div><dt>' + esc(t('skills.nodeArgs')) + '</dt><dd>' + esc(node.argsHint) + '</dd></div>' +
    '<div><dt>' + esc(t('skills.nodeArtifacts')) + '</dt><dd><code>' + esc(node.artifactsHint) + '</code></dd></div>' +
    '<div><dt>' + esc(t('skills.nodeInstall')) + '</dt><dd>' + esc(installDesc) + '</dd></div>' +
    '<div><dt>' + esc(t('skills.nodeProjects')) + '</dt><dd><div class="cap-project-links">' + projectLinks + '</div></dd></div>' +
    '</dl>';
  const template = '<div class="cap-template-box"><div class="cap-template-head"><code class="cap-cmd">' + esc(node.command) + '</code>' +
    '<button type="button" class="button primary" data-copy="' + esc(node.promptTemplate) + '">' + esc(t('skills.copyTemplate')) + '</button></div>' +
    '<pre class="cap-template-code">' + esc(node.promptTemplate) + '</pre></div>';
  return '<div class="dock-detail">' +
    detailSection(t('skills.nodeSupportSection'), statusRow) +
    detailSection(t('skills.nodeQuickRef'), grid) +
    detailSection(t('skills.nodeTemplateSection'), template) +
    '</div>';
}

/**
 * Installed-skill document summary for the dock: scope and version badges, the
 * SKILL.md frontmatter description, source registration lines for project
 * copies, and the local path (also reachable via the header path actions).
 */
export function skillDocDetailMarkup({ skill } = {}) {
  if (!skill) return '';
  const scopeBadge = skill.scope === 'project'
    ? '<span class="badge blue">' + esc(t('skills.projectCopy')) + '</span>'
    : '<span class="badge purple">' + esc(t('skills.globalCopy')) + '</span>';
  const triggerBadge = skill.userInvoked === true
    ? '<span class="badge purple">' + esc(t('skills.userInvoked')) + '</span>'
    : '<span class="badge blue">' + esc(t('skills.modelInvoked')) + '</span>';
  const installBadge = skill.installed
    ? '<span class="badge green">' + (skill.version ? esc(t('skills.version', { version: skill.version })) : esc(t('skills.installed'))) + '</span>'
    : '<span class="badge">' + esc(t('skills.notFound')) + '</span>';
  const description = skill.description
    ? '<p>' + esc(skill.description) + '</p>'
    : '<p class="dock-none">' + esc(t('skills.noDescription')) + '</p>';
  const summary = '<div class="dock-status-row">' + scopeBadge + triggerBadge + installBadge + '</div>' +
    description +
    '<div class="dock-skill-meta"><small>' + esc(t('skills.skillId', { id: skill.id })) + '</small>' +
    '<small>' + esc(t('skills.triggerLabel', {
      mode: skill.userInvoked === true ? t('skills.triggerUser', { id: skill.id }) : t('skills.triggerModel'),
    })) + '</small>' +
    (skill.argumentHint ? '<small>' + esc(t('skills.argsHint', { hint: skill.argumentHint })) + '</small>' : '') +
    (skill.file ? '<small class="skill-path">' + esc(t('skills.localPath', { path: skill.file })) + '</small>' : '') +
    '</div>';

  let sourceSection = '';
  if (skill.scope === 'project') {
    const source = skill.sourceInfo;
    const sourceText = source
      ? [source.source || source.sourceUrl, source.skillPath].filter(Boolean).join(' · ')
      : '';
    const lines = '<small>' + esc(t('skills.belongsToProject', { name: skill.projectName || skill.projectId || t('skills.unknownProject') })) + '</small>' +
      (source
        ? (sourceText ? '<small>' + esc(t('skills.sourceRegistration', { source: sourceText })) + '</small>' : '') +
          (source.updatedAt ? '<small>' + esc(t('skills.sourceUpdated', { date: String(source.updatedAt).slice(0, 10) })) + '</small>' : '') +
          (source.changesSummary ? '<small>' + esc(t('skills.sourceChanges', { summary: source.changesSummary })) + '</small>' : '')
        : '<small>' + esc(t('skills.sourceUnregistered')) + '</small>');
    sourceSection = detailSection(t('skills.sourceSection'), '<div class="dock-skill-meta">' + lines + '</div>');
  }

  return '<div class="dock-detail">' +
    detailSection(t('skills.skillDocTitle'), summary) +
    sourceSection +
    '</div>';
}

/** Thin strip shown when nothing is selected; inert hint on wide screens. */
export function dockEmptyMarkup() {
  return '<div class="dock-strip" aria-hidden="true"><span class="dock-strip-icon">' + uiIcon('file') + '</span>' +
    '<span class="dock-strip-text">' + esc(t('dock.emptyStrip')) + '</span></div>';
}

/** Thin strip shown when a selection exists but the panel is collapsed. */
export function dockCollapsedMarkup() {
  return '<button type="button" class="dock-strip dock-strip-button" data-dock-expand="true" aria-label="' + esc(t('dock.expandPanel')) + '" title="' + esc(t('dock.expandPanel')) + '">' +
    '<span class="dock-strip-icon">' + uiIcon('file') + '</span><span class="dock-strip-text">' + esc(t('dock.expandPanel')) + '</span></button>';
}

/** Left-edge drag handle for width adjustment; hidden on narrow screens via CSS. */
export function dockResizeHandleMarkup() {
  return '<div class="dock-resize" data-dock-resize="true" aria-hidden="true"></div>';
}

/**
 * Collect decision records across projects: decision sections found in feature
 * specs/maps plus architecture decision records. Records with a date in their
 * path sort newest-first (same date falls back to file mtime desc); undated
 * records keep their collection order after the dated ones. Pure reshaping of
 * catalog data — parsing behavior stays untouched.
 */
export function decisionRecords(projects = []) {
  const records = (projects ?? []).flatMap(project => [
    ...(project.features ?? []).flatMap(feature => (feature.decisions ?? []).map(part => ({ project, name: feature.name, part, path: part.path,
      time: (part.path === feature.map?.path ? feature.map?.mtime : feature.spec?.mtime) || feature.mtime }))),
    ...(project.adrs ?? []).map(entry => ({ project, name: entry.name, path: entry.path, time: entry.mtime })),
    ...(project.outOfScope ?? []).map(entry => ({ project, name: entry.name, path: entry.path, time: entry.mtime, kind: 'outOfScope' })),
  ]);
  const dated = [], undated = [];
  for (const item of records) {
    item.date = String(item.path).match(/20\d{2}-\d{2}-\d{2}/)?.[0] ?? null;
    (item.date ? dated : undated).push(item);
  }
  dated.sort((a, b) => compareStrings(b.date, a.date) || b.time - a.time);
  return [...dated, ...undated];
}

/** Time caption for a decision card: explicit decision date or file mtime. */
export function decisionTimeLabel(item) {
  return item?.date
    ? t('decisions.decisionDate', { date: item.date })
    : t('decisions.fileUpdated', { date: formatDate(item?.time) });
}

/**
 * Group decision records into per-project sections. Sections follow the order
 * projects were first seen (registration order); items keep the incoming order
 * so each section stays date-descending. Projects without records never
 * produce a section.
 */
export function groupDecisionsByProject(records = []) {
  const sections = [];
  const byId = new Map();
  for (const record of records ?? []) {
    const project = record?.project;
    if (!project || !project.id) continue;
    let section = byId.get(project.id);
    if (!section) {
      section = { project, items: [] };
      byId.set(project.id, section);
      sections.push(section);
    }
    section.items.push(record);
  }
  return sections;
}

function decisionCardMarkup(item) {
  const projectId = item.project?.id ?? '';
  const selectAttrs = 'data-doc="' + esc(item.path) + '" data-project="' + esc(projectId) + '"';
  const kindBadge = item.kind === 'outOfScope'
    ? '<span class="badge amber">' + esc(t('decisions.outOfScopeBadge')) + '</span>'
    : '';
  return '<article class="panel decision" data-ctx-doc="' + esc(item.path) + '" data-ctx-project="' + esc(projectId) + '">' +
    '<div class="section-title"><div><div class="decision-meta"><small>' + esc(decisionTimeLabel(item)) + '</small>' + kindBadge + '</div>' +
    '<h3><button type="button" class="link" ' + selectAttrs + '>' + esc(item.name) + '</button></h3></div>' +
    '<button type="button" class="button" ' + selectAttrs + '>' + esc(t('common.openOriginal')) + '</button></div>' +
    (item.part
      ? '<details data-preview-project="' + esc(projectId) + '"><summary>' + esc(item.part.title) + '</summary><div class="markdown">' + item.part.html + '</div></details>'
      : '') +
    '</article>';
}

/**
 * Decision board for the decisions view: a single-select project dropdown
 * (page-memory state owned by the caller) above per-project sections. Each
 * card selects the plain doc detail for its source file, so the docked panel
 * renders the original text through the shared document pipeline. An unknown
 * filter falls back to 'all'; an empty record list renders the empty hint.
 */
export function decisionBoardMarkup({ records = [], filter = 'all' } = {}) {
  const sections = groupDecisionsByProject(records);
  if (!sections.length) return '<div class="empty">' + esc(t('decisions.empty')) + '</div>';
  const total = sections.reduce((sum, section) => sum + section.items.length, 0);
  const active = sections.some(section => section.project.id === filter) ? filter : 'all';
  const option = (id, label) =>
    '<option value="' + esc(id) + '"' + (id === active ? ' selected' : '') + '>' + esc(label) + '</option>';
  const options = option('all', t('decisions.allProjects', { count: total })) +
    sections.map(section => option(section.project.id, t('decisions.projectOption', { name: section.project.name, count: section.items.length }))).join('');
  const visible = active === 'all' ? sections : sections.filter(section => section.project.id === active);
  return '<div class="stack decision-board">' +
    '<div class="decision-toolbar"><label for="decision-filter">' + esc(t('decisions.filterLabel')) +
    '<select id="decision-filter" data-decision-filter-select="true" aria-label="' + esc(t('decisions.filterAria')) + '">' + options + '</select>' +
    '</label></div>' +
    visible.map(section =>
      '<section class="section decision-section" aria-label="' + esc(t('decisions.sectionAria', { project: section.project.name })) + '">' +
      '<div class="section-title"><div class="section-heading"><h2>' + esc(section.project.name) + '</h2>' +
      '<span class="badge">' + section.items.length + '</span></div>' +
      '<a class="link" href="#project/' + encodeURIComponent(section.project.id) + '">' + esc(t('common.viewProject')) + '</a></div>' +
      '<div class="stack">' + section.items.map(decisionCardMarkup).join('') + '</div></section>',
    ).join('') +
    '</div>';
}
