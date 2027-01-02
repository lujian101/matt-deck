import { createHandoffUnread, createTicketUnread } from './unread.mjs';
import {
  isActionable,
  issueAction,
  needsStatusReview,
} from './actions.mjs';
import {
  computeCapabilityCoverage,
  configCheckSummary,
  getProductRoadmap,
  getSupportStatuses,
} from './capability-map.mjs';
import {
  buildDocMenuItems,
  buildProjectMenuItems,
  clampMenuPosition,
  joinAbsPath,
  normalizeRelPath,
} from './context-menu.mjs';import {
  buildDocTree,
  collectFolderPaths,
  docTreeBodyMarkup,
  docTreeCountText,
  docTreeMarkup,
} from './doc-tree.mjs';
import {
  DETAIL_TYPES,
  DOCK_DEFAULT_WIDTH,
  DOCK_WIDE_QUERY,
  bugDetailMarkup,
  bugStatusMeta,
  clampDockWidth,
  configCheckDetailMarkup,
  decodeDetailSegment,
  decisionBoardMarkup,
  decisionRecords,
  docQuickActionsMarkup,
  docTocMarkup,
  dockCollapsedMarkup,
  dockEmptyMarkup,
  dockHeaderMarkup,
  dockInteractiveOverlaysMarkup,
  dockOverlaySectionsMarkup,
  dockResizeHandleMarkup,
  dockTypeBadge,
  dockWidthLimit,
  encodeDetailSegment,
  inboxDetailMarkup,
  issueDetailMarkup,
  isRecordDetailType,
  issueTypeBadge,
  matchesDetailSelection,
  readDockPrefs,
  readGraphCollapsed,
  resolveSearchTarget,
  skillDocDetailMarkup,
  skillNodeDetailMarkup,
  writeDockPrefs,
  writeGraphCollapsed,
} from './dock.mjs';
import {
  clampZoom,
  collectCrossDependencies,
  computeDependencyChain,
  computeDragOffset,
  computeFitZoom,
  computeGraphLayers,
  computeRoutedEdgePath,
  crossSourceLabel,
  isCheckingIssue,
  issueStatusMeta,
  issueTypeMeta,
} from './graph.mjs';
import { uiIcon } from './icons.mjs';
import {
  LOCALE_STORAGE_KEY,
  compareStrings,
  detectSystemLocale,
  formatDate,
  formatDateTime,
  getLocale,
  resolveLocale,
  setLocale,
  t,
  toggleLocale,
} from './i18n.mjs';
import {
  OVERLAY_CARD_MAX_ROWS,
  OVERLAY_GRAPH_MAX_ROWS,
  computeHorizontalFit,
  computeRowVisibility,
  customOverlayGuideDialogMarkup,
  effectiveOverlayPrefs,
  formatOverlayMoreItems,
  formatOverlayMoreLayers,
  isOverlayLayerEnabled,
  moveOverlayLayer,
  overlayActiveMarkup,
  overlayDiagnosticsMarkup,
  overlayMenuMarkup,
  overlayRowsMarkup,
  projectOverlayLayers,
  readOverlayPrefs,
  readProjectOverlayPrefs,
  resolveIssueOverlays,
  writeOverlayPrefs,
  writeProjectOverlayPrefs,
} from './overlays.mjs';
import {
  DEFAULT_STATUSES,
  buildSearchIndex,
  esc,
  isMacPlatform,
  pickCurrentFeature,
  renderSearchResults,
  searchCatalog,
  searchShortcutLabel,
  shouldHandleSearchShortcut,
} from './search.mjs';
import {
  formatBytes,
  formatVersionTrigger,
  renderUpdateDialogMarkup,
} from './update-dialog.mjs';

const hasDom = typeof document !== 'undefined';
const desktop = typeof globalThis !== 'undefined' ? globalThis.matt : undefined;
const $ = selector => (hasDom ? document.querySelector(selector) : null);
const main = $('#main');
const state = {
  projects: [],
  handoffs: [],
  defaultScanDirs: [],
  searchIndex: [],
  searchQuery: '',
  searchResults: [],
  searchActiveIndex: 0,
  searchReturnFocus: null,
  // Whether each overview metric is expanded into its ticket list.
  actionableOpen: false,
  autoAcceptanceOnly: false,
  waitingOpen: false,
  checkingOpen: false,
  humanOpen: false,
  issueFilter: 'all',
  issueQuery: '',
  decisionFilter: 'all',
  // Search query, category and file the 通用语言表 tab is narrowed to (`all` for the latter two).
  glossaryQuery: '',
  glossaryCategory: 'all',
  glossaryFile: 'all',
  // Source directory, type, lifecycle and query the 知识与调研 tab is narrowed to (`all` for the first three).
  knowledgeSource: 'all',
  knowledgeType: 'all',
  knowledgeLifecycle: 'all',
  knowledgeQuery: '',
  knowledgeCache: new Map(),
  projectDocsCache: new Map(),
  docTreeQuery: '',
  docTreeIncludeText: false,
  docTreeExpanded: new Map(),
  skillsTab: 'map',
  skillRoot: '',
  skillRootSource: '',
  skillsIsStandardRoot: false,
  skillsStandardRoot: '',
  skillsLockInfo: null,
  skillsCliStatus: null,
  skillsJob: null,
  capabilityFilter: 'all',
  selectedCapabilityId: '',
  version: '',
  buildStamp: '',
  update: null,
  theme: hasDom ? (localStorage.getItem('matt-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')) : 'dark',
  locale: resolveLocale({
    preferred: hasDom ? localStorage.getItem(LOCALE_STORAGE_KEY) : getLocale(),
    systemLocale: detectSystemLocale(),
  }),
  dock: readDockPrefs(hasDom ? localStorage : undefined),
  dockGraphCollapsed: hasDom ? readGraphCollapsed(localStorage) : false,
  overlayPrefs: readOverlayPrefs(hasDom ? localStorage : undefined),
  projectOverlayPrefs: readProjectOverlayPrefs(hasDom ? localStorage : undefined),
  overlayMenuOpen: false,
  dockAnchor: '',
  revealSelected: false,
};
const NAV_ITEMS = [['overview','◈','nav.overview'],['decisions','◇','nav.decisions'],['handoffs','⇄','nav.handoffs'],['skills','✦','nav.skills']];
const statuses = DEFAULT_STATUSES;
const ticketUnread = createTicketUnread(hasDom ? localStorage : undefined);
const handoffUnread = createHandoffUnread(hasDom ? localStorage : undefined);
const unreadDot = (show, label = t('app.unreadChange')) => show ? '<span class="unread-dot" role="img" aria-label="' + esc(label) + '" title="' + esc(label) + '"></span>' : '';
const featureUnread = (project, feature) => (feature?.issues ?? []).some(issue => ticketUnread.has(project, issue.path));
const projectUnread = project => (project.features ?? []).some(feature => featureUnread(project.id, feature));

// Desktop-only build stamp: packaged builds carry build/build-info.json; browser
// sessions have no preload bridge and simply keep an empty stamp.
if (desktop?.buildInfo) {
  desktop.buildInfo().then(info => {
    if (!info?.builtAt) return;
    state.buildStamp = info.builtAt;
    paint();
  }).catch(() => {});
}
const enc = encodeURIComponent;
const route = () => {
  const segments = (location.hash.slice(1) || 'overview').split('/');
  const [view, id, featureId] = segments.slice(0, 3).map(decodeURIComponent);
  return [view, id, featureId, decodeDetailSegment(segments[3], segments[4])];
};
function mainViewKey(parsedRoute, viewState = state) {
  const [rawView = 'overview', id = '', featureId = ''] = parsedRoute ?? [];
  const view = ['project', 'decisions', 'handoffs', 'skills'].includes(rawView) ? rawView : 'overview';
  if (view === 'project') {
    return ['project', id || '', featureId || '', viewState?.mode || ''].join('|');
  }
  if (view === 'decisions') {
    return ['decisions', viewState?.decisionFilter || 'all'].join('|');
  }
  if (view === 'skills') {
    return ['skills', viewState?.skillsTab || 'map'].join('|');
  }
  return view;
}
function shouldRepaintOnHashChange(prevViewKey, nextRoute, viewState = state) {
  if (!prevViewKey) return true;
  return prevViewKey !== mainViewKey(nextRoute, viewState);
}
const href = (id, feature) => '#project/' + enc(id) + (feature ? '/' + enc(feature) : '');
const strip = text => String(text ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/[*#]/g,'').replace(/\s+/g,' ').trim();
// Progress-note snippets on issue cards: one line, clipped so long notes never stretch the card.
const clip = (text, max = 48) => { const value = String(text ?? '').trim(); return value.length > max ? value.slice(0, max) + '…' : value; };
const badges = (label, tone = '') => '<span class="badge ' + tone + '">' + esc(label) + '</span>';
const docTooltip = (project, file, tip = '') => {
  const value = tip || (project && project !== 'handoff' && file ? file : '');
  return value ? normalizeRelPath(String(value)) : '';
};
const doc = (name, project, file, kind = 'link', ctxKind = '', detailType = '', tip = '') => {
  const tooltip = docTooltip(project, file, tip);
  return '<button class="' + kind + '" data-doc="' + esc(file) + '" data-project="' + esc(project) + '"' +
    (detailType ? ' data-detail-type="' + esc(detailType) + '"' : '') +
    (project && project !== 'handoff' && file && ctxKind ? ' data-ctx-doc="' + esc(file) + '" data-ctx-project="' + esc(project) + '"' + (ctxKind !== 'auto' ? ' data-ctx-kind="' + esc(ctxKind) + '"' : '') : '') +
    (tooltip ? ' title="' + esc(tooltip) + '"' : '') +
    '>' + esc(name) + unreadDot(ticketUnread.has(project, file)) + '</button>';
};
const empty = message => '<div class="empty">' + esc(message) + '</div>';
// Pick a dictionary plural variant (`*One` / `*Other`); zh-CN defines identical text for both.
const countKey = (base, count) => base + (Number(count) === 1 ? 'One' : 'Other');
const intro = (title, subtitle, buttons = '') => '<div class="intro"><div><h1>' + esc(title) + '</h1><p>' + esc(subtitle) + '</p></div><div class="actions">' + buttons + '</div></div>';
const iconSeedTone = seed => {
  if (typeof seed === 'number' && Number.isFinite(seed)) return Math.abs(Math.trunc(seed)) % 3;
  const text = String(seed ?? '');
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return Math.abs(hash) % 3;
};
const icon = (seed, size = '') => {
  const tone = iconSeedTone(seed);
  return '<span class="project-icon color-' + tone + ' ' + size + '">' + ['◈','▦','⌁'][tone] + '</span>';
};
const allIssues = project => (project?.features ?? []).flatMap(feature => feature.issues ?? []);
const checking = isCheckingIssue;
const blocked = issue => !issue.complete && !issue.cancelled && (issue.waiting.length || checking(issue));
const needsAttention = issue => issue.acceptance || issue.decision || needsStatusReview(issue);
// Progress counts exclude cancelled tickets from the denominator: work that
// was decided against is not pending work, so a spec or project whose tickets
// are all complete or cancelled shows a full bar instead of a fake remainder.
const progressStats = issues => {
  const cancelled = issues.filter(issue => issue.cancelled).length;
  return {
    done: issues.filter(issue => issue.complete).length,
    cancelled,
    total: issues.length - cancelled,
  };
};
// One shared progress row for project cards and spec summaries: the note about
// cancelled tickets merges into the label so no extra style hook is needed,
// and a spec with nothing left to implement says so instead of a 0/0 bar.
const progressMarkup = (issues, { label = t('overview.progressDoneLabel'), ariaName = label, emptyLabel = t('overview.progressEmpty') } = {}) => {
  if (!issues.length) return '';
  const { done, cancelled, total } = progressStats(issues);
  if (!total) return '<div class="progress-label"><span>' + esc(emptyLabel) + '</span></div>';
  const note = cancelled ? t('overview.progressCancelledNote', { count: cancelled }) : '';
  return '<div class="progress-label"><span>' + esc(label + note) + '</span><strong>' + done + ' / ' + total +
    '</strong></div><progress aria-label="' + esc(ariaName + note + ' ' + done + ' / ' + total) + '" value="' + done + '" max="' + total + '"></progress>';
};
// Whether a ticket waits for a person lives in the shared judgment module
// (actions.mjs), so the page and the query command never disagree.
const ATTENTION_LIMIT = 6;
const REFRESH_COOLDOWN_MS = 3000;
// Each filter tuple keeps its `[id, label, predicate]` contract while resolving
// `label` through a live getter so language switches never leave stale labels.
const issueFilter = (id, messageKey, match) => {
  const tuple = [id, '', match];
  Object.defineProperty(tuple, 1, { enumerable: true, get: () => t(messageKey) });
  return Object.freeze(tuple);
};
const ISSUE_FILTERS = [
  issueFilter('all', 'common.all', () => true),
  issueFilter('incomplete', 'project.filterIncomplete', issue => !issue.complete && !issue.cancelled),
  issueFilter('actionable', 'project.filterActionable', issue => isActionable(issue)),
  issueFilter('research', 'project.filterResearch', issue => issue.kind === 'exploration' && isActionable(issue) && issueTypeMeta(issue.type)?.id === 'research'),
  issueFilter('blocked', 'project.filterBlocked', issue => Boolean(blocked(issue))),
  issueFilter('attention', 'project.filterAttention', issue => Boolean(needsAttention(issue))),
];
const sliceAttention = (items, expanded = false, limit = ATTENTION_LIMIT) => {
  const total = items.length;
  const hasMore = total > limit;
  const visible = expanded || !hasMore ? items : items.slice(0, limit);
  return { visible, total, hasMore, expanded: Boolean(expanded && hasMore) };
};
const issueFilterTags = issue => ISSUE_FILTERS.filter(([, , match]) => match(issue)).map(([id]) => id);
const matchesIssueFilter = (tags, text, filterId = 'all', query = '') => {
  const statusMatch = filterId === 'all' || tags.includes(filterId);
  const normalized = String(query || '').trim().toLowerCase();
  const textMatch = !normalized || String(text || '').toLowerCase().includes(normalized);
  return statusMatch && textMatch;
};
const current = pickCurrentFeature;
const next = feature => {
  const text = strip(feature?.current?.body);
  return text ? text.split(/(?<=。)\s*/).filter(Boolean).at(-1) : feature?.issues.find(issue => issue.acceptance || isActionable(issue))?.name;
};

async function api(url, options = {}) {
  const headers = { 'Accept-Language': state.locale, ...(options.headers ?? {}) };
  const response = await fetch(url, { ...options, headers });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || t('common.temporarilyUnavailable'));
  return result;
}

const mutate = (endpoint, body) => api('/api/' + endpoint, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('#toast').classList.remove('visible'), 2300);
}

async function copy(value) {
  try { await navigator.clipboard.writeText(value); toast(t('common.copied')); }
  catch { toast(t('common.copyFailed')); }
}

function setTheme() {
  document.documentElement.dataset.theme = state.theme;
  $('#theme').textContent = state.theme === 'dark' ? '☼' : '◐';
  const label = state.theme === 'dark' ? t('topbar.themeToLight') : t('topbar.themeToDark');
  $('#theme').setAttribute('aria-label', label);
  $('#theme').setAttribute('title', label);
}

function applyLocaleChrome() {
  setLocale(state.locale);
  if (!hasDom) return;
  document.documentElement.lang = state.locale;
  document.title = t('app.title');
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.setAttribute('title', t(el.dataset.i18nTitle));
  // The search shortcut reads ⌘K on macOS; the static markup ships the Ctrl K default.
  const searchKbd = $('.search-kbd');
  if (searchKbd) searchKbd.textContent = searchShortcutLabel();
  if (isMacPlatform()) $('#search-trigger')?.setAttribute('title', t('topbar.searchTitleMac'));
  const menuBtn = $('#menu');
  if (menuBtn) {
    const menuLabel = t(menuBtn.getAttribute('aria-expanded') === 'true' ? 'nav.collapseSidebar' : 'nav.expandSidebar');
    menuBtn.setAttribute('aria-label', menuLabel);
    menuBtn.setAttribute('title', menuLabel);
  }
  const langBtn = $('#lang');
  if (langBtn) {
    const next = toggleLocale(state.locale);
    const targetName = next === 'zh-CN' ? t('locale.zhName') : t('locale.enName');
    langBtn.dataset.active = state.locale;
    langBtn.setAttribute('aria-label', t('topbar.languageSwitchAria'));
    langBtn.setAttribute('title', t('topbar.languageSwitchTitle', { target: targetName }));
  }
  // Search entries bake localized type labels and badges at index time; rebuild
  // from the already-loaded catalog so an open search reflects the new locale.
  state.searchIndex = buildSearchIndex(state.projects, statuses);
  const searchDialog = $('#search-dialog');
  if (searchDialog?.dataset.ready) {
    ensureSearchDialogShell();
    if (searchDialog.open) updateSearchResults();
  }
  const editorDialog = $('#editor');
  if (editorDialog?.open) {
    // Keep in-progress form input intact; only refresh the dialog chrome.
    const closeBtn = editorDialog.querySelector('[data-dismiss]');
    if (closeBtn) closeBtn.setAttribute('aria-label', t('common.close'));
  }
}

function decisionPage(viewState = state) {
  return intro(t('decisions.introTitle'), t('decisions.introSubtitle')) +
    decisionBoardMarkup({ records: decisionRecords(viewState.projects ?? []), filter: viewState.decisionFilter || 'all' });
}

function infoRow(name, project, file, detail, symbol, suffix = '', tone = '', ctxKind = '', detailType = '') {
  const ctxAttrs = project && project !== 'handoff' && file
    ? ' data-ctx-doc="' + esc(file) + '" data-ctx-project="' + esc(project) + '"' + (ctxKind ? ' data-ctx-kind="' + esc(ctxKind) + '"' : '')
    : '';
  const tooltip = docTooltip(project, file);
  return '<div class="row"' + ctxAttrs + (tooltip ? ' title="' + esc(tooltip) + '"' : '') + '><span class="row-icon' + (tone ? ' ' + esc(tone) : '') + '">' + symbol + '</span><div>' + doc(name,project,file,'link','',detailType) + '<small>' +
    esc(detail) + '</small></div>' + suffix + '</div>';
}

function projectCard(project, index) {
  const feature = current(project);
  const issues = allIssues(project);
  const inboxCount = project.inbox?.length ?? 0;
  const bugCount = project.bugs?.length ?? 0;
  const triageSummary = inboxCount || bugCount
    ? [inboxCount ? t('overview.triageSummaryInbox', { count: inboxCount }) : '', bugCount ? t('overview.triageSummaryBugs', { count: bugCount }) : ''].filter(Boolean).join(' · ')
    : '';
  return '<a class="panel project-card" href="' + href(project.id,feature?.id) + '"><div class="card-top">' + icon(project.id) + '<span>↗</span></div><h3>' +
    esc(project.name) + unreadDot(projectUnread(project)) + '</h3><p class="feature-line">' + esc(project.error || feature?.name || (triageSummary ? t('overview.triageFallback') : t('overview.noSummary'))) + '</p><p class="next-line">' +
    esc(next(feature) || (feature ? t('overview.openForProgress') : (triageSummary || t('overview.openMarkdown')))) + '</p>' +
    progressMarkup(issues, { ariaName: t('overview.progressDoneAria') }) + '<div class="card-meta"><span><i></i> ' + esc(t('overview.actionableCount', { count: issues.filter(isActionable).length })) +
    '</span><span>' + esc(t('overview.blockedCount', { count: issues.filter(blocked).length })) + '</span></div></a>';
}

const ONBOARDING_DOC_KEYS = [
  ['.scratch/*/spec.md', 'onboarding.docSpec'],
  ['.scratch/*/map.md', 'onboarding.docMap'],
  ['.scratch/*/issues/', 'onboarding.docIssues'],
  ['docs/adr/', 'onboarding.docAdr'],
  ['GLOSSARY.md', 'onboarding.docGlossary'],
  ['inbox/ · bugs/ · docs/research/', 'onboarding.docTriage'],
];

function onboardingOverview() {
  return '<section class="onboarding panel" aria-label="' + esc(t('onboarding.aria')) + '">' +
    '<div class="onboarding-head"><div class="live-label"><i></i> ' + esc(t('onboarding.badge')) + '</div>' +
    '<h1>' + esc(t('onboarding.title')) + '</h1>' +
    '<p>' + esc(t('onboarding.description')) + '</p>' +
    '<div class="actions"><button type="button" class="button primary" data-add="project">' + esc(t('onboarding.registerLocal')) + '</button>' +
    '<button type="button" class="button" data-demo-project>' + esc(t('onboarding.loadDemo')) + '</button></div></div>' +
    '<ul class="onboarding-paths" aria-label="' + esc(t('onboarding.conventionsAria')) + '">' +
    ONBOARDING_DOC_KEYS.map(([path, key]) => '<li class="onboarding-path"><code>' + esc(path) + '</code><span>' + esc(t(key)) + '</span></li>').join('') +
    '</ul><p class="hint">' + esc(t('onboarding.hint')) + '</p></section>';
}

function renderOverview(viewState = state) {
  const projects = viewState.projects ?? [];
  if (!projects.length) return onboardingOverview();
  const issues = projects.flatMap(project => project.features.flatMap(feature => feature.issues.map(issue => ({project,feature,issue}))));
  // The overview entries and the local query command share one judgment: every
  // ticket is judged once here, and each list is just a filter on that result,
  // so counts, lists and `node query.mjs --action …` always agree.
  const judged = issues.map(entry => ({...entry, action: issueAction(entry.issue, {issues: entry.feature.issues ?? []})}));
  const actionableItems = judged.filter(entry => entry.action.id === 'actionable');
  const visibleActionableItems = viewState.autoAcceptanceOnly ? actionableItems.filter(entry => !entry.issue.requiresHumanAcceptance) : actionableItems;
  const waitingItems = judged.filter(entry => entry.action.id === 'waiting');
  const checkingItems = judged.filter(entry => entry.action.id === 'checking');
  const actionableOpen = Boolean(viewState.actionableOpen);
  const waitingOpen = Boolean(viewState.waitingOpen);
  const checkingOpen = Boolean(viewState.checkingOpen);
  const humanOpen = Boolean(viewState.humanOpen);
  // 等人处理 covers every human-waiting action: 待人工处理 (ready-for-human),
  // 待拍板 and 待人工验收 (both requested in the record). Completed and
  // cancelled tickets never reach this filter, so done work stays done.
  const humanItems = judged.filter(entry => entry.action.id.startsWith('awaiting-'));
  // Three metrics are list entries, all sharing one judgment with the query
  // command: pointer and keyboard open them alike, and each count is its list
  // length. Waiting (等前置) and checking (依赖待核对) are kept apart so a
  // ticket blocked by a known unfinished prerequisite never mixes with one
  // whose dependency record itself is in doubt.
  const metricDiv = (symbol,label,value,tone) => '<div class="panel metric"><span class="row-icon ' + tone + '">' + symbol +
    '</span><div><small>' + label + '</small><strong>' + value + '</strong></div></div>';
  const metricButton = (dataAttr,controlId,symbol,label,items,tone,open) =>
    '<button type="button" class="panel metric metric-button" data-' + dataAttr + ' aria-expanded="' + String(open) +
    '" aria-controls="' + controlId + '"><span class="row-icon ' + tone + '">' + symbol + '</span><div><small>' + label +
    '</small><strong>' + items.length + '</strong></div></button>';
  const metrics = metricDiv('▣', t('overview.registeredProjects'), projects.length, 'blue') +
    metricButton('actionable-toggle','actionable-section','↗', t('overview.actionableTickets'), actionableItems,'cyan',actionableOpen) +
    metricButton('waiting-toggle','waiting-section','◷', t('overview.waitingTickets'), waitingItems,'red',waitingOpen) +
    metricButton('checking-toggle','checking-section','⚠', t('overview.checkingTickets'), checkingItems,'amber',checkingOpen) +
    metricButton('human-toggle','human-section','☝', t('overview.humanTickets'), humanItems,'purple',humanOpen);
  const errorProjects = projects.filter(project => project.error);
  const readErrorNote = errorProjects.length
    ? '<p class="hint">' + esc(t('overview.readErrorNote', {
        count: errorProjects.length,
        names: errorProjects.map(project => project.name).join(t('common.listSeparator')),
      })) + '</p>'
    : '';
  // One overview-list row: title, its feature scope, recorded status and one
  // reason line per judgment reason share the flexible middle column (reasons
  // wrap onto their own lines on narrow screens); the project name lives in
  // the group head above, the action badge stays at the edge, and the whole
  // row keeps the issue context menu and dock detail.
  const trackedTone = action => action.id === 'waiting' ? 'red' : action.id === 'checking' ? 'amber'
    : action.id === 'awaiting-acceptance' ? 'amber' : action.id === 'awaiting-decision' ? 'purple'
    : action.id === 'awaiting-review' ? 'amber' : action.id === 'awaiting-human' ? 'blue' : 'cyan';
  const trackedRow = ({project,feature,issue,action}) => {
    const raw = statuses[issue.canonicalStatus] || statuses[issue.status] || issue.status || t('common.unrecorded');
    const tone = trackedTone(action);
    const symbol = action.id === 'waiting' ? '◷' : action.id === 'checking' ? '⚠' : action.id.startsWith('awaiting-') ? '☝' : '↗';
    const tooltip = docTooltip(project.id, issue.path);
    return '<div class="row" data-ctx-doc="' + esc(issue.path) + '" data-ctx-project="' + esc(project.id) + '" data-ctx-kind="issue"' +
      (tooltip ? ' title="' + esc(tooltip) + '"' : '') + '>' +
      '<span class="row-icon ' + tone + '">' + symbol + '</span><div>' +
      doc(issue.name,project.id,issue.path,'link','','issue') +
      '<small>' + esc(feature.name) + '</small>' +
      '<small>' + esc(t('dock.rawStatus', { status: raw })) + '</small>' +
      action.reasons.map(reason => '<small class="row-reason">' + esc(reason) + '</small>').join('') +
      '</div><div class="actions">' + badges(action.label,tone) + (issue.requiresHumanAcceptance ? badges(t('common.requiresHumanAcceptance'),'amber') : '') + '</div></div>';
  };
  // Cross-project lists (可开工/等前置/依赖待核对/等人处理) group their rows
  // by project so tickets from different projects never blur together: each
  // group gets a head with the project's own card icon, name and count, and
  // rows inside a group only name their feature.
  const trackedGroups = items => {
    const order = [];
    const byProject = new Map();
    for (const entry of items) {
      if (!byProject.has(entry.project.id)) {
        byProject.set(entry.project.id, []);
        order.push(entry.project);
      }
      byProject.get(entry.project.id).push(entry);
    }
    return order.map(project => {
      const group = byProject.get(project.id);
      const colorIndex = Math.max(0, projects.findIndex(item => item.id === project.id));
      return '<div class="row-group-head">' + icon(colorIndex) + '<strong>' + esc(project.name) + '</strong>' +
        '<span class="badge">' + group.length + '</span></div>' + group.map(trackedRow).join('');
    }).join('');
  };
  const trackedSection = (attr,title,items,open,emptyMessage,caption,controls = '') =>
    '<section id="' + attr + '-section" class="section" aria-label="' + esc(title) + '">' +
    '<div class="section-title"><div class="section-heading"><h2>' + esc(title) + '</h2><span class="badge">' + items.length + '</span></div>' +
    '<small>' + esc(caption) + '</small></div>' + controls +
    '<div class="panel">' + (items.length ? trackedGroups(items) : empty(emptyMessage)) + '</div></section>';
  const actionableSection = trackedSection('actionable', t('overview.actionableTickets'), visibleActionableItems, actionableOpen,
    viewState.autoAcceptanceOnly ? t('overview.emptyAutoAcceptable') : t('overview.emptyActionable'), t('overview.actionableCaption'),
    '<label class="hint"><input type="checkbox" data-auto-acceptance-filter' + (viewState.autoAcceptanceOnly ? ' checked' : '') + '> ' + esc(t('overview.onlyAutoAcceptance')) + '</label>');
  const waitingSection = trackedSection('waiting', t('overview.waitingTickets'), waitingItems, waitingOpen,
    t('overview.emptyWaiting'), t('overview.waitingCaption'));
  const checkingSection = trackedSection('checking', t('overview.checkingTickets'), checkingItems, checkingOpen,
    t('overview.emptyChecking'), t('overview.checkingCaption'));
  const humanSection = trackedSection('human', t('overview.humanTickets'), humanItems, humanOpen,
    t('overview.emptyHuman'), t('overview.humanCaption'));
  const decisions = [...new Map(decisionRecords(projects).map(item => [item.project.id + item.path,item])).values()].slice(0,3);
  const decisionsSection = '<section class="section"><div class="section-title"><h2>' + esc(t('overview.decisionEntry')) + '</h2><a class="link" href="#decisions">' + esc(t('overview.allDecisions')) + '</a></div><div class="panel">' +
    (decisions.map(item => infoRow(item.name,item.project.id,item.path,item.project.name,'◇')).join('') || empty(t('overview.emptyDecisions'))) + '</div></section>';
  return '<section class="hero"><canvas id="hero-art" aria-hidden="true"></canvas><div class="hero-text"><div class="live-label"><i></i> ' +
    esc(t(countKey('overview.heroBadge', projects.length), { count: projects.length })) + '</div><h1>' + esc(t('overview.heroTitleLead')) + '<span>' + esc(t('overview.heroTitleAccent')) + '</span></h1><p>' + esc(t('overview.heroSubtitle')) + '</p>' +
    '<div class="actions"><a class="button primary" href="#overview" data-scroll="projects">' + esc(t('overview.viewProjects')) + '</a><a class="button" href="#decisions">' + esc(t('overview.readDecisions')) + '</a></div></div></section>' +
    '<div class="metrics">' + metrics + '</div>' + readErrorNote +
    (actionableOpen ? actionableSection : '') +
    (waitingOpen ? waitingSection : '') +
    (checkingOpen ? checkingSection : '') +
    (humanOpen ? humanSection : '') +
    '<section id="projects" class="section"><div class="section-title"><h2>' + esc(t('overview.projectProgress')) + '</h2><button class="link" data-add="project">' + esc(t('overview.registerProjectAction')) + '</button></div><div class="project-grid">' +
    (projects.map(projectCard).join('') || empty(t('overview.emptyProjects'))) + '</div></section>' +
    '<div class="summary-grid"><section class="section"><div class="section-title"><h2>' + esc(t('overview.needsAttention')) + '</h2></div><div class="panel"><div class="quiet"><span class="row-icon green">✓</span>' +
      esc(humanItems.length ? t(countKey('overview.attentionSummary', humanItems.length), { count: humanItems.length }) : t('overview.noAttention')) +
      '</div></div></section>' +
      decisionsSection + '</div>';
}
const overview = () => renderOverview(state);

function issueState(issue) {
  const { label, tone } = issueStatusMeta(issue, statuses);
  return badges(label, tone);
}

// Tickets with a written implementation/acceptance record but a non-terminal
// status already show 状态待核对; other non-terminal statuses (ready-for-human,
// blocked, claimed...) carry a separate badge so done work stays recognisable.
function recordBadge(issue) {
  if (!needsStatusReview(issue)) return '';
  const { label } = issueStatusMeta(issue, statuses);
  return label === t('status.awaitingReview') ? '' : badges(t('common.hasImplementationRecord'), 'amber');
}

const issueActionButton = (attrs, iconName, label, title = '') =>
  '<button type="button" class="icon issue-action" ' + attrs + ' aria-label="' + esc(label) + '" title="' + esc(title || label) + '">' +
  uiIcon(iconName) + '</button>';

function issueActionsMarkup(project, issue) {
  const relPath = normalizeRelPath(issue?.path);
  const absPath = project?.root && relPath ? joinAbsPath(project.root, relPath) : '';
  const buttons = [
    relPath ? issueActionButton('data-copy="' + esc(relPath) + '"', 'path-relative', t('common.copyRelativePath'), t('common.copyRelativePathFor', { path: relPath })) : '',
    absPath ? issueActionButton('data-copy="' + esc(absPath) + '"', 'path-absolute', t('common.copyAbsolutePath'), t('common.copyAbsolutePathFor', { path: absPath })) : '',
    absPath ? issueActionButton('data-dock-open="' + esc(absPath) + '"', 'external-link', t('common.openOriginalAction')) : '',
    project?.id && issue?.path
      ? issueActionButton('data-check="' + esc(issue.path) + '" data-project="' + esc(project.id) + '"', 'clipboard-check', t('common.copyCheckPrompt'))
      : '',
  ].filter(Boolean);
  return buttons.length ? '<div class="issue-actions">' + buttons.join('') + '</div>' : '';
}

function issueCard(project, feature, issue, { draggable = false, overlayPrefs = {}, overlayLayers = [] } = {}) {
  const deps = issue.blockerIds.map(id => {
    const blocker = feature.issues.find(item => item.id === id);
    if (!blocker) return '<span>' + esc(t('graph.missingBlocker', { id })) + '</span>';
    if (blocker.kind !== issue.kind) {
      const status = issueStatusMeta(blocker, statuses);
      const tooltip = docTooltip(project.id, blocker.path);
      return '<button class="link dep-cross" data-doc="' + esc(blocker.path) + '" data-project="' + esc(project.id) + '" data-detail-type="issue"' +
        (tooltip ? ' title="' + esc(tooltip) + '"' : '') + '>' +
        '<span class="dep-source">' + esc(crossSourceLabel(blocker)) + '</span><span class="dep-name">' + esc(blocker.name) +
        '</span><span class="dep-status ' + esc(status.tone) + '">' + esc(status.label) + '</span></button>';
    }
    return doc(blocker.name,project.id,blocker.path,'link','','issue');
  }).join('');
  const mapAttr = feature?.map?.path ? ' data-ctx-map="' + esc(feature.map.path) + '"' : '';
  const handle = draggable
    ? '<button type="button" class="graph-drag-handle" data-graph-drag-handle="true" aria-label="' + esc(t('project.dragCard')) + '" title="' + esc(t('project.dragCard')) + '">⋮⋮</button>'
    : '';
  const cardMeta = [
    issue.criteria.total ? t('common.itemsCheckedShort', { checked: issue.criteria.checked, total: issue.criteria.total }) : '',
    issue.progressNote?.trim() ? esc(clip(issue.progressNote)) : '',
  ].filter(Boolean).join(' · ');
  const rawStatus = statuses[issue.canonicalStatus] || statuses[issue.status] || issue.status || t('common.unrecorded');
  const slots = resolveIssueOverlays(issue, { prefs: overlayPrefs, layers: overlayLayers });
  const tooltip = docTooltip(project.id, issue.path, slots.tooltipLines.length ? [issue.path, ...slots.tooltipLines].join('\n') : '');
  const activeClass = slots.active
    ? ' is-overlay-active overlay-active-' + esc(slots.active.tone)
    : '';
  const overlaySearchAttr = slots.searchText ? ' data-overlay-search="' + esc(slots.searchText) + '"' : '';
  return '<article class="panel issue' + activeClass + '" data-issue="' + esc(issue.id) + '" data-filters="' + esc(issueFilterTags(issue).join(' ')) + '" data-ctx-doc="' + esc(issue.path) + '" data-ctx-project="' + esc(project.id) + '" data-ctx-kind="issue" data-ctx-issue-kind="' + esc(issue.kind) + '"' + mapAttr +
    overlaySearchAttr +
    (tooltip ? ' title="' + esc(tooltip) + '"' : '') + '><div class="card-top"><div class="card-top-lead">' + handle + overlayActiveMarkup(slots.active) + issueState(issue) + recordBadge(issue) + (issue.requiresHumanAcceptance && !issue.complete && !issue.cancelled ? badges(t('common.requiresHumanAcceptance'),'amber') : '') + issueTypeBadge(issue.type) + '</div><small>' +
    cardMeta + '</small></div><h3>' +
    doc(issue.name,project.id,issue.path,'link','','issue') + '</h3><small>' + esc(t('dock.rawStatus', { status: rawStatus })) + '</small>' +
    overlayRowsMarkup(slots.rows, { compact: draggable, projectId: project.id, issuePath: issue.path }) +
    (deps ? '<div class="deps">' + deps + '</div>' : '') +
    issueActionsMarkup(project, issue) + '</article>';
}

function mapView(project,feature) {
  const parts = [
    [t('project.mapGoal'),/^(目标|目的地|destination|goal)$/i,'◎'],
    [t('project.mapCurrent'),/^(当前决策顺序|当前推进|当前位置|当前唯一下一步|最新断点|current position|frontier|current focus|next step)$/i,'⌖'],
    [t('project.mapDecisions'),/^(决策索引|已确定的边界|decisions.so.far)$/i,'✓'],
    [t('project.mapFog'),/^(后续待摸清的边界|尚未明确|not yet specified|fog.*)$/i,'◌'],
  ];
  const shown = new Set();
  const block = (name,symbol,content) => '<section class="map-stop"><span class="stop-icon">' + symbol + '</span><div class="panel stop-body"><h2>' +
    esc(name) + '</h2>' + content + '</div></section>';
  const cards = parts.map(([name,pattern,symbol]) => {
    const paragraphs = feature.mapSections.filter(part => pattern.test(part.title));
    paragraphs.forEach(part => shown.add(part));
    return paragraphs.length ? block(name,symbol,paragraphs.map(part => '<h3 class="src-title">' + esc(part.title) + '</h3><div class="markdown">' + part.html + '</div>').join('')) : '';
  }).join('');
  const rest = feature.mapSections.filter(part => !shown.has(part));
  const ready = feature.issues.filter(issue => issue.kind === 'exploration' && isActionable(issue));
  return '<div class="map-layout" data-preview-project="' + esc(project.id) + '"><div class="map-route">' + cards +
    (rest.length ? block(t('project.mapOther'),'＋',rest.map(part => '<details><summary>' + esc(part.title) + '</summary><div class="markdown">' + part.html + '</div></details>').join('')) : '') +
    '</div><aside class="panel map-aside"><h2>' + esc(t('project.mapNext')) + '</h2>' +
    (ready.map(issue => '<div class="map-ready">' + issueTypeBadge(issue.type) + doc(issue.name,project.id,issue.path,'link','','issue') + '</div>').join('') || '<p>' + esc(t('project.mapEmpty')) + '</p>') +
    doc(t('project.viewMapOriginal'),project.id,feature.map.path,'button','map') + '</aside></div>';
}

function graphView(project, feature, issues, kind = 'implementation', { overlayPrefs = {}, overlayLayers = [] } = {}) {
  const layers = computeGraphLayers(issues,feature.issues);
  const graphKey = (project?.id ?? '') + '/' + (feature?.id ?? '') + '/' + kind;
  return '<div class="graph-stage" data-graph-key="' + esc(graphKey) + '">' +
    '<div class="graph-toolbar">' +
    '<span class="graph-toolbar-hint">' + esc(t('project.graphToolbarHint')) + '</span>' +
    '<div class="graph-toolbar-actions">' +
    '<div class="graph-zoom-group" role="group" aria-label="' + esc(t('project.zoomGroupAria')) + '">' +
    '<button type="button" class="button graph-zoom-btn" data-graph-zoom="out" aria-label="' + esc(t('project.zoomOut')) + '" title="' + esc(t('project.zoomOutTitle')) + '">' + uiIcon('minus') + '</button>' +
    '<button type="button" class="button graph-zoom-btn graph-zoom-value" data-graph-zoom="reset" aria-label="' + esc(t('project.zoomReset')) + '" title="' + esc(t('project.zoomResetTitle')) + '">100%</button>' +
    '<button type="button" class="button graph-zoom-btn" data-graph-zoom="in" aria-label="' + esc(t('project.zoomIn')) + '" title="' + esc(t('project.zoomInTitle')) + '">' + uiIcon('plus') + '</button>' +
    '<button type="button" class="button graph-zoom-btn" data-graph-zoom="fit" aria-label="' + esc(t('project.zoomFit')) + '" title="' + esc(t('project.zoomFitTitle')) + '">' + uiIcon('scan') + '</button>' +
    '</div>' +
    '<button type="button" class="button graph-tool-btn" data-graph-reset-layout="true" aria-label="' + esc(t('project.resetLayout')) + '" title="' + esc(t('project.resetLayoutTitle')) + '" hidden>' + uiIcon('rotate-ccw') + '</button>' +
    '<button type="button" class="button graph-tool-btn" data-graph-unlock="true" aria-label="' + esc(t('project.unlock')) + '" title="' + esc(t('project.unlockTitle')) + '" hidden>' + uiIcon('lock-open') + '</button>' +
    '<button type="button" class="button graph-tool-btn" data-graph-expand="true" aria-pressed="false" aria-label="' + esc(t('project.expandGraph')) + '" title="' + esc(t('project.expandGraphTitle')) + '">' + uiIcon('maximize') + '</button>' +
    '</div></div>' +
    '<div class="graph-scroll" aria-label="' + esc(t('project.graphAria')) + '" tabindex="0"><div class="graph-canvas-sizer"><div class="graph-canvas"><div class="graph"><canvas class="graph-lines graph-lines-base" aria-hidden="true"></canvas>' +
    layers.map(({isCycle,title,items}) =>
      '<section class="graph-level' + (isCycle ? ' graph-level-cycle' : '') + '"><h3>' + esc(title) +
      '</h3>' + items.map(issue => issueCard(project, feature, issue, { draggable: true, overlayPrefs, overlayLayers })).join('') + '</section>').join('') +
    '<canvas class="graph-lines graph-lines-overlay" aria-hidden="true"></canvas></div></div></div></div></div>';
}

function crossDependenciesPanel(project, feature) {
  const cross = collectCrossDependencies(feature.issues, statuses);
  if (!cross.length) return '';
  return '<section class="panel graph-cross-panel" aria-label="' + esc(t('graph.crossPanelAria')) + '">' +
    '<h3>' + esc(t('graph.crossPanelTitle', { count: cross.length })) + '</h3><div class="graph-cross-list">' +
    cross.map(({ issue, blocker, targetLabel, blockerStatus }) =>
      '<div class="graph-cross-item">' +
      badges(crossSourceLabel(blocker), blocker.kind === 'exploration' ? 'blue' : 'purple') +
      doc(blocker.name, project.id, blocker.path, 'link', '', 'issue') +
      badges(blockerStatus.label, blockerStatus.tone) +
      '<span class="graph-cross-arrow" aria-hidden="true">→</span>' +
      badges(targetLabel) +
      doc(issue.name, project.id, issue.path, 'link', '', 'issue') +
      '</div>').join('') + '</div></section>';
}

// 一级标题即状态，按紧急程度排列：等人处理 › 开发中 › 未开工 › 已完成 › 无需实施 › 暂无票据。
// 单票归类复用总览与查询命令共用的判断（issueAction），各处读数一致。
const FEATURE_STATE_ORDER = ['attention', 'active', 'idle', 'done', 'cancelled', 'empty'];
const FEATURE_STATE_KEYS = {
  attention: 'project.stateAttention',
  active: 'project.stateActive',
  idle: 'project.stateIdle',
  done: 'project.stateDone',
  cancelled: 'project.stateCancelled',
  empty: 'project.stateEmpty',
};
// 类型只在行尾给非常规条目加标签，普通规格不加：只有票据、没有规格与地图的目录（kind 为 null）
// 标「仅票据」；kind 字段缺失（旧接口缓存或解析失败）按纯规格处理，不加标签。
const FEATURE_TYPE_KEYS = { both: 'project.tagBoth', map: 'project.tagMap', tickets: 'project.tagTickets' };
const featureKindOf = feature => (feature?.kind === null ? 'tickets' : FEATURE_TYPE_KEYS[feature?.kind] ? feature.kind : 'spec');
const ATTENTION_NOTES = [
  ['awaiting-acceptance', 'project.noteAwaitingAcceptance'],
  ['awaiting-decision', 'project.noteAwaitingDecision'],
  ['awaiting-review', 'project.noteAwaitingReview'],
  ['awaiting-human', 'project.noteAwaitingHuman'],
];

function featureState(feature) {
  const issues = feature.issues ?? [];
  // Same denominator rule as the spec summary and project cards: cancelled
  // tickets leave the count, so a fully settled feature reads as settled.
  const { done, cancelled, total } = progressStats(issues);
  if (!issues.length) return { id: 'empty', notes: [] };
  if (!total) return { id: 'cancelled', notes: [t('project.noteCancelled', { count: cancelled })] };
  const open = issues.filter(issue => !issue.complete && !issue.cancelled);
  const actions = open.map(issue => issueAction(issue, { issues }).id);
  const count = id => actions.filter(action => action === id).length;
  const working = count('claimed') + count('progressing');
  const stuck = count('waiting') + count('checking');
  const attention = ATTENTION_NOTES.filter(([id]) => count(id)).map(([id, key]) => count(id) + ' ' + t(key));
  const notes = [
    done + '/' + total,
    working ? t('project.noteInProgress', { count: working }) : '',
    ...attention,
    count('actionable') ? t('project.noteActionable', { count: count('actionable') }) : '',
    stuck ? t('project.noteBlocked', { count: stuck }) : '',
    cancelled ? t('project.noteAlsoCancelled', { count: cancelled }) : '',
  ].filter(Boolean);
  if (attention.length) return { id: 'attention', notes };
  if (working || (done > 0 && done < total)) return { id: 'active', notes };
  return { id: done ? 'done' : 'idle', notes };
}

// 选项文本从名称开始，只有名称、目录名标注、来源标注、票据计数与类型标签：原生选项的一行是一串
// 同字体的纯文本，做不出固定宽度的列，行内不放任何依赖文字宽度或符号字体的内容。
// 目录名标注把功能目录名缀在标题后，盘上的功能目录与下拉条目一眼对上；标题本身含目录名、
// 项目根条目（无目录名可标）与功能目录即扫描根（来源标注已含完整路径）不再重复标。
function featureDirectoryNote(feature) {
  const id = String(feature?.id ?? '');
  if (!id || id === '.') return '';
  const base = id.split('/').pop() ?? '';
  return base && base !== feature.name && id !== String(feature?.sourceRoot ?? '') ? t('project.directoryNote', { name: base }) : '';
}

function featureOptionLabel(feature, { source = '' } = {}) {
  const state = featureState(feature);
  const typeKey = FEATURE_TYPE_KEYS[featureKindOf(feature)];
  const tag = typeKey ? t(typeKey) : '';
  return feature.name + featureDirectoryNote(feature) + source +
    (state.notes.length ? ' · ' + state.notes.join(t('project.noteSeparator')) : '') +
    (tag ? ' · ' + tag : '');
}

function renderFeatureOptions(features, selectedId, projectId = '') {
  const byRecent = items => [...items].sort((a, b) =>
    ((b.mtime ?? 0) - (a.mtime ?? 0)) || compareStrings(a.name, b.name));
  const sourceRoots = new Set(features.map(item => item.sourceRoot || ''));
  const annotateSource = sourceRoots.size > 1;
  const sourceLabel = root => (root === '.' ? t('project.projectRoot') : (root || t('project.defaultDir')));
  const option = item => {
    const source = annotateSource ? t('project.sourceNote', { source: sourceLabel(item.sourceRoot || '') }) : '';
    return '<option value="' + esc(item.id) + '"' + (item.id === selectedId ? ' selected' : '') + '>' +
      esc((featureUnread(projectId, item) ? '● ' : '') + featureOptionLabel(item, { source })) + '</option>';
  };
  // 所有项目统一两级：标题是状态并带数量，只有一种状态时也保留标题，同一个控件在各项目长相一致。
  const buckets = Map.groupBy(features, item => featureState(item).id);
  return FEATURE_STATE_ORDER.filter(id => buckets.has(id)).map(id =>
    '<optgroup label="' + esc(t('project.featureGroupLabel', { label: t(FEATURE_STATE_KEYS[id]), count: buckets.get(id).length })) + '">' +
    byRecent(buckets.get(id)).map(option).join('') + '</optgroup>'
  ).join('');
}

function triageRow(project, item, kind) {
  const isBug = kind === 'bug';
  const statusMeta = isBug ? bugStatusMeta(item.status) : null;
  const updated = Number.isFinite(item.mtime) && item.mtime > 0
    ? ' · ' + t('common.updatedAt', { date: formatDate(item.mtime) })
    : '';
  const detail = item.path + updated + (isBug ? ' · ' + t('common.statusWithValue', { status: item.status || t('common.unrecorded') }) : '');
  const statusBadge = isBug ? badges(statusMeta.label, statusMeta.tone) : '';
  const checkBtn = '<button class="link check" type="button" data-check="' + esc(item.path) + '" data-project="' + esc(project.id) + '">' + esc(t('common.copyCheckPromptLink')) + '</button>';
  return infoRow(
    item.title,
    project.id,
    item.path,
    detail,
    isBug ? '⚑' : '◌',
    '<div class="actions">' + statusBadge + checkBtn + '</div>',
    isBug ? statusMeta.tone : 'blue',
    isBug ? 'bug' : 'inbox',
    isBug ? 'bug' : 'inbox',
  );
}

function formatDirHint(dir) {
  const clean = normalizeRelPath(dir).replace(/\/+$/, '');
  if (!clean) return '';
  return clean === '.' ? './' : clean + '/';
}

function triageView(project) {
  const inbox = project.inbox ?? [];
  const bugs = project.bugs ?? [];
  const inboxDir = formatDirHint(project.resolvedDirs?.inbox);
  const bugsDir = formatDirHint(project.resolvedDirs?.bugs);
  const inboxHint = inboxDir
    ? t('triage.inboxHintDir', { dir: inboxDir })
    : t('triage.inboxHintAuto');
  const bugsHint = bugsDir
    ? t('triage.bugsHintDir', { dir: bugsDir })
    : t('triage.bugsHintAuto');
  const parts = [];
  if (inbox.length) {
    parts.push(
      '<section class="section" aria-label="' + esc(t('triage.inbox')) + '">' +
      '<div class="section-title"><div class="section-heading"><h2>' + esc(t('triage.inbox')) + '</h2><span class="badge">' + inbox.length + '</span></div>' +
      '<small>' + esc(inboxHint) + '</small></div>' +
      '<div class="panel">' + inbox.map(item => triageRow(project, item, 'inbox')).join('') + '</div></section>',
    );
  }
  if (bugs.length) {
    parts.push(
      '<section class="section" aria-label="' + esc(t('triage.bugs')) + '">' +
      '<div class="section-title"><div class="section-heading"><h2>' + esc(t('triage.bugs')) + '</h2><span class="badge">' + bugs.length + '</span></div>' +
      '<small>' + esc(bugsHint) + '</small></div>' +
      '<div class="panel">' + bugs.map(item => triageRow(project, item, 'bug')).join('') + '</div></section>',
    );
  }
  return parts.join('');
}

// One glossary term card. The card itself is a focusable button opening the
// source file in the dock; the term title is the same dock entry as a plain
// button, so keyboard and pointer both reach the original.
function glossaryCard(term, projectId) {
  return '<article class="panel glossary-card" data-glossary-open data-ctx-doc="' + esc(term.file) + '" data-ctx-project="' + esc(projectId) + '" role="button" tabindex="0">' +
    '<h3>' + doc(term.term, projectId, term.file, 'link') + '</h3>' +
    '<p class="glossary-definition">' + esc(term.definition) + '</p>' +
    (term.aliases.length ? '<small class="glossary-aliases">' + esc(t('glossary.avoid', { aliases: term.aliases.join(t('common.listSeparator')) })) + '</small>' : '') +
    '<small class="glossary-source">' + esc(term.fileName) + '</small>' +
    '</article>';
}

/**
 * Content of the 通用语言表 tab, rendered from the scan record's glossary
 * files. The view state narrows the cards to one file (`glossaryFile`), one
 * category (`glossaryCategory`) and a query over terms, definitions and
 * aliases (`glossaryQuery`), all three stacked. A filter whose target no
 * longer exists falls back to everything. A selected file whose layout was
 * not recognised shows the hint and the entry to its original instead of
 * terms; in the all-files scope it simply contributes none.
 */
function glossaryView(project, viewState = state) {
  const files = project.glossaryFiles ?? [];
  if (!files.length) return '';
  const section = body => '<section class="section" aria-label="' + esc(t('glossary.title')) + '">' +
    '<div class="section-title"><div class="section-heading"><h2>' + esc(t('glossary.title')) + '</h2></div></div>' + body + '</section>';
  const chip = (attribute, id, label, count, active) =>
    '<button type="button" class="chip" data-' + attribute + '="' + esc(id) + '" aria-pressed="' + (active === id) + '">' +
    esc(label) + ' <span class="chip-count">' + count + '</span></button>';

  // The file switch: 全部文件 plus each language file with its term count.
  const totalTerms = files.reduce((sum, file) => sum + file.terms.length, 0);
  const activeFile = files.some(file => file.path === viewState.glossaryFile) ? viewState.glossaryFile : 'all';
  const fileChips = files.length > 1
    ? '<div class="filter-chips" role="group" aria-label="' + esc(t('glossary.switchFileAria')) + '">' +
      chip('glossary-file', 'all', t('glossary.allFiles'), totalTerms, activeFile) +
      files.map(file => chip('glossary-file', file.path, file.name, file.terms.length, activeFile)).join('') +
      '</div>'
    : '';

  const scoped = activeFile === 'all' ? files : files.filter(file => file.path === activeFile);
  // A scope holding one unrecognised file has no terms to search or filter: the view keeps its original entry.
  if (scoped.length === 1 && !scoped[0].recognized) {
    return section(
      '<div class="glossary-toolbar">' + fileChips + '</div>' +
      empty(t('glossary.unrecognized', { name: scoped[0].name })) +
      '<div class="section-actions">' + doc(t('common.openOriginal'), project.id, scoped[0].path, 'button') + '</div>',
    );
  }
  const scopedTerms = scoped.flatMap(file => file.terms.map(term => ({ ...term, file: file.path, fileName: file.name })));

  const categories = [...new Set(scopedTerms.map(term => term.category).filter(Boolean))];
  const categoryCounts = new Map(categories.map(category => [category, scopedTerms.filter(term => term.category === category).length]));
  const activeCategory = categoryCounts.get(viewState.glossaryCategory) > 0 ? viewState.glossaryCategory : 'all';
  const categoryChips = categories.length
    ? '<div class="filter-chips" role="group" aria-label="' + esc(t('glossary.filterCategoryAria')) + '">' +
      chip('glossary-category', 'all', t('common.all'), scopedTerms.length, activeCategory) +
      categories.map(category => chip('glossary-category', category, category, categoryCounts.get(category), activeCategory)).join('') +
      '</div>'
    : '';

  const query = String(viewState.glossaryQuery ?? '').trim().toLowerCase();
  const matchesQuery = term => !query || [term.term, term.definition, ...term.aliases].some(text => text.toLowerCase().includes(query));
  const shown = scopedTerms.filter(term => (activeCategory === 'all' || term.category === activeCategory) && matchesQuery(term));
  return section(
    '<div class="glossary-toolbar">' +
    '<label class="filter">' + esc(t('glossary.findTerm')) + '<input id="glossary-filter" placeholder="' + esc(t('glossary.searchPlaceholder')) + '" value="' + esc(viewState.glossaryQuery ?? '') + '"></label>' +
    fileChips +
    '<div class="filter-bar">' + categoryChips + '<small class="filter-count">' + esc(t('glossary.showing', { shown: shown.length, total: scopedTerms.length })) + '</small></div>' +
    '</div>' +
    (shown.length
      ? '<div class="glossary-grid">' + shown.map(term => glossaryCard(term, project.id)).join('') + '</div>'
      : empty(t('glossary.empty'))),
  );
}

/** Resolve a glossary card click when it hits the card chrome rather than controls or a text selection. */
function glossaryCardClickTarget(target, selectionText = '') {
  if (!target?.closest || String(selectionText || '')) return null;
  const card = target.closest('.glossary-card[data-glossary-open]');
  if (!card) return null;
  if (target.closest('button, a, input, select, textarea')) return null;
  return card;
}

// Preset order for well-known knowledge source directories; custom directories keep their relative path.
const KNOWLEDGE_SOURCE_IDS = ['knowledge', 'logs'];
const knowledgeSourceLabel = id => (id === 'knowledge' ? t('knowledge.sourceKnowledge') : id === 'logs' ? t('knowledge.sourceLogs') : id);
// Locale-neutral bucket key for documents whose frontmatter names no type or no lifecycle.
const KNOWLEDGE_UNTAGGED = 'untagged';
const knowledgeFacetLabel = value => (value === KNOWLEDGE_UNTAGGED ? t('knowledge.untagged') : value);

// One research ticket row: the ticket opens like any ticket and carries its status badge.
function knowledgeTicketRow(ticket, projectId) {
  const { label, tone } = issueStatusMeta(ticket, statuses);
  const raw = statuses[ticket.canonicalStatus] || statuses[ticket.status] || ticket.status || t('common.unrecorded');
  return infoRow(
    ticket.name,
    projectId,
    ticket.path,
    t('dock.rawStatus', { status: raw }),
    '✦',
    '<div class="actions">' + badges(label, tone) + recordBadge(ticket) + '</div>',
    tone,
    'issue',
    'issue',
  );
}

// One knowledge document row: title, type and date; the original opens in the dock.
function knowledgeDocRow(file, projectId) {
  const detail = [file.type ? knowledgeFacetLabel(file.type) : t('knowledge.untagged'), file.updated || file.created].filter(Boolean).join(' · ');
  return infoRow(file.title, projectId, file.path, detail, '▤');
}

/**
 * Content of the 知识与调研 tab, rendered from the scan record's knowledge
 * census and the lazily fetched document list. The research tickets render
 * immediately; the document list shows a loading, error (with retry) or ready
 * state from the knowledge cache. The view state narrows the documents to one
 * source directory (`knowledgeSource`), one frontmatter type
 * (`knowledgeType`) and one lifecycle (`knowledgeLifecycle`), plus a query
 * over titles and aliases (`knowledgeQuery`), all four stacked. A filter
 * whose target no longer exists falls back to everything; type and lifecycle
 * chips follow the source scope, like the glossary categories follow the file
 * scope.
 */
function knowledgeView(project, viewState = state) {
  const knowledge = project.knowledge;
  if (!knowledge) return '';
  const section = body => '<section class="section" aria-label="' + esc(t('knowledge.title')) + '" data-knowledge data-project="' + esc(project.id) + '">' +
    '<div class="section-title"><div class="section-heading"><h2>' + esc(t('knowledge.title')) + '</h2></div></div>' + body + '</section>';

  const tickets = knowledge.tickets ?? [];
  const ticketBlock = tickets.length
    ? '<h3 class="knowledge-heading">' + esc(t('knowledge.researchTickets')) + '</h3><div class="panel knowledge-tickets">' +
      tickets.map(ticket => knowledgeTicketRow(ticket, project.id)).join('') + '</div>'
    : '';

  const cached = viewState.knowledgeCache?.get?.(project.id) ?? viewState.knowledge ?? null;
  const loading = cached ? cached.status === 'loading' : Boolean(viewState.knowledgeLoading ?? true);
  if (loading) {
    return section(ticketBlock + '<p class="hint">' + esc(t('knowledge.loading')) + '</p>');
  }
  if (cached?.status === 'error') {
    return section(ticketBlock + empty(cached.error || t('knowledge.loadError')) +
      '<div class="section-actions"><button type="button" class="button" data-knowledge-retry>' + esc(t('common.retry')) + '</button></div>');
  }
  const files = cached?.files ?? [];
  const truncatedNote = cached?.truncated ? '<p class="hint">' + esc(t('knowledge.truncated')) + '</p>' : '';
  if (!files.length) {
    const resolvedDirs = (Array.isArray(cached?.dirs) && cached.dirs.length
      ? cached.dirs
      : (Array.isArray(project.resolvedDirs?.knowledge) ? project.resolvedDirs.knowledge : []))
      .map(dir => formatDirHint(dir))
      .filter(Boolean);
    const emptyMsg = resolvedDirs.length
      ? t('knowledge.emptyDirs', { dirs: resolvedDirs.join(t('common.listSeparator')) })
      : t('knowledge.emptyAuto');
    return section(ticketBlock + truncatedNote + empty(emptyMsg));
  }

  const chip = (attribute, id, label, count, active) =>
    '<button type="button" class="chip" data-' + attribute + '="' + esc(id) + '" aria-pressed="' + (active === id) + '">' +
    esc(label) + ' <span class="chip-count">' + count + '</span></button>';

  // The source switch: 全部 plus each directory that holds documents, with preset labels first and custom paths preserved.
  const sourceCounts = new Map();
  for (const file of files) {
    const source = String(file.source ?? '').trim();
    if (!source) continue;
    sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);
  }
  const orderedSources = [
    ...KNOWLEDGE_SOURCE_IDS.filter(id => sourceCounts.has(id)),
    ...[...sourceCounts.keys()].filter(id => !KNOWLEDGE_SOURCE_IDS.includes(id)),
  ];
  const activeSource = sourceCounts.get(viewState.knowledgeSource) > 0 ? viewState.knowledgeSource : 'all';
  const sourceChips = '<div class="filter-chips" role="group" aria-label="' + esc(t('knowledge.filterSourceAria')) + '">' +
    chip('knowledge-source', 'all', t('common.all'), files.length, activeSource) +
    orderedSources
      .map(id => chip('knowledge-source', id, knowledgeSourceLabel(id), sourceCounts.get(id), activeSource)).join('') +
    '</div>';

  const scoped = activeSource === 'all' ? files : files.filter(file => file.source === activeSource);

  // Type and lifecycle chips come from the documents in scope; a document
  // without the field groups under the untagged bucket. A facet whose only
  // value is untagged has nothing to narrow and stays hidden.
  const facet = (attribute, stateKey, ariaLabel, bucket) => {
    const values = [...new Set(scoped.map(bucket))];
    if (!values.length || (values.length === 1 && values[0] === KNOWLEDGE_UNTAGGED)) return { chips: '', active: 'all' };
    const counts = new Map(values.map(value => [value, scoped.filter(file => bucket(file) === value).length]));
    const active = counts.get(viewState[stateKey]) > 0 ? viewState[stateKey] : 'all';
    return {
      chips: '<div class="filter-chips" role="group" aria-label="' + esc(ariaLabel) + '">' +
        chip(attribute, 'all', t('common.all'), scoped.length, active) +
        values.map(value => chip(attribute, value, knowledgeFacetLabel(value), counts.get(value), active)).join('') +
        '</div>',
      active,
    };
  };
  const typeOf = file => file.type || KNOWLEDGE_UNTAGGED;
  const lifecycleOf = file => file.lifecycle || KNOWLEDGE_UNTAGGED;
  const typeFacet = facet('knowledge-type', 'knowledgeType', t('knowledge.filterTypeAria'), typeOf);
  const lifecycleFacet = facet('knowledge-lifecycle', 'knowledgeLifecycle', t('knowledge.filterLifecycleAria'), lifecycleOf);

  const query = String(viewState.knowledgeQuery ?? '').trim().toLowerCase();
  const matchesQuery = file => !query ||
    [file.title, ...(file.aliases ?? [])].some(text => String(text ?? '').toLowerCase().includes(query));
  const shown = scoped.filter(file =>
    (typeFacet.active === 'all' || typeOf(file) === typeFacet.active) &&
    (lifecycleFacet.active === 'all' || lifecycleOf(file) === lifecycleFacet.active) &&
    matchesQuery(file));

  return section(
    ticketBlock +
    '<div class="knowledge-toolbar">' +
    '<label class="filter">' + esc(t('knowledge.findDoc')) + '<input id="knowledge-filter" placeholder="' + esc(t('knowledge.searchPlaceholder')) + '" value="' + esc(viewState.knowledgeQuery ?? '') + '"></label>' +
    sourceChips +
    '<div class="filter-bar">' + typeFacet.chips + lifecycleFacet.chips +
    '<small class="filter-count">' + esc(t('knowledge.showing', { shown: shown.length, total: files.length })) + '</small></div>' +
    '</div>' +
    truncatedNote +
    '<h3 class="knowledge-heading">' + esc(t('knowledge.docsHeading')) + '</h3>' +
    (shown.length
      ? '<div class="panel knowledge-docs">' + shown.map(file => knowledgeDocRow(file, project.id)).join('') + '</div>'
      : empty(t('knowledge.empty'))),
  );
}

const projectDocsCacheKey = (projectId, includeText = false) =>
  String(projectId ?? '') + '|' + (includeText ? '1' : '0');

function getDocExpandedSet(projectId, expandedMap = state.docTreeExpanded) {
  if (!projectId || !expandedMap) return null;
  let set = expandedMap.get(projectId);
  if (!set) {
    set = new Set();
    expandedMap.set(projectId, set);
  }
  return set;
}

function expandDocAncestors(expandedMap, projectId, docPath) {
  const clean = normalizeRelPath(docPath);
  if (!projectId || !clean || !clean.includes('/')) return;
  const set = getDocExpandedSet(projectId, expandedMap);
  if (!set) return;
  const parts = clean.split('/').slice(0, -1);
  let acc = '';
  for (const part of parts) {
    acc = acc ? acc + '/' + part : part;
    set.add(acc);
  }
}

function resolveProjectDocView(project, feature, viewState = state, detail = null) {
  const includeText = Boolean(viewState.docTreeIncludeText);
  const cacheKey = projectDocsCacheKey(project.id, includeText);
  const cached = viewState.projectDocsCache?.get?.(cacheKey) ?? viewState.projectDocs ?? null;
  const fallbackFiles = [...new Map(
    [feature?.spec, feature?.map, ...(project.other ?? []), ...(project.adrs ?? []), ...(project.outOfScope ?? [])]
      .filter(Boolean)
      .map(file => [file.path, { ...file, ext: file.ext || '.md' }]),
  ).values()];
  const files = cached?.status === 'ready'
    ? (cached.files ?? [])
    : (cached?.files?.length ? cached.files : fallbackFiles);
  const loading = cached ? cached.status === 'loading' : Boolean(viewState.docTreeLoading ?? (viewState === state));
  const expandedDirs = viewState.docTreeExpanded?.get?.(project.id) ?? viewState.docTreeExpandedDirs ?? null;
  const routeDetail = detail ?? (hasDom ? route()[3] : null);
  const selectedPath = viewState.selectedDocPath ?? (routeDetail?.type === 'doc' ? routeDetail.path : '');
  return {
    files,
    query: viewState.docTreeQuery ?? '',
    expandedDirs,
    projectId: project.id,
    selectedPath,
    includeText,
    truncated: Boolean(cached?.truncated),
    loading,
    error: cached?.status === 'error' ? (cached.error || t('docTree.temporarilyUnavailable')) : '',
  };
}

// Template sections of a spec in display order. The scan record lists only the
// sections it recognised; the others are reported as not written.
const SPEC_SECTIONS = [
  ['stories', 'spec.stories'],
  ['testing', 'spec.testing'],
  ['scope', 'spec.scope'],
];

// Native disclosure elements sharing one group name keep a single section open
// without script. Section HTML comes from the route core, like map sections.
function specSectionChips(spec, projectId) {
  const sections = spec?.sections ?? [];
  if (!sections.length) return '';
  return '<div class="spec-sections"' + (projectId ? ' data-preview-project="' + esc(projectId) + '"' : '') + '>' +
    SPEC_SECTIONS.map(([id, key]) => {
      const label = t(key);
      const section = sections.find(item => item.id === id);
      if (!section) return '<span class="chip spec-section-chip is-missing">' + esc(t('spec.missingSection', { label })) + '</span>';
      return '<details class="spec-section" name="spec-section">' +
        '<summary class="chip spec-section-chip"><span class="spec-section-name">' + esc(label) +
        '</span><span class="chip-count">' + esc(t('spec.sectionCount', { count: Number(section.count) || 0 })) + '</span></summary>' +
        '<div class="spec-section-body markdown">' + (section.html ?? '') + '</div></details>';
    }).join('') +
    '</div>';
}

// One inline document row on the project home preview card: the spec/map badge,
// a click-to-copy relative path, the dock's general document buttons (copy
// relative/absolute path, open original, reveal folder) and a dock open entry —
// so copying a spec or map path never requires opening the document first.
function specDocItemMarkup(project, fileRecord, badgeLabel, openLabel, ctxKind = '') {
  if (!project?.id || !fileRecord?.path) return '';
  const relFile = docTooltip(project.id, fileRecord.path);
  if (!relFile) return '';
  const absFile = project.root ? joinAbsPath(project.root, relFile) : '';
  const copyTip = t('common.copyRelativePathFor', { path: relFile });
  return '<div class="spec-doc-item">' +
    badges(badgeLabel) +
    '<button type="button" class="spec-summary-path spec-doc-copy" data-copy="' + esc(relFile) + '" title="' + esc(copyTip) + '" aria-label="' + esc(copyTip) + '">' +
    uiIcon('path-relative') + '<span>' + esc(relFile) + '</span></button>' +
    '<span class="spec-doc-actions">' + docQuickActionsMarkup({ file: absFile, relFile }) +
    doc(openLabel, project.id, relFile, 'button spec-doc-open', ctxKind) +
    '</span></div>';
}

function mapSummaryText(feature) {
  const goal = (feature?.mapSections ?? []).find(section => /^(目标|目的地|destination|goal)$/i.test(section.title));
  return strip(goal?.body);
}

function specSummaryMarkup(feature, projectId = '', { overlayPrefs = {}, overlayLayers = [], project = null } = {}) {
  if (!feature) return '';
  const issues = feature.issues ?? [];
  const scopedProject = project ? { id: project.id || projectId, root: project.root || '' } : (projectId ? { id: projectId, root: '' } : null);
  const docRows = scopedProject
    ? specDocItemMarkup(scopedProject, feature.spec, t('spec.docBadge'), t('common.viewSpec'), 'spec') +
      specDocItemMarkup(scopedProject, feature.map, t('spec.mapDocBadge'), t('project.viewMapOriginal'), 'map')
    : '';
  const updated = Number.isFinite(feature.mtime) && feature.mtime > 0
    ? formatDate(feature.mtime)
    : '';
  if (feature.spec) {
    const created = feature.spec.created;
    const specSections = specSectionChips(feature.spec, projectId);
    return '<section class="spec-summary panel" aria-label="' + esc(t('spec.aria')) + '">' +
      (docRows ? '<div class="spec-doc-list">' + docRows + '</div>' : '') +
      '<p class="spec-summary-desc">' + esc(feature.spec.summary || t('spec.noSummary')) + '</p>' +
      '<div class="spec-summary-dates"><span>' + esc(created ? t('spec.created', { date: created }) : t('spec.createdUnknown')) + '</span>' +
      (updated ? '<span>' + esc(t('spec.updated', { date: updated })) + '</span>' : '') + '</div>' +
      (issues.length ? '<div class="spec-summary-progress">' + progressMarkup(issues) + '</div>' : '') +
      overlayDiagnosticsMarkup(feature, { prefs: overlayPrefs, layers: overlayLayers, project }) +
      specSections +
      '</section>';
  }
  // Map-only (or pure exploration map) feature: still render the card so the map's
  // path and general document buttons are one click away on the project home.
  const goalSummary = mapSummaryText(feature);
  return '<section class="spec-summary map-summary panel" aria-label="' + esc(t('project.tabMap')) + '">' +
    (docRows ? '<div class="spec-doc-list">' + docRows + '</div>' : '') +
    (goalSummary || feature.map
      ? '<p class="spec-summary-desc">' + esc(goalSummary || t('spec.noSummary')) + '</p>' +
        (updated ? '<div class="spec-summary-dates"><span>' + esc(t('spec.updated', { date: updated })) + '</span></div>' : '')
      : '<p class="spec-summary-desc">' + esc(t('spec.noSummary')) + '</p><div class="spec-summary-dates"><span>' + esc(t('spec.createdUnknown')) + '</span></div>') +
    (issues.length ? '<div class="spec-summary-progress">' + progressMarkup(issues) + '</div>' : '') +
    overlayDiagnosticsMarkup(feature, { prefs: overlayPrefs, layers: overlayLayers, project }) +
    '</section>';
}

function resolveProjectOverlayContext(project, viewState = state) {
  const { enabledMap, order } = effectiveOverlayPrefs(project?.id, {
    overlayPrefs: viewState.overlayPrefs ?? {},
    projectOverlayPrefs: viewState.projectOverlayPrefs ?? {},
  });
  const layers = projectOverlayLayers(project, enabledMap, { order });
  return { enabledMap, order, layers };
}

function projectPage(project, featureId, viewState = state) {
  if (!project) return empty(t('project.notFound'));
  const features = project.features ?? [];
  const inbox = project.inbox ?? [];
  const bugs = project.bugs ?? [];
  const hasTriage = inbox.length > 0 || bugs.length > 0;
  const feature = features.find(item => item.id === featureId)
    ?? (featureId ? features.find(item => item.id.endsWith('/' + featureId)) : null)
    ?? current(project);
  const defaultMode = feature ? (feature.map ? 'map' : 'tickets') : (hasTriage ? 'triage' : 'docs');
  const key = project.id + '/' + (feature?.id ?? '');
  if (viewState === state && state.feature !== key) {
    const prevProjectId = String(state.feature ?? '').split('/')[0];
    state.feature = key;
    state.mode = defaultMode;
    state.issueFilter = 'all';
    state.issueQuery = '';
    if (prevProjectId !== project.id) {
      state.docTreeQuery = '';
      // The glossary belongs to the project as well: query, category and file start over.
      state.glossaryQuery = '';
      state.glossaryCategory = 'all';
      state.glossaryFile = 'all';
      // The knowledge list belongs to the project as well: filters and query start over.
      state.knowledgeSource = 'all';
      state.knowledgeType = 'all';
      state.knowledgeLifecycle = 'all';
      state.knowledgeQuery = '';
    }
  }
  const tabs = [
    ...(feature ? [
      ...(feature.map ? [['map', t('project.tabMap')]] : []),
      ['tickets', t('project.tabTickets')],
      ['graph', t('project.tabGraph')],
    ] : []),
    ...(hasTriage ? [['triage', t('project.tabTriage')]] : []),
    ...(project.glossaryFiles?.length ? [['glossary', t('project.tabGlossary')]] : []),
    ...(project.knowledge ? [['knowledge', t('project.tabKnowledge')]] : []),
    ...(!project.error ? [['docs', t('project.tabDocs')]] : []),
  ];
  const validModes = new Set(tabs.map(([id]) => id));
  const requestedMode = viewState.mode ?? defaultMode;
  const mode = validModes.has(requestedMode) ? requestedMode : defaultMode;
  const activeFilter = ISSUE_FILTERS.some(([id]) => id === viewState.issueFilter) ? viewState.issueFilter : 'all';
  const queryValue = viewState.issueQuery || '';
  const { enabledMap: overlayPrefs, layers: overlayLayers } = resolveProjectOverlayContext(project, viewState);
  const overlayMenu = overlayMenuMarkup(overlayLayers, overlayPrefs, Boolean(viewState.overlayMenuOpen));
  const featurePath = docTooltip(project.id, feature?.spec?.path || feature?.map?.path || '');
  const selector = !feature ? '' : '<label><span>' + esc(t('project.selectFeature')) + unreadDot(projectUnread(project)) + '</span><select id="feature" data-project="' + esc(project.id) + '"' +
    (featurePath ? ' title="' + esc(featurePath) + '"' : '') + '>' +
    renderFeatureOptions(features, feature.id, project.id) + '</select></label>';
  const controls = (selector || tabs.length)
    ? '<div class="controls">' + selector + (tabs.length ? '<div class="tabs">' + tabs.map(([id,label]) =>
      '<button data-mode="' + id + '" aria-pressed="' + (mode === id) + '">' + esc(label) + '</button>').join('') + '</div>' : '') + '</div>'
    : '';
  let contents;
  if (project.error) contents = empty(project.error);
  else if (mode === 'map' && feature?.map) contents = mapView(project,feature);
  else if (mode === 'tickets' && feature) {
    const counts = Object.fromEntries(ISSUE_FILTERS.map(([id, , match]) => [id, feature.issues.filter(match).length]));
    const chips = ISSUE_FILTERS.map(([id, label]) =>
      '<button type="button" class="chip" data-issue-filter="' + id + '" aria-pressed="' + (activeFilter === id) + '">' +
      esc(label) + ' <span class="chip-count">' + counts[id] + '</span></button>'
    ).join('');
    contents = '<div class="ticket-toolbar"><label class="filter">' + esc(t('project.findTickets')) + '<input id="issue-filter" placeholder="' + esc(t('project.searchTicketsPlaceholder')) + '" value="' +
      esc(queryValue) + '"></label><div class="filter-bar"><div class="filter-chips" role="group" aria-label="' + esc(t('project.filterTicketsAria')) + '">' +
      chips + '</div><small id="filter-count" class="filter-count" aria-live="polite"></small></div></div><div class="issue-grid">' +
      (feature.issues.map(issue => issueCard(project, feature, issue, { overlayPrefs, overlayLayers })).join('') || empty(t('project.emptyTickets'))) +
      '</div><p id="filter-empty" class="empty" hidden>' + esc(t('project.emptyFilterResult')) + '</p>';
  } else if (mode === 'graph' && feature) {
    const groups = Map.groupBy(feature.issues,issue => issue.kind);
    contents = '<p class="hint">' + esc(t('project.graphHint')) + '</p>' +
      crossDependenciesPanel(project, feature) +
      ([['implementation', t('project.implGraphTitle')], ['exploration', t('project.explorationGraphTitle')]].map(([kind,title]) => groups.has(kind) ?
        '<h2 class="graph-title">' + esc(title) + '</h2>' + graphView(project, feature, groups.get(kind), kind, { overlayPrefs, overlayLayers }) : '').join('') || empty(t('project.emptyGraph')));
  } else if (mode === 'triage' && hasTriage) {
    contents = triageView(project);
  } else if (mode === 'glossary' && project.glossaryFiles?.length) {
    contents = glossaryView(project, viewState);
  } else if (mode === 'knowledge' && project.knowledge) {
    contents = knowledgeView(project, viewState);
  } else {
    contents = docTreeMarkup(resolveProjectDocView(project, feature, viewState));
  }
  const openFeatureButton = feature?.spec
    ? doc(t('common.viewSpec'), project.id, feature.spec.path, 'button', 'spec')
    : (feature?.map ? doc(t('project.viewMapOriginal'), project.id, feature.map.path, 'button', 'map') : '');
  return intro(project.name, project.root, openFeatureButton +
    overlayMenu +
    configCheckEntry(project) +
    '<button type="button" class="button" data-project-settings="' + esc(project.id) + '">' + esc(t('form.projectSettingsTitle')) + '</button>' +
    '<button class="button" data-manage="' + esc(project.id) + '">' + esc(t('common.manageRegistration')) + '</button>') + controls + specSummaryMarkup(feature, project.id, { overlayPrefs, overlayLayers, project }) + contents;
}

/**
 * Header entry of the config check report. The entry is always offered when the
 * scan record carries a report: it counts errors and hints, or reads as
 * healthy. An unreachable project directory or a record without a report has none.
 */
function configCheckEntry(project) {
  if (!project.configCheck || project.error) return '';
  const { error = 0, info = 0 } = project.configCheck.summary ?? {};
  const tone = error ? ' has-error' : info ? ' has-info' : '';
  // `aria-pressed` starts released; the selection pass in `syncListSelection` mirrors the open report.
  return '<button type="button" class="button config-check' + tone + '" data-config-check="' + esc(project.id) + '" aria-pressed="false">' +
    (error || info
      ? esc(t('dock.configEntryLabel')) + ' · <span class="config-check-count">' + esc(configCheckSummary(project.configCheck)) + '</span>'
      : esc(t('dock.configEntryHealthy'))) +
    '</button>';
}

function formatHandoffTime(ms) {
  const stamp = Number(ms ?? 0);
  return stamp ? formatDateTime(stamp) : '';
}

// Tone is derived from the elapsed time itself, never by matching translated labels.
function handoffAge(ms, now = Date.now()) {
  const stamp = Number(ms ?? 0);
  if (!stamp) return { label: '', tone: '' };
  const diff = Math.max(0, now - stamp);
  const minute = 60000;
  const hour = 3600000;
  if (diff < minute) return { label: t('handoff.justNow'), tone: 'green' };
  if (diff < hour) return { label: t('handoff.minutesAgo', { count: Math.floor(diff / minute) }), tone: 'green' };
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (stamp >= today.getTime()) return { label: t('handoff.hoursAgo', { count: Math.floor(diff / hour) }), tone: 'blue' };
  const dayMs = 86400000;
  const daysAgo = Math.floor((today.getTime() - stamp) / dayMs) + 1;
  if (daysAgo === 1) return { label: t('handoff.yesterday'), tone: '' };
  if (daysAgo < 7) return { label: t('handoff.daysAgo', { count: daysAgo }), tone: '' };
  return { label: t('handoff.earlier'), tone: '' };
}

function handoffAgeLabel(ms, now = Date.now()) {
  return handoffAge(ms, now).label;
}

function handoffRow(item, isUnread = handoffUnread.has(item.id)) {
  const fileName = String(item.file ?? '').split(/[/\\]/).pop();
  const time = formatHandoffTime(item.mtimeMs) || item.date || '';
  const meta = item.source === 'auto'
    ? [time, fileName].filter(Boolean).join(' · ')
    : (item.exists ? [time, item.file].filter(Boolean).join(' · ') : t('handoff.missingFile'));
  const age = handoffAge(item.mtimeMs);
  const ageBadge = age.label ? badges(age.label, age.tone) + ' ' : '';
  const actions = '<button class="link" data-copy="' + esc(item.file) + '">' + esc(t('common.copyPath')) + '</button>' +
    (item.source === 'auto' ? '<button class="link" data-delete-handoff="' + esc(item.id) + '">' + esc(t('handoff.deleteFile')) + '</button>' : '') +
    (item.source === 'manual' || item.registeredId
      ? '<button class="link" data-remove="handoff" data-id="' + esc(item.registeredId || item.id) + '">' + esc(t('common.removeRegistration')) + '</button>'
      : '');
  return '<div class="row"><span class="row-icon">⇄</span><div>' +
    '<span class="handoff-head">' + ageBadge +
    (item.exists ? doc(item.title,'handoff',item.id,'link','','',item.file) : esc(item.title)) +
    (item.exists ? unreadDot(Boolean(isUnread), t('handoff.unread')) : '') + '</span>' +
    '<small>' + esc(meta) + '</small></div><div class="actions">' + actions + '</div></div>';
}

function navMarkup(currentView, items = NAV_ITEMS, handoffAny = handoffUnread.hasAny()) {
  return items.map(([page, icon, key]) => '<a href="#' + page + '"' + (currentView === page ? ' aria-current="page"' : '') +
    '><span>' + icon + '</span>' + esc(t(key)) + (page === 'handoffs' ? unreadDot(handoffAny, t('handoff.unread')) : '') + '</a>').join('');
}

function moveProjectIds(ids, targetId, action) {
  const list = Array.isArray(ids) ? [...ids] : [];
  const from = list.indexOf(targetId);
  if (from < 0) return list;
  if (action === 'top') {
    if (from === 0) return list;
    list.splice(from, 1);
    list.unshift(targetId);
    return list;
  }
  const delta = action === 'up' ? -1 : action === 'down' ? 1 : 0;
  const to = from + delta;
  if (!delta || to < 0 || to >= list.length) return list;
  list.splice(from, 1);
  list.splice(to, 0, targetId);
  return list;
}

function orderProjectIds(projects, action, targetId = '') {
  const list = Array.isArray(projects) ? projects : [];
  if (action === 'sort-name') {
    return [...list].sort((a, b) =>
      String(a?.name ?? '').localeCompare(String(b?.name ?? ''), 'zh-Hans-CN', { numeric: true })
      || String(a?.id ?? '').localeCompare(String(b?.id ?? '')),
    ).map(item => item.id);
  }
  return moveProjectIds(list.map(item => item.id), targetId, action);
}

function computeTreeDropIndex(midpoints, clientY) {
  const list = Array.isArray(midpoints) ? midpoints : [];
  for (let index = 0; index < list.length; index++) {
    if (clientY < list[index]) return index;
  }
  return list.length;
}

function projectTreeMarkup(projects, currentProjectId = '') {
  const list = Array.isArray(projects) ? projects : [];
  return list.map(item => {
    const tip = item.error ? t('project.projectTipWithError', { root: item.root, error: item.error }) : item.root;
    const isCurrent = Boolean(currentProjectId) && item.id === currentProjectId;
    const handleLabel = t('contextMenu.dragProjectHandle');
    return '<div class="tree-item" data-tree-item="' + esc(item.id) + '">' +
      '<a href="' + href(item.id) + '" data-ctx-project-item="' + esc(item.id) + '" title="' + esc(tip) + '"' + (isCurrent ? ' aria-current="page"' : '') + '>' +
      icon(item.id, 'tiny') + '<span class="tree-name">' + esc(item.name) + '</span>' + unreadDot(projectUnread(item)) + '</a>' +
      '<button type="button" class="tree-drag-handle" data-tree-drag-handle="' + esc(item.id) + '" aria-label="' + esc(handleLabel) + '" title="' + esc(handleLabel) + '">' + uiIcon('grip') + '</button>' +
      '</div>';
  }).join('');
}

function handoffPage() {
  const groups = [];
  for (const item of state.handoffs ?? []) {
    const key = item.project || '';
    const last = groups.at(-1);
    if (!last || last.key !== key) groups.push({ key, items: [item] });
    else last.items.push(item);
  }
  const board = groups.length
    ? groups.map(group => '<div class="section"><div class="section-title"><h2>' + esc(group.key || t('handoff.unassigned')) +
      '</h2><small>' + esc(t('handoff.docCount', { count: group.items.length })) + '</small></div><div class="panel">' +
      group.items.map(item => handoffRow(item)).join('') + '</div></div>').join('')
    : empty(t('handoff.empty'));
  return intro(t('handoff.title'), t('handoff.subtitle'), '<button class="button" data-handoff-refresh>' + esc(t('handoff.refreshAction')) + '</button><button class="button primary" data-add="handoff">' + esc(t('handoff.addAction')) + '</button>') + board;
}

const SKILL_STATE_BADGES = {
  current: ['skills.stateCurrent', 'green'],
  'update-available': ['skills.stateUpdate', 'orange'],
  'local-modified': ['skills.stateModified', 'red'],
  'unknown-baseline': ['skills.stateUnknown', ''],
};

function skillInstallCommand(id) {
  return 'npx skills@latest add mattpocock/skills -s ' + id + ' -g -y';
}

function skillUpdateCommand(skill) {
  if (skill?.managedBy === 'skills-cli') {
    return 'npx skills@latest update ' + skill.id + ' -g -y --source mattpocock/skills';
  }
  return skillInstallCommand(skill.id);
}

function isSkillsCliReady(viewState = state) {
  return Boolean(
    desktop?.runSkillsCli &&
    viewState.skillsIsStandardRoot &&
    viewState.skillsCliStatus?.available,
  );
}

function updatableManagedSkills(skills) {
  if (!Array.isArray(skills)) return [];
  return skills.filter(skill =>
    skill.presence === 'installed' &&
    skill.state === 'update-available' &&
    skill.managedBy === 'skills-cli',
  );
}

function skillJobPanel(job) {
  if (!job) return '';
  const statusBadge = job.running
    ? badges(t('skills.jobRunning'), 'blue')
    : job.cancelled
      ? badges(t('skills.jobCancelled'), 'orange')
      : job.ok
        ? badges(t('skills.jobDone'), 'green')
        : badges(t('skills.jobFailed'), 'red');
  const labelKey = job.action === 'install'
    ? 'skills.jobInstallLabel'
    : job.adopt
      ? 'skills.jobAdoptLabel'
      : 'skills.jobUpdateLabel';
  const count = Array.isArray(job.skillIds) ? job.skillIds.length : 0;
  const logLines = Array.isArray(job.logs) && job.logs.length
    ? job.logs.map(entry => entry.line).join('\n')
    : t('skills.jobNoLogs');
  const actions = '<div class="actions">' +
    (job.running
      ? '<button class="link" type="button" data-skill-cli-cancel="1"' + (job.stopping ? ' disabled' : '') + '>' + esc(job.stopping ? t('skills.jobStopping') : t('skills.jobStop')) + '</button>'
      : '') +
    '<button class="link" type="button" data-skill-job-toggle="1">' + esc(job.expanded ? t('skills.jobHideLog') : t('skills.jobShowLog')) + '</button>' +
    (!job.running && job.command ? '<button class="link" type="button" data-copy="' + esc(job.command) + '">' + esc(t('skills.jobCopyCommand')) + '</button>' : '') +
    (!job.running && !job.ok && desktop?.openTerminal && state.skillRoot
      ? '<button class="link" type="button" data-skill-open-terminal="1">' + esc(t('skills.jobOpenTerminal')) + '</button>'
      : '') +
    (!job.running ? '<button class="link" type="button" data-skill-job-dismiss="1">' + esc(t('skills.jobDismiss')) + '</button>' : '') +
    '</div>';
  return '<section class="panel skill-job' + (job.running ? ' is-running' : job.ok ? ' is-ok' : job.cancelled ? ' is-cancelled' : ' is-failed') + '" aria-label="' + esc(t('skills.jobAria')) + '">' +
    '<div class="skill-job-head"><div class="skill-job-title">' + statusBadge +
    '<strong>' + esc(t(labelKey, { count })) + '</strong>' +
    (job.command ? '<code class="skill-path">' + esc(job.command) + '</code>' : '') +
    '</div>' + actions + '</div>' +
    (job.error && !job.running ? '<small class="skill-job-error">' + esc(job.error) + '</small>' : '') +
    (job.expanded ? '<pre class="skill-job-log" data-skill-job-log="1">' + esc(logLines) + '</pre>' : '') +
    '</section>';
}

function skillCard(skill, selectedId = '', viewState = state) {
  const selectable = Boolean(skill.file);
  const selected = selectable && skill.file === selectedId;
  const cliReady = isSkillsCliReady(viewState);
  const jobRunning = Boolean(viewState.skillsJob?.running);
  const nameHtml = selectable
    ? '<button type="button" class="link" data-skill-select="' + esc(skill.file) + '">' + esc(skill.name) + '</button>'
    : esc(skill.name);
  const presence = skill.presence === 'missing'
    ? badges(t('skills.missing'), '')
    : skill.presence === 'extra'
      ? badges(t('skills.extra'), 'orange')
      : badges(t('skills.installed'), 'green');
  const stateBadge = skill.state && SKILL_STATE_BADGES[skill.state]
    ? badges(t(SKILL_STATE_BADGES[skill.state][0]), SKILL_STATE_BADGES[skill.state][1])
    : '';
  const managedBadge = skill.presence === 'installed' && skill.managedBy === 'untracked'
    ? badges(t('skills.managedUntracked'), 'orange')
    : skill.presence === 'installed' && skill.managedBy === 'other-source'
      ? '<span class="badge" title="' + esc(t('skills.managedOtherTitle', { source: skill.lockSource || '' })) + '">' + esc(t('skills.managedOtherSource')) + '</span>'
      : '';
  const upstreamMeta = skill.upstreamPath
    ? '<small class="skill-path">' + esc(t('skills.upstreamPath', { path: skill.upstreamPath })) + '</small>'
    : '';
  // Missing cards carry no local frontmatter; the trigger contract becomes
  // known once the upstream info fetch lands.
  const upstreamInfo = skillUpstreamInfoCache.get(skill.id) ?? null;
  const infoLoading = skillInfoLoading.has(skill.id);
  const description = skill.description || upstreamInfo?.description || '';
  const knownInvoked = skill.presence === 'missing'
    ? (upstreamInfo ? upstreamInfo.userInvoked === true : null)
    : skill.userInvoked === true;
  const triggerBadge = knownInvoked === null
    ? ''
    : badges(knownInvoked ? t('skills.userInvoked') : t('skills.modelInvoked'), knownInvoked ? 'purple' : 'blue');
  const argumentHint = skill.argumentHint || upstreamInfo?.argumentHint || '';
  const runHint = 'title="' + esc(t('skills.copyRunHint')) + '"';
  const busyAttr = jobRunning ? ' disabled' : '';
  let actions = '';
  if (skill.presence === 'missing') {
    actions = (cliReady
      ? '<button class="link primary-link" type="button" data-skill-cli-run="install" data-skill-id="' + esc(skill.id) + '"' + busyAttr + '>' + esc(t('skills.installAction')) + '</button>'
      : '') +
      '<button class="link" data-copy="' + esc(skillInstallCommand(skill.id)) + '" ' + runHint + '>' + esc(t('skills.copyInstall')) + '</button>' +
      (!description
        ? '<button class="link" type="button" data-skill-upstream-info="' + esc(skill.id) + '"' + (infoLoading ? ' disabled' : '') + '>' + esc(infoLoading ? t('skills.fetchingUpstream') : t('skills.fetchUpstream')) + '</button>'
        : '');
  } else {
    const canCliUpdate = cliReady && skill.managedBy === 'skills-cli' && skill.state === 'update-available';
    const canCliOverwrite = cliReady && skill.managedBy === 'skills-cli' && skill.state === 'local-modified';
    const canCliAdopt = cliReady && skill.managedBy === 'untracked' &&
      (skill.state === 'update-available' || skill.state === 'local-modified' || skill.state === 'unknown-baseline');
    const showCopyUpdate = skill.managedBy !== 'other-source' &&
      (skill.state === 'update-available' || (skill.managedBy === 'untracked' && skill.state === 'unknown-baseline'));
    actions = (canCliUpdate
      ? '<button class="link primary-link" type="button" data-skill-cli-run="update" data-skill-id="' + esc(skill.id) + '"' + busyAttr + '>' + esc(t('skills.updateAction')) + '</button>'
      : canCliOverwrite
        ? '<button class="link" type="button" data-skill-cli-run="overwrite" data-skill-id="' + esc(skill.id) + '"' + busyAttr + '>' + esc(t('skills.overwriteAction')) + '</button>'
        : canCliAdopt
          ? '<button class="link" type="button" data-skill-cli-run="adopt" data-skill-id="' + esc(skill.id) + '"' + busyAttr + '>' + esc(t('skills.adoptAction')) + '</button>'
          : '') +
      (showCopyUpdate ? '<button class="link" data-copy="' + esc(skillUpdateCommand(skill)) + '" ' + runHint + '>' + esc(t('skills.copyUpdate')) + '</button>' : '') +
      (selectable ? '<button class="link" data-copy="' + esc(skill.file) + '">' + esc(t('skills.copySkillPath')) + '</button>' : '');
  }
  return '<article class="panel issue skill skill-presence-' + esc(skill.presence) +
    (skill.state ? ' skill-state-' + esc(skill.state) : '') +
    (selected ? ' is-selected' : '') + '"' +
    (selectable ? ' data-skill-select="' + esc(skill.file) + '"' : '') + '><div class="card-top"><span class="row-icon purple">✦</span><div class="skill-badges">' +
    presence + stateBadge + managedBadge + triggerBadge +
    (skill.installed && skill.version ? badges(t('skills.version', { version: skill.version }), '') : '') +
    '</div></div><h3>' + nameHtml + '</h3><small>' + esc(skill.id) + '</small><p>' +
    (description ? esc(description) : esc(t('skills.noDescription'))) + '</p>' +
    (skill.installed ? upstreamMeta + '<small class="skill-path">' + esc(t('skills.localPath', { path: skill.file })) + '</small>' : upstreamMeta) +
    (argumentHint ? '<small class="skill-path">' + esc(t('skills.argsHint', { hint: argumentHint })) + '</small>' : '') +
    '<div class="skill-actions">' + actions + '</div></article>';
}

const CAPABILITY_FILTER_IDS = ['all', 'visualized', 'partial', 'planned', 'session-only'];

function renderCapabilityMap({
  projects = [],
  skills = [],
  handoffs = [],
  filter = 'all',
  selectedId = '',
  locale = getLocale(),
} = {}) {
  const coverage = computeCapabilityCoverage({ projects, skills, handoffs, locale });
  const supportStatuses = getSupportStatuses(locale);
  const activeFilter = CAPABILITY_FILTER_IDS.includes(filter) ? filter : 'all';
  const filterCounts = {
    all: coverage.summary.totalNodes,
    visualized: coverage.summary.visualizedCount,
    partial: coverage.summary.partialCount,
    planned: coverage.summary.plannedCount,
    'session-only': coverage.summary.sessionOnlyCount,
  };
  const visibleNodes = activeFilter === 'all'
    ? coverage.nodes
    : coverage.nodes.filter(node => node.supportStatus === activeFilter);

  const metrics = [
    ['✦', t('skills.metricTotal', undefined, locale), coverage.summary.totalNodes, 'blue'],
    ['◈', t('skills.metricSupported', undefined, locale), coverage.summary.supportedCount, 'green'],
    ['▣', t('skills.metricInstalled', undefined, locale), coverage.summary.installedCount, 'purple'],
    ['⌖', t('skills.metricLit', undefined, locale), coverage.summary.litNodeCount, 'amber'],
  ];

  const filterChips = CAPABILITY_FILTER_IDS.map(id => {
    const label = id === 'all' ? t('common.all', undefined, locale) : supportStatuses[id].filterLabel;
    return '<button type="button" class="chip" data-capability-filter="' + esc(id) + '" aria-pressed="' + String(activeFilter === id) + '">' +
      esc(label) + ' <span class="chip-count">' + (filterCounts[id] ?? 0) + '</span></button>';
  }).join('');

  const lanesHtml = coverage.lanes.map(lane => {
    const laneNodes = lane.nodes.filter(node => activeFilter === 'all' || node.supportStatus === activeFilter);
    if (!laneNodes.length) return '';
    const cards = laneNodes.map(node => {
      const selected = node.id === selectedId;
      const installBadge = node.installed
        ? badges(node.installedGlobal ? t('skills.installedGlobal', undefined, locale) : t('skills.installedProject', undefined, locale), 'blue')
        : badges(t('skills.notDetected', undefined, locale));
      const lightBadge = node.supportStatus === 'planned'
        ? badges(t('skills.plannedScan', undefined, locale), 'purple')
        : node.supportStatus === 'session-only'
          ? badges(t('skills.sessionOnly', undefined, locale))
          : node.id === 'handoff'
            ? badges(node.litHandoffCount ? t('skills.handoffsRegistered', { count: node.litHandoffCount }, locale) : t('skills.noHandoffs', undefined, locale), node.isLit ? 'green' : '')
            : badges(t('skills.litProjects', { count: node.litCount }, locale), node.isLit ? 'green' : '');
      return '<button type="button" class="panel cap-node' + (selected ? ' is-selected' : '') + (node.isLit ? ' is-lit' : '') +
        '" data-capability-node="' + esc(node.id) + '" aria-pressed="' + String(Boolean(selected)) + '">' +
        '<div class="cap-node-top"><span class="cap-order">' + String(node.stepOrder).padStart(2, '0') + '</span>' +
        badges(node.statusMeta.label, node.statusMeta.tone) + '</div>' +
        '<strong>' + esc(node.title) + '</strong>' +
        '<code class="cap-cmd">' + esc(node.command) + '</code>' +
        '<div class="cap-node-foot">' + installBadge + lightBadge + '</div>' +
        '</button>';
    }).join('');
    return '<section class="cap-lane" aria-label="' + esc(lane.title) + '">' +
      '<div class="cap-lane-head"><h2>' + esc(lane.title) + '</h2><small>' + esc(lane.subtitle) + '</small></div>' +
      '<div class="cap-lane-nodes">' + cards + '</div></section>';
  }).join('') || empty(t('skills.emptyNodes', undefined, locale));

  const roadmapHtml = '<section class="section cap-roadmap" aria-label="' + esc(t('skills.roadmapTitle', undefined, locale)) + '">' +
    '<div class="section-title"><h2>' + esc(t('skills.roadmapTitle', undefined, locale)) + '</h2><small>' + esc(t('skills.roadmapCaption', undefined, locale)) + '</small></div>' +
    '<div class="cap-stage-grid">' + getProductRoadmap(locale).map(stage =>
      '<article class="panel cap-stage"><div class="cap-stage-head"><div><small>' + esc(stage.phase) + '</small><h3>' + esc(stage.title) + '</h3></div>' +
      badges(stage.statusLabel, stage.tone) + '</div><ul class="cap-stage-list">' +
      stage.items.map(item =>
        '<li class="' + (item.done ? 'is-done' : '') + '"><span class="cap-stage-mark" aria-hidden="true">' + (item.done ? '✓' : '◌') + '</span>' +
        '<div><strong>' + esc(item.title) + '</strong><p>' + esc(item.description) + '</p></div></li>',
      ).join('') + '</ul></article>',
    ).join('') + '</div></section>';

  return '<div class="metrics cap-metrics">' + metrics.map(([symbol, label, value, tone]) =>
    '<div class="panel metric"><span class="row-icon ' + tone + '">' + symbol + '</span><div><small>' + esc(label) + '</small><strong>' + value + '</strong></div></div>',
  ).join('') + '</div>' +
    '<div class="cap-filter-bar"><div class="filter-chips" role="group" aria-label="' + esc(t('skills.filterAria', undefined, locale)) + '">' +
    filterChips + '</div><small class="filter-count">' + esc(t('skills.showingNodes', { shown: visibleNodes.length, total: coverage.summary.totalNodes }, locale)) + '</small></div>' +
    '<div class="cap-layout"><div class="cap-lanes">' + lanesHtml + '</div></div>' +
    roadmapHtml;
}

const SKILL_PAGE_SIZE = 12;

// Each skills section pages independently; the current page lives in
// viewState so tab switches keep it, and clamps when the list shrinks.
function pagedSkillSection(viewState, sectionId, items) {
  const pages = Math.max(1, Math.ceil(items.length / SKILL_PAGE_SIZE));
  const wanted = Number(viewState?.skillPages?.[sectionId]) || 1;
  const current = Math.min(Math.max(1, wanted), pages);
  const slice = items.slice((current - 1) * SKILL_PAGE_SIZE, current * SKILL_PAGE_SIZE);
  const pager = pages > 1
    ? '<div class="skill-pager">' +
      '<button class="link" type="button" data-skill-page="' + sectionId + ':' + Math.max(1, current - 1) + '"' + (current <= 1 ? ' disabled' : '') + '>' + esc(t('skills.previousPage')) + '</button>' +
      '<small>' + esc(t('skills.pageInfo', { current, pages, total: items.length })) + '</small>' +
      '<button class="link" type="button" data-skill-page="' + sectionId + ':' + Math.min(pages, current + 1) + '"' + (current >= pages ? ' disabled' : '') + '>' + esc(t('skills.nextPage')) + '</button></div>'
    : '';
  return { slice, pager };
}

const SKILL_ROOT_SOURCE_META = {
  env: ['skills.rootSourceEnv', 'orange'],
  configured: ['skills.rootSourceConfigured', 'blue'],
  auto: ['skills.rootSourceAuto', 'green'],
  default: ['skills.rootSourceDefault', ''],
};

function skillRootBar(viewState = {}) {
  const root = String(viewState.skillRoot ?? '').trim();
  if (!root) return '';
  const source = Object.prototype.hasOwnProperty.call(SKILL_ROOT_SOURCE_META, viewState.skillRootSource)
    ? viewState.skillRootSource
    : 'default';
  const [sourceKey, tone] = SKILL_ROOT_SOURCE_META[source];
  const sourceLabel = t(sourceKey);
  const envManaged = source === 'env';
  const actions = '<div class="actions">' +
    '<button class="link" type="button" data-skill-root-switch="1"' +
      (envManaged ? ' disabled title="' + esc(t('skills.rootEnvDisabledTitle')) + '"' : '') + '>' + esc(t('skills.switchFolder')) + '</button>' +
    (source === 'configured'
      ? '<button class="link" type="button" data-skill-root-reset="1"' + (envManaged ? ' disabled' : '') + '>' + esc(t('skills.resetFolder')) + '</button>'
      : '') +
    '</div>';
  return '<section class="panel skill-root" aria-label="' + esc(t('skills.rootBarAria')) + '">' +
    '<div class="skill-root-info"><small>' + esc(t('skills.rootBarLabel')) + '</small>' +
    '<code class="skill-root-path" title="' + esc(root) + '">' + esc(root) + '</code>' +
    badges(t('skills.rootSourceBadge', { source: sourceLabel }), tone) +
    (envManaged ? '<small class="skill-root-note">' + esc(t('skills.rootEnvNotice')) + '</small>' : '') +
    '</div>' + actions + '</section>';
}

function skillPage(viewState = state) {
  const command = t('skills.maintenancePrompt');
  const activeTab = viewState.skillsTab === 'installed' ? 'installed' : 'map';
  const rootBar = skillRootBar(viewState);
  const header = intro(
    t('skills.introTitle'),
    t('skills.introSubtitle'),
    '<button class="button primary" data-copy="' + esc(command) + '" title="' + esc(t('skills.copyRunHint')) + '">' + esc(t('skills.copyMaintenance')) + '</button>',
  );
  const tabBar = '<div class="controls"><div class="tabs" role="tablist" aria-label="' + esc(t('skills.tablistAria')) + '">' +
    '<button type="button" role="tab" data-skills-tab="map" aria-selected="' + String(activeTab === 'map') + '" aria-pressed="' + String(activeTab === 'map') + '">' + esc(t('skills.tabMap')) + '</button>' +
    '<button type="button" role="tab" data-skills-tab="installed" aria-selected="' + String(activeTab === 'installed') + '" aria-pressed="' + String(activeTab === 'installed') + '">' + esc(t('skills.tabInstalled')) + '</button>' +
    '</div></div>';
  const upstream = viewState.skillsUpstream;
  const isDesktopCli = Boolean(desktop?.runSkillsCli);
  const cliReady = isSkillsCliReady(viewState);
  const updatable = updatableManagedSkills(viewState.skills);
  const notices = [];
  if (isDesktopCli && viewState.skillRoot && viewState.skillsIsStandardRoot === false) {
    const canSwitchBack = viewState.skillRootSource !== 'env';
    notices.push('<section class="panel skill-notice"><small>' + esc(t('skills.nonStandardNotice', { root: viewState.skillsStandardRoot || '~/.agents/skills' })) + '</small>' +
      (canSwitchBack ? '<button class="link" type="button" data-skill-root-standard="1">' + esc(t('skills.switchToStandard')) + '</button>' : '') +
      '</section>');
  } else if (isDesktopCli && viewState.skillsCliStatus && !viewState.skillsCliStatus.available) {
    notices.push('<section class="panel skill-notice"><small>' + esc(t('skills.npxMissingNotice')) + '</small></section>');
  } else if (isDesktopCli && viewState.skillsLockInfo && !viewState.skillsLockInfo.hasSelectedAgents && viewState.skillsIsStandardRoot) {
    notices.push('<section class="panel skill-notice is-info"><small>' + esc(t('skills.noSelectedAgentsNotice')) + '</small></section>');
  }
  const jobBar = skillJobPanel(viewState.skillsJob);
  const upstreamBar = upstream
    ? '<section class="panel skill-upstream" aria-label="' + esc(t('skills.upstreamAria')) + '">' +
      (upstream.reachable
        ? '<small>' + esc(t('skills.upstreamLine', {
            commit: String(upstream.commit ?? '').slice(0, 7) || t('skills.upstreamUnknownCommit'),
            date: upstream.committedAt ? upstream.committedAt.slice(0, 10) : t('skills.upstreamUnknownTime'),
          })) +
          esc(upstream.baselineAt ? t('skills.upstreamBaseline', { date: upstream.baselineAt.slice(0, 10) }) : t('skills.upstreamNoBaseline')) + '</small>'
        : '<small>' + esc(t('skills.upstreamUnreachable') + (upstream.stale ? t('skills.upstreamStale') : '') + (upstream.error ? t('skills.upstreamErrorDetail', { error: upstream.error }) : '')) + '</small>') +
      '<div class="actions">' +
      (cliReady && updatable.length
        ? '<button class="button primary" type="button" data-skill-cli-update-all="1"' + (viewState.skillsJob?.running ? ' disabled' : '') + '>' + esc(t('skills.updateAllAction', { count: updatable.length })) + '</button>'
        : '') +
      '<button class="link" type="button" data-skills-refresh="1"' + (state.skillLoading ? ' disabled' : '') + '>' + esc(t('skills.refreshUpstream')) + '</button>' +
      (upstream.reachable ? '<button class="link" type="button" data-skills-baseline="1">' + esc(t('skills.recordBaseline')) + '</button>' : '') +
      '</div></section>'
    : '';
  const noticesHtml = notices.join('') + jobBar;

  if (activeTab === 'map') {
    return header + rootBar + tabBar + noticesHtml + upstreamBar + renderCapabilityMap({
      projects: viewState.projects ?? [],
      skills: viewState.skills ?? [],
      handoffs: viewState.handoffs ?? [],
      filter: viewState.capabilityFilter || 'all',
      selectedId: viewState.selectedCapabilityId || '',
      locale: viewState.locale || getLocale(),
    });
  }

  const skills = viewState.skills;
  if (!skills) return header + rootBar + tabBar + noticesHtml + empty(viewState.skillError || t('skills.loading'));
  const selectedId = viewState.selectedCapabilityId || '';
  const installedSkills = skills.filter(skill => skill.presence === 'installed');
  const missingSkills = skills.filter(skill => skill.presence === 'missing');
  const extraSkills = skills.filter(skill => skill.presence === 'extra');
  const sections = [];
  if (installedSkills.length) {
    const page = pagedSkillSection(viewState, 'installed', installedSkills);
    sections.push('<section class="section"><div class="section-title"><div class="section-heading"><h2>' + esc(t('skills.installedSection')) + '</h2><span class="badge">' +
      installedSkills.length + '</span></div><small>' + esc(t('skills.installedCaption')) + '</small></div>' +
      '<div class="issue-grid">' + page.slice.map(skill => skillCard(skill, selectedId, viewState)).join('') + '</div>' + page.pager + '</section>');
  }
  if (missingSkills.length) {
    const page = pagedSkillSection(viewState, 'missing', missingSkills);
    sections.push('<section class="section"><div class="section-title"><div class="section-heading"><h2>' + esc(t('skills.missingSection')) + '</h2><span class="badge">' +
      missingSkills.length + '</span></div><small>' + esc(t('skills.missingCaption')) + '</small></div>' +
      '<div class="issue-grid">' + page.slice.map(skill => skillCard(skill, selectedId, viewState)).join('') + '</div>' + page.pager + '</section>');
  }
  if (extraSkills.length) {
    const page = pagedSkillSection(viewState, 'extra', extraSkills);
    sections.push('<section class="section"><div class="section-title"><div class="section-heading"><h2>' + esc(t('skills.extraSection')) + '</h2><span class="badge">' +
      extraSkills.length + '</span></div><small>' + esc(t('skills.extraCaption')) + '</small></div>' +
      '<div class="issue-grid">' + page.slice.map(skill => skillCard(skill, selectedId, viewState)).join('') + '</div>' + page.pager + '</section>');
  }
  return header + rootBar + tabBar + noticesHtml + upstreamBar + (sections.join('') || empty(t('skills.empty')));
}

const graphZoomState = new Map();
const graphOffsetState = new Map();
const getGraphZoom = graphKey => (graphKey ? clampZoom(graphZoomState.get(graphKey) ?? 1) : 1);
const getGraphOffsets = graphKey => {
  if (!graphKey) return null;
  let map = graphOffsetState.get(graphKey);
  if (!map) {
    map = new Map();
    graphOffsetState.set(graphKey, map);
  }
  return map;
};

const graphFocusState = new WeakMap();
const getGraphFocus = graph => {
  let entry = graphFocusState.get(graph);
  if (!entry) {
    entry = { hoverId: null, focusId: null, lockedId: null };
    graphFocusState.set(graph, entry);
  }
  return entry;
};

const syncGraphFocus = graph => {
  const entry = getGraphFocus(graph);
  const activeId = entry.lockedId || entry.hoverId || entry.focusId || '';
  for (const card of graph.querySelectorAll('.issue')) {
    card.classList.toggle('is-locked', Boolean(entry.lockedId && card.dataset.issue === entry.lockedId));
  }
  const unlockBtn = graph.closest('.graph-stage')?.querySelector('[data-graph-unlock]');
  if (unlockBtn) unlockBtn.hidden = !entry.lockedId;
  if ((graph.dataset.focusIssue || '') === activeId) return;
  if (activeId) graph.dataset.focusIssue = activeId;
  else delete graph.dataset.focusIssue;
  drawGraph(graph);
};

/** Path and project identity carried by a dependency-graph ticket card. */
const graphCardPath = card => card?.querySelector('h3 button[data-doc]')?.dataset.doc || card?.dataset.ctxDoc || '';
const graphCardProject = card => card?.dataset.ctxProject || '';

/**
 * Mirror the detail selection onto the graph cards. A selected issue ticket
 * locks its dependency chain in the graph that owns it and unlocks the other
 * kind's graph; clearing the selection unlocks every graph. Selection and lock
 * deliberately share one source of truth (the route's detail segment).
 */
function syncGraphSelection(detail) {
  if (!hasDom) return;
  const selectedPath = detail?.type === 'issue' ? detail.path : '';
  for (const graph of document.querySelectorAll('.graph')) {
    const entry = getGraphFocus(graph);
    let lockedId = '';
    for (const card of graph.querySelectorAll('.issue')) {
      const isSelected = Boolean(selectedPath) && graphCardPath(card) === selectedPath;
      card.classList.toggle('is-selected', isSelected);
      if (isSelected) lockedId = card.dataset.issue || '';
    }
    entry.lockedId = lockedId || null;
    syncGraphFocus(graph);
  }
}

/** Resolve a list-view issue card click when it hits card chrome rather than controls or a text selection. */
function issueCardClickTarget(target, selectionText = '') {
  if (!target?.closest || String(selectionText || '')) return null;
  const card = target.closest('.issue-grid .issue[data-ctx-doc][data-ctx-project]');
  if (!card || card.dataset?.ctxKind !== 'issue') return null;
  if (target.closest('button, a, input, select, textarea')) return null;
  const docPath = card.dataset.ctxDoc;
  const projectId = card.dataset.ctxProject;
  return docPath && projectId ? { projectId, docPath } : null;
}

/** Select a graph ticket from its card, reusing the route-backed detail model. */
function selectGraphCard(card) {
  const file = graphCardPath(card);
  const projectId = graphCardProject(card);
  if (file && projectId) selectDetail('issue', projectId, file);
}

/**
 * Mirror the route-backed selection onto the middle-column entry so the open
 * detail and its list row agree visually. List entries already expose
 * `data-ctx-doc`/`data-ctx-project` (the context-menu identity), which lets one
 * pass highlight ticket cards, triage rows, document rows and decision cards.
 */
function syncListSelection(detail) {
  if (!hasDom) return;
  const [, projectId] = route();
  for (const entry of main.querySelectorAll('.row[data-ctx-doc], .issue[data-ctx-doc], .decision[data-ctx-doc], .doc-tree-file[data-doc], .glossary-card[data-ctx-doc]')) {
    entry.classList.toggle('is-selected', matchesDetailSelection(detail, entry.dataset, projectId));
  }
  const skillId = detail?.type === 'skill' ? detail.path : '';
  for (const node of main.querySelectorAll('.cap-node[data-capability-node]')) {
    const selected = Boolean(skillId) && node.dataset.capabilityNode === skillId;
    node.classList.toggle('is-selected', selected);
    node.setAttribute('aria-pressed', String(selected));
  }
  for (const card of main.querySelectorAll('.skill[data-skill-select]')) {
    card.classList.toggle('is-selected', Boolean(skillId) && card.dataset.skillSelect === skillId);
  }
  // The page-header entry mirrors the open config check; same-view hash changes skip the main repaint.
  const configProjectId = detail?.type === 'config' ? detail.path : '';
  for (const button of main.querySelectorAll('[data-config-check]')) {
    const selected = Boolean(configProjectId) && button.dataset.configCheck === configProjectId;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
}

/**
 * Drop a graph's locked highlight and, when the current issue detail belongs to
 * this graph, clear the route selection too so the dock closes with it.
 */
function clearGraphSelection(graph) {
  if (!graph) return;
  const entry = getGraphFocus(graph);
  entry.lockedId = null;
  syncGraphFocus(graph);
  const [, , , detail] = route();
  if (detail?.type !== 'issue') return;
  const ownsDetail = [...graph.querySelectorAll('.issue')].some(card => graphCardPath(card) === detail.path);
  if (ownsDetail) clearDockSelection();
}

function setGraphFullscreen(stage, expand) {
  if (!stage) return;
  stage.classList.toggle('is-fullscreen', expand);
  document.body.classList.toggle('has-graph-fullscreen', Boolean(document.querySelector('.graph-stage.is-fullscreen')));
  const btn = stage.querySelector('[data-graph-expand]');
  if (btn) {
    btn.setAttribute('aria-pressed', String(expand));
    btn.setAttribute('aria-label', expand ? t('project.exitFullscreen') : t('project.expandGraph'));
    btn.title = expand ? t('project.exitFullscreen') : t('project.expandGraphTitle');
    btn.innerHTML = uiIcon(expand ? 'minimize' : 'maximize');
  }
  const graph = stage.querySelector('.graph');
  if (graph) requestAnimationFrame(() => drawGraph(graph));
}

function syncGraphTransform(stage) {
  if (!stage) return 1;
  const graphKey = stage.dataset.graphKey || '';
  const zoom = getGraphZoom(graphKey);
  const canvasWrap = stage.querySelector('.graph-canvas');
  const sizer = stage.querySelector('.graph-canvas-sizer');
  const graph = stage.querySelector('.graph');
  if (canvasWrap) canvasWrap.style.transform = 'scale(' + zoom + ')';
  if (sizer && graph) {
    const w = graph.offsetWidth || graph.clientWidth;
    const h = graph.offsetHeight || graph.clientHeight;
    if (w) sizer.style.width = Math.ceil(w * zoom) + 'px';
    if (h) sizer.style.height = Math.ceil(h * zoom) + 'px';
  }
  const zoomLabel = stage.querySelector('[data-graph-zoom="reset"]');
  if (zoomLabel) zoomLabel.textContent = Math.round(zoom * 100) + '%';

  const offsets = graphKey ? graphOffsetState.get(graphKey) : null;
  let hasCustomOffset = false;
  if (graph) {
    for (const card of graph.querySelectorAll('.issue')) {
      const off = offsets?.get(card.dataset.issue || '');
      if (off && (off.x || off.y)) {
        hasCustomOffset = true;
        card.style.transform = 'translate(' + off.x + 'px, ' + off.y + 'px)';
      } else {
        card.style.transform = '';
      }
    }
  }
  const resetBtn = stage.querySelector('[data-graph-reset-layout]');
  if (resetBtn) resetBtn.hidden = !hasCustomOffset;
  return zoom;
}

function prepareCanvas(canvas, zoom = 1) {
  const {clientWidth:width,clientHeight:height} = canvas;
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const ratio = Math.min(3.5, (devicePixelRatio || 1) * Math.max(1, scale));
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio,ratio);
  return {ctx,width,height};
}

function traceEdgePath(ctx, route) {
  const pts = route.points;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (route.mode !== 'routed') {
    ctx.bezierCurveTo(pts[1].x, pts[1].y, pts[2].x, pts[2].y, pts[3].x, pts[3].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const nextPt = pts[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(nextPt.x - curr.x, nextPt.y - curr.y);
    const radius = Math.min(10, d1 / 2, d2 / 2);
    if (radius > 0.5) ctx.arcTo(curr.x, curr.y, nextPt.x, nextPt.y, radius);
    else ctx.lineTo(curr.x, curr.y);
  }
  const last = pts.at(-1);
  ctx.lineTo(last.x, last.y);
}

function drawEdgeRoute(ctx, route, stroke, alpha, lineWidth, arrow, halo = null) {
  if (halo) {
    ctx.save();
    ctx.strokeStyle = halo.color;
    ctx.globalAlpha = 0.92;
    ctx.lineWidth = halo.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceEdgePath(ctx, route);
    ctx.stroke();
    ctx.restore();
  }
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = stroke;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  traceEdgePath(ctx, route);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(route.tip.x, route.tip.y);
  ctx.lineTo(route.tip.backX, route.tip.y - arrow * .55);
  ctx.lineTo(route.tip.backX, route.tip.y + arrow * .55);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawGraph(graph) {
  const baseCanvas = graph.querySelector('.graph-lines-base') || graph.querySelector('canvas');
  const overlayCanvas = graph.querySelector('.graph-lines-overlay');
  if (!baseCanvas || !graph.clientWidth) return;
  const stage = graph.closest('.graph-stage');
  const zoom = syncGraphTransform(stage) || 1;
  const { ctx: baseCtx } = prepareCanvas(baseCanvas, zoom);
  const overlayCtx = overlayCanvas ? prepareCanvas(overlayCanvas, zoom).ctx : null;
  const styles = getComputedStyle(document.documentElement);
  const accent = styles.getPropertyValue('--accent').trim();
  const accent2 = styles.getPropertyValue('--accent-2').trim();
  const bg = styles.getPropertyValue('--bg').trim() || '#0c0f16';
  const base = graph.getBoundingClientRect();
  const cards = [...graph.querySelectorAll('.issue')];
  const byPath = new Map(cards.map(card => [card.querySelector('h3 button')?.dataset.doc, card]));
  const rectByCard = new Map(cards.map(card => {
    const r = card.getBoundingClientRect();
    return [card, {
      left: (r.left - base.left) / zoom,
      top: (r.top - base.top) / zoom,
      right: (r.right - base.left) / zoom,
      bottom: (r.bottom - base.top) / zoom,
      width: r.width / zoom,
      height: r.height / zoom,
    }];
  }));

  const graphNodes = [];
  const edges = [];
  for (const card of cards) {
    const targetId = card.dataset.issue;
    const blockerIds = [];
    const seen = new Set();
    for (const dep of card.querySelectorAll('.deps button[data-doc]')) {
      const sourceCard = byPath.get(dep.dataset.doc);
      if (!sourceCard) continue;
      const sourceId = sourceCard.dataset.issue;
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);
      blockerIds.push(sourceId);
      edges.push({
        key: sourceId + '->' + targetId,
        sourceCard,
        targetCard: card,
        isSelf: sourceCard === card,
      });
    }
    graphNodes.push({ id: targetId, blockerIds });
  }

  const focusId = graph.dataset.focusIssue || '';
  const chain = focusId ? computeDependencyChain(graphNodes, focusId) : null;
  graph.classList.toggle('has-focus', Boolean(chain));
  for (const card of cards) {
    const id = card.dataset.issue;
    card.classList.toggle('is-focus', Boolean(chain && id === chain.focusId));
    card.classList.toggle('is-upstream', Boolean(chain && chain.upstream.has(id)));
    card.classList.toggle('is-downstream', Boolean(chain && chain.downstream.has(id)));
  }

  const laneCounters = { top: 0, bottom: 0, sameCol: 0 };
  const routeForEdge = (edge, arrow) => {
    const sourceRect = rectByCard.get(edge.sourceCard);
    const targetRect = rectByCard.get(edge.targetCard);
    const obstacles = cards
      .filter(card => card !== edge.sourceCard && card !== edge.targetCard)
      .map(card => rectByCard.get(card));
    const initial = computeRoutedEdgePath({
      source: sourceRect,
      target: targetRect,
      obstacles,
      laneIndex: 0,
      isSelf: edge.isSelf,
      arrow,
    });
    if (initial.routed || initial.channel === 'sameCol') {
      const laneIndex = laneCounters[initial.channel]++;
      if (laneIndex > 0) {
        return computeRoutedEdgePath({
          source: sourceRect,
          target: targetRect,
          obstacles,
          laneIndex,
          isSelf: edge.isSelf,
          arrow,
        });
      }
    }
    return initial;
  };

  if (!chain) {
    for (const edge of edges) {
      drawEdgeRoute(baseCtx, routeForEdge(edge, 7), accent, .65, 1.5, 7);
    }
    return;
  }

  const dimmed = [];
  const up = [];
  const down = [];
  for (const edge of edges) {
    if (chain.upstreamEdges.has(edge.key)) up.push(edge);
    if (chain.downstreamEdges.has(edge.key)) down.push(edge);
    if (!chain.upstreamEdges.has(edge.key) && !chain.downstreamEdges.has(edge.key)) dimmed.push(edge);
  }
  for (const edge of dimmed) {
    drawEdgeRoute(baseCtx, routeForEdge(edge, 6), accent, .14, 1.2, 6);
  }
  const topCtx = overlayCtx || baseCtx;
  const halo = overlayCtx ? { color: bg, width: 5.5 } : null;
  for (const edge of up) {
    drawEdgeRoute(topCtx, routeForEdge(edge, 8), accent2, .95, 2.4, 8, halo);
  }
  for (const edge of down) {
    drawEdgeRoute(topCtx, routeForEdge(edge, 8), accent, .95, 2.4, 8, halo);
  }
}

/**
 * Fit one dependency graph stage into its current scroll viewport. Shared by
 * the toolbar's 适配全图 action and by dock width changes (selection, collapse
 * and resize), so the canvas shrinks/grows with the panel instead of being
 * clipped.
 */
function fitGraphStage(stage) {
  const scrollEl = stage?.querySelector('.graph-scroll');
  const graph = stage?.querySelector('.graph');
  const graphKey = stage?.dataset.graphKey;
  if (!scrollEl || !graph || !graphKey) return;
  const nextZoom = computeFitZoom({
    contentWidth: graph.offsetWidth || graph.clientWidth,
    contentHeight: graph.offsetHeight || graph.clientHeight,
    viewportWidth: scrollEl.clientWidth,
    viewportHeight: scrollEl.clientHeight,
  });
  graphZoomState.set(graphKey, nextZoom);
  scrollEl.scrollLeft = 0;
  scrollEl.scrollTop = 0;
  drawGraph(graph);
}

let graphFitTimer = 0;

/**
 * Coalesce panel-driven refits into one macrotask. A timer (rather than an
 * animation frame) keeps refits working when the page is not composited, e.g.
 * a background window or a hidden browser pane.
 */
function scheduleGraphFit() {
  if (!hasDom) return;
  if (graphFitTimer) clearTimeout(graphFitTimer);
  graphFitTimer = setTimeout(() => {
    graphFitTimer = 0;
    for (const stage of document.querySelectorAll('.graph-stage')) fitGraphStage(stage);
  }, 0);
}

function draw() {
  requestAnimationFrame(() => {
    const hero = $('#hero-art');
    if (hero?.clientWidth) {
      const {ctx,width,height} = prepareCanvas(hero);
      const light = state.theme === 'light';
      const color = light ? '91,72,203' : '132,129,255';
      const aqua = light ? '35,101,185' : '81,215,231';
      const narrow = width < 720;
      ctx.globalAlpha = narrow ? .85 : 1;
      const px = x => (narrow ? .04 + x * .96 : .44 + x * .56) * width;
      const points = [[.12,.57],[.31,.57],[.45,.24],[.49,.79],[.64,.51],[.78,.26],[.81,.74],[.96,.50]]
        .map(([x,y]) => [px(x),y * height]);
      const edges = [[0,1],[1,2],[1,3],[2,4],[3,4],[4,5],[4,6],[5,7],[6,7]];
      const grid = ctx.createLinearGradient(0,0,width,0);
      grid.addColorStop(0,'transparent');
      grid.addColorStop(narrow ? .18 : .5,'rgba(' + color + ',.26)');
      grid.addColorStop(1,'rgba(' + color + ',.11)');
      ctx.fillStyle = grid;
      for (let x=0;x<width;x+=17) for (let y=6;y<height;y+=17) ctx.fillRect(x,y,1.35,1.35);
      for (const radius of [44,77,108]) {
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(' + color + ',.18)';
        ctx.arc(...points[4],radius,0,Math.PI * 2);
        ctx.stroke();
      }
      for (const [start,end] of edges) {
        const [x,y] = points[start], [x2,y2] = points[end];
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(' + (start === 4 || end === 4 ? aqua : color) + ',.57)';
        ctx.lineWidth = 1.3;
        ctx.moveTo(x,y);
        const mid = (x+x2)/2;
        ctx.bezierCurveTo(mid,y,mid,y2,x2,y2);
        ctx.stroke();
      }
      points.forEach(([x,y],i) => {
        ctx.beginPath();
        ctx.fillStyle = 'rgba(' + (i === 4 ? aqua : color) + ',.18)';
        ctx.arc(x,y,i === 4 ? 18 : 9,0,Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.fillStyle = 'rgb(' + (i === 4 ? aqua : color) + ')';
        ctx.arc(x,y,i === 4 ? 5 : 3,0,Math.PI * 2);
        ctx.fill();
      });
    }
    for (const graph of document.querySelectorAll('.graph')) drawGraph(graph);
  });
}

function applyIssueFilter(scope = main, viewState = state) {
  const grid = scope?.querySelector('.issue-grid');
  if (!grid) return;
  const filter = viewState.issueFilter || 'all';
  const query = viewState.issueQuery || '';
  const cards = [...grid.querySelectorAll('.issue')];
  let visible = 0;
  for (const card of cards) {
    const tags = (card.dataset.filters || '').split(' ').filter(Boolean);
    const overlaySearch = card.dataset.overlaySearch || '';
    const text = overlaySearch ? (card.textContent || '') + ' ' + overlaySearch : (card.textContent || '');
    const show = matchesIssueFilter(tags, text, filter, query);
    card.hidden = !show;
    if (show) visible++;
  }
  const emptyEl = scope.querySelector('#filter-empty');
  if (emptyEl) emptyEl.hidden = cards.length === 0 || visible > 0;
  const countEl = scope.querySelector('#filter-count');
  if (countEl) {
    countEl.textContent = cards.length
      ? t('project.showingTickets', { visible, total: cards.length })
      : t('project.zeroTickets');
  }
  if (hasDom && scope === main) scheduleOverlayMeasure();
}

const overlayLayoutCache = new WeakMap();
let overlayMeasureRaf = 0;
let overlayResizeObserver = null;

function elementLogicalWidth(el, scale = 1) {
  if (!el) return 0;
  const rect = el.getBoundingClientRect?.();
  if (rect && rect.width > 0 && scale > 0) return Math.ceil(rect.width / scale);
  return Math.ceil(el.offsetWidth || 0);
}

function elementLogicalHeight(el, scale = 1) {
  if (!el) return 0;
  const rect = el.getBoundingClientRect?.();
  if (rect && rect.height > 0 && scale > 0) return Math.ceil(rect.height / scale);
  return Math.ceil(el.offsetHeight || 0);
}

function syncIssueOverlays(scope = main, { force = false } = {}) {
  if (!hasDom || !scope?.querySelectorAll) return;
  const containers = scope.querySelectorAll('[data-overlay-rows="true"]');
  const locale = getLocale();
  const dirtyGraphs = new Set();
  for (const container of containers) {
    const availOuter = container.clientWidth;
    if (!(availOuter > 0)) continue;
    const stage = container.closest?.('.graph-stage');
    const scale = stage?.dataset.graphKey ? (getGraphZoom(stage.dataset.graphKey) || 1) : 1;
    const containerStyle = getComputedStyle(container);
    const defaultMaxRows = container.dataset.overlayVariant === 'graph' ? OVERLAY_GRAPH_MAX_ROWS : OVERLAY_CARD_MAX_ROWS;
    const maxRows = Math.max(1, parseInt(containerStyle.getPropertyValue('--overlay-max-rows'), 10) || defaultMaxRows);
    const rawMaxHeight = parseFloat(containerStyle.getPropertyValue('--overlay-max-height'));
    const maxHeight = Number.isFinite(rawMaxHeight) && rawMaxHeight > 0 ? rawMaxHeight : Infinity;
    const cacheKey = `${availOuter}|${maxRows}|${maxHeight}|${locale}|${scale}`;
    if (!force && overlayLayoutCache.get(container) === cacheKey) continue;

    const rows = [...container.querySelectorAll('.issue-overlay-row')];
    if (!rows.length) continue;

    const layersMoreBtn = container.querySelector('.issue-overlay-layers-more');
    for (const row of rows) {
      row.hidden = false;
      for (const item of row.querySelectorAll('.issue-overlay-item')) {
        item.hidden = false;
        item.classList.remove('is-truncated');
      }
      const moreBtn = row.querySelector('.issue-overlay-more');
      if (moreBtn) {
        moreBtn.hidden = true;
        moreBtn.textContent = '';
      }
    }
    if (layersMoreBtn) {
      layersMoreBtn.hidden = true;
      layersMoreBtn.textContent = '';
    }

    // 1. Measure each row horizontally while reserving exact space for `+N items`.
    for (const row of rows) {
      const rowStyle = getComputedStyle(row);
      const padX = (parseFloat(rowStyle.paddingLeft) || 0) + (parseFloat(rowStyle.paddingRight) || 0);
      const availWidth = Math.max(0, Math.floor(row.clientWidth - padX));
      if (!(availWidth > 0)) continue;
      const colGap = parseFloat(rowStyle.columnGap || rowStyle.gap) || 4;
      const labelEl = row.querySelector('.issue-overlay-row-label');
      const labelWidth = labelEl && getComputedStyle(labelEl).display !== 'none'
        ? elementLogicalWidth(labelEl, scale)
        : 0;
      const items = [...row.querySelectorAll('.issue-overlay-item')];
      const itemWidths = items.map(item => elementLogicalWidth(item, scale));
      const moreBtn = row.querySelector('.issue-overlay-more');
      const moreWidthCache = new Map();
      const moreWidthFor = remaining => {
        if (!moreBtn) return 0;
        const text = formatOverlayMoreItems(remaining);
        if (moreWidthCache.has(text)) return moreWidthCache.get(text);
        moreBtn.textContent = text;
        moreBtn.hidden = false;
        const width = elementLogicalWidth(moreBtn, scale);
        moreBtn.hidden = true;
        moreWidthCache.set(text, width);
        return width;
      };
      const fit = computeHorizontalFit({ itemWidths, labelWidth, availWidth, gap: colGap, moreWidthFor });
      for (let i = fit.visibleCount; i < items.length; i += 1) {
        items[i].hidden = true;
      }
      if (fit.truncateFirst && items[0]) {
        items[0].classList.add('is-truncated');
      }
      if (fit.overflowCount > 0 && moreBtn) {
        const hiddenLabels = items.slice(fit.visibleCount).map(item => item.dataset.overlayItemLabel || item.textContent || '').filter(Boolean);
        const aria = t('overlays.moreItemsAria', { count: fit.overflowCount, items: hiddenLabels.join(' · ') });
        moreBtn.textContent = formatOverlayMoreItems(fit.overflowCount);
        moreBtn.title = aria;
        moreBtn.setAttribute('aria-label', aria);
        moreBtn.hidden = false;
      } else if (moreBtn) {
        moreBtn.hidden = true;
        moreBtn.textContent = '';
        moreBtn.removeAttribute('title');
        moreBtn.removeAttribute('aria-label');
      }
      row.dataset.overlayVisibleCount = String(fit.visibleCount);
      row.dataset.overlayOverflowCount = String(fit.overflowCount);
    }

    // 2. Bound non-empty rows vertically and distinguish folded layer count.
    const rowGap = parseFloat(containerStyle.rowGap || containerStyle.gap) || 4;
    const rowHeights = rows.map(row => elementLogicalHeight(row, scale));
    let moreHeight = 0;
    if (layersMoreBtn && rows.length > 1) {
      layersMoreBtn.textContent = formatOverlayMoreLayers(rows.length - 1);
      layersMoreBtn.hidden = false;
      moreHeight = elementLogicalHeight(layersMoreBtn, scale);
      layersMoreBtn.hidden = true;
    }
    const vis = computeRowVisibility({ rowHeights, gap: rowGap, moreHeight, maxRows, maxHeight });
    for (let i = vis.visibleRows; i < rows.length; i += 1) {
      rows[i].hidden = true;
    }
    if (vis.overflowLayers > 0 && layersMoreBtn) {
      const hiddenLayerNames = rows.slice(vis.visibleRows).map(row => row.dataset.overlayRowLabel || row.dataset.overlayRow || '').filter(Boolean);
      const aria = t('overlays.moreLayersAria', { count: vis.overflowLayers, items: hiddenLayerNames.join(' · ') });
      layersMoreBtn.textContent = formatOverlayMoreLayers(vis.overflowLayers);
      layersMoreBtn.title = aria;
      layersMoreBtn.setAttribute('aria-label', aria);
      layersMoreBtn.hidden = false;
    } else if (layersMoreBtn) {
      layersMoreBtn.hidden = true;
      layersMoreBtn.textContent = '';
      layersMoreBtn.removeAttribute('title');
      layersMoreBtn.removeAttribute('aria-label');
    }
    const prevVisibleRows = container.dataset.overlayVisibleRows;
    container.dataset.overlayVisibleRows = String(vis.visibleRows);
    container.dataset.overlayOverflowLayers = String(vis.overflowLayers);
    overlayLayoutCache.set(container, cacheKey);
    if (prevVisibleRows !== undefined && prevVisibleRows !== String(vis.visibleRows)) {
      const graphEl = container.closest?.('.graph');
      if (graphEl) dirtyGraphs.add(graphEl);
    }
  }
  for (const graphEl of dirtyGraphs) {
    drawGraph(graphEl);
  }
}

function scheduleOverlayMeasure({ force = false } = {}) {
  if (!hasDom) return;
  if (force) {
    if (overlayMeasureRaf) cancelAnimationFrame(overlayMeasureRaf);
    overlayMeasureRaf = 0;
    syncIssueOverlays(main, { force: true });
    return;
  }
  if (overlayMeasureRaf) return;
  overlayMeasureRaf = requestAnimationFrame(() => {
    overlayMeasureRaf = 0;
    syncIssueOverlays(main);
  });
}

function reconnectOverlayObserver() {
  if (!hasDom || typeof ResizeObserver !== 'function') return;
  if (!overlayResizeObserver) {
    overlayResizeObserver = new ResizeObserver(() => scheduleOverlayMeasure());
  }
  overlayResizeObserver.disconnect();
  const dockEl = $('#dock');
  if (dockEl) overlayResizeObserver.observe(dockEl);
  for (const el of main.querySelectorAll('.issue-grid, .graph-scroll')) {
    overlayResizeObserver.observe(el);
  }
}

let lastRenderedViewKey = '';

/**
 * Scroll position that shows a tab whole inside its tab bar. `viewLeft` and
 * `viewRight` are the edges of the bar's visible interval and `targetLeft` and
 * `targetRight` those of the tab, all in one coordinate space; `scrollLeft` is
 * the bar's current position. Returns the smallest move that brings the tab
 * into view, the start of the tab when the tab is wider than the bar, and the
 * current position when the tab is already in view.
 */
export function revealScrollLeft({ viewLeft, viewRight, targetLeft, targetRight, scrollLeft }) {
  if (targetRight - targetLeft >= viewRight - viewLeft || targetLeft < viewLeft) return scrollLeft + targetLeft - viewLeft;
  if (targetRight > viewRight) return scrollLeft + targetRight - viewRight;
  return scrollLeft;
}

// Scroll position the last placement left the tab bar in, for as long as the reader has not moved it.
let placedTabScroll = null;

// The project page a rendered-view key belongs to, without the pressed tab.
const pageOfViewKey = viewKey => viewKey.split('|').slice(0, 3).join('|');

// Position of the tab bar before the project page is rebuilt, with the page it
// belonged to and whether the reader has moved it since it was last placed;
// null when the main area showed something else.
function readTabScroll() {
  const bar = main?.querySelector('.tabs');
  if (!bar || !lastRenderedViewKey.startsWith('project|')) return null;
  return {
    page: pageOfViewKey(lastRenderedViewKey),
    pressed: bar.querySelector('[aria-pressed="true"]')?.dataset.mode ?? '',
    scrollLeft: bar.scrollLeft,
    placed: bar.scrollLeft === placedTabScroll ? placedTabScroll : null,
  };
}

/**
 * Place the tab bar of a freshly built project page. The bar is rebuilt with
 * the page, which drops its scroll position. A repaint of the same page with
 * the same pressed tab puts that position back, so a filter chip or an expanded
 * note never moves the bar the reader scrolled. A new pressed tab (another tab,
 * project or feature, a route change) is brought into view by the smallest
 * move. A bar that does not scroll is left alone.
 */
function placeTabScroll(before, page) {
  const bar = main?.querySelector('.tabs');
  const pressed = bar?.querySelector('[aria-pressed="true"]');
  if (!pressed || bar.scrollWidth <= bar.clientWidth) {
    placedTabScroll = null;
    return;
  }
  if (before && before.page === page && before.pressed === pressed.dataset.mode) {
    bar.scrollLeft = before.scrollLeft;
    placedTabScroll = before.placed;
    return;
  }
  revealPressedTab(bar, pressed);
}

// Scroll the bar by the smallest amount that shows the pressed tab whole, and
// remember that position for as long as the reader leaves the bar there.
function revealPressedTab(bar, pressed) {
  // Scroll offsets snap to device pixels, which can leave a fraction of the tab clipped: ask
  // for half a pixel more than the tab needs and look again until the tab is whole in view.
  for (let pass = 0; pass < 3; pass++) {
    const viewLeft = bar.getBoundingClientRect().left + bar.clientLeft;
    const target = pressed.getBoundingClientRect();
    const next = revealScrollLeft({
      viewLeft,
      viewRight: viewLeft + bar.clientWidth,
      targetLeft: target.left,
      targetRight: target.right,
      scrollLeft: bar.scrollLeft,
    });
    if (next === bar.scrollLeft) break;
    bar.scrollLeft = next + Math.sign(next - bar.scrollLeft) * 0.5;
  }
  placedTabScroll = bar.scrollLeft;
}

/**
 * Place the pressed tab again after the page changed in place. The project
 * docs arrive after the page is built and can add a scrollbar, which narrows
 * the tab bar. A bar the reader has moved since it was last placed is left
 * where it is.
 */
function replacePlacedTab() {
  const bar = main?.querySelector('.tabs');
  const pressed = bar?.querySelector('[aria-pressed="true"]');
  if (!pressed || placedTabScroll === null || bar.scrollLeft !== placedTabScroll) return;
  revealPressedTab(bar, pressed);
}

let projectOrderSaveChain = Promise.resolve();
let projectOrderRevision = 0;

function renderProjectTree() {
  const tree = $('#tree');
  if (!tree) return;
  const [view, id] = route();
  tree.innerHTML = projectTreeMarkup(state.projects, view === 'project' ? id : '');
}

function refreshOverviewProjectGrid() {
  const [rawView] = route();
  if (['project', 'decisions', 'handoffs', 'skills'].includes(rawView)) return;
  const grid = main?.querySelector?.('.project-grid');
  if (grid) grid.innerHTML = state.projects.map(projectCard).join('');
}

/**
 * Apply a new sidebar order locally (without touching main content or rescanning
 * project directories) and persist the id sequence in FIFO order. On failure of
 * the latest write, reload the authoritative config from disk.
 */
function commitProjectOrder(nextIds, { focusHandleId = '' } = {}) {
  const byId = new Map(state.projects.map(item => [item.id, item]));
  const ordered = [];
  const used = new Set();
  for (const id of Array.isArray(nextIds) ? nextIds : []) {
    if (typeof id !== 'string' || used.has(id) || !byId.has(id)) continue;
    used.add(id);
    ordered.push(byId.get(id));
  }
  for (const item of state.projects) {
    if (!used.has(item.id)) ordered.push(item);
  }
  if (ordered.every((item, index) => state.projects[index]?.id === item.id)) return false;

  state.projects = ordered;
  projectOrderRevision++;
  renderProjectTree();
  refreshOverviewProjectGrid();
  if (focusHandleId) {
    const handle = [...($('#tree')?.querySelectorAll('[data-tree-drag-handle]') ?? [])]
      .find(el => el.dataset.treeDragHandle === focusHandleId);
    handle?.focus({ preventScroll: true });
  }
  // Record the locally applied order as the refresher baseline: this invalidates
  // any pre-drag in-flight fetch and stops the next poll from treating the new
  // server order as fresh catalog data (which would clear doc caches and repaint main).
  refresher.record({ projects: state.projects, handoffs: state.handoffs });

  const idsToSave = state.projects.map(item => item.id);
  const revision = projectOrderRevision;
  projectOrderSaveChain = projectOrderSaveChain
    .catch(() => {})
    .then(() => mutate('projects/reorder', { ids: idsToSave }))
    .catch(async error => {
      toast(error.message);
      if (revision === projectOrderRevision) {
        refresher.invalidate();
        await load();
      }
    });
  return true;
}

function startProjectTreeDrag(event, handle) {
  const tree = $('#tree');
  const itemEl = handle.closest('.tree-item');
  const sourceId = handle.dataset.treeDragHandle;
  if (!tree || !itemEl || !sourceId) return;
  const originalIds = [...tree.querySelectorAll('.tree-item')].map(el => el.dataset.treeItem);
  const startY = event.clientY;
  let moved = false;
  let finished = false;

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKeyDown, true);
    itemEl.classList.remove('is-dragging');
    tree.classList.remove('is-reordering');
  };

  const onMove = moveEvent => {
    if (finished) return;
    if (!moved) {
      if (Math.abs(moveEvent.clientY - startY) < 4) return;
      moved = true;
      tree.classList.add('is-reordering');
      itemEl.classList.add('is-dragging');
    }
    const others = [...tree.querySelectorAll('.tree-item')].filter(el => el !== itemEl);
    const midpoints = others.map(el => {
      const rect = el.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    const targetIndex = computeTreeDropIndex(midpoints, moveEvent.clientY);
    const refNode = targetIndex < others.length ? others[targetIndex] : null;
    if (refNode === null) {
      if (itemEl.nextSibling !== null) tree.appendChild(itemEl);
    } else if (refNode !== itemEl && itemEl.nextSibling !== refNode) {
      tree.insertBefore(itemEl, refNode);
    }
    const sidebar = tree.closest('#sidebar');
    if (sidebar) {
      const rect = sidebar.getBoundingClientRect();
      if (moveEvent.clientY < rect.top + 36) sidebar.scrollTop -= 12;
      else if (moveEvent.clientY > rect.bottom - 36) sidebar.scrollTop += 12;
    }
  };

  const restoreDomOrder = () => {
    const byItemId = new Map([...tree.querySelectorAll('.tree-item')].map(el => [el.dataset.treeItem, el]));
    for (const id of originalIds) {
      const el = byItemId.get(id);
      if (el) tree.appendChild(el);
    }
  };

  const onUp = () => {
    if (finished) return;
    finished = true;
    cleanup();
    if (!moved) return;
    const nextIds = [...tree.querySelectorAll('.tree-item')].map(el => el.dataset.treeItem);
    commitProjectOrder(nextIds, { focusHandleId: sourceId });
  };

  const onCancel = () => {
    if (finished) return;
    finished = true;
    cleanup();
    restoreDomOrder();
  };

  const onKeyDown = keyEvent => {
    if (keyEvent.key !== 'Escape') return;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    onCancel();
    handle.focus({ preventScroll: true });
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKeyDown, true);
}

function paint() {
  const fullscreenKey = hasDom ? (document.querySelector('.graph-stage.is-fullscreen')?.dataset.graphKey || '') : '';
  const graphScrolls = hasDom
    ? [...document.querySelectorAll('.graph-scroll')].map(el => ({
        key: el.closest('.graph-stage')?.dataset.graphKey || '',
        left: el.scrollLeft,
        top: el.scrollTop,
      }))
    : [];
  if (hasDom) {
    document.body.classList.remove('has-graph-fullscreen');
    const menuEl = $('#context-menu');
    if (menuEl && !menuEl.hidden) {
      menuEl.hidden = true;
      menuEl.innerHTML = '';
    }
  }
  const parsedRoute = route();
  const [view,id,featureId,detail] = parsedRoute;
  state.selectedCapabilityId = detail?.type === 'skill' ? detail.path : '';
  const project = state.projects.find(item => item.id === id);
  $('#nav').innerHTML = navMarkup(view);
  renderProjectTree();
  $('#crumb').innerHTML = esc(t('topbar.crumbRoot')) + ' <span>／</span> ' + esc((view === 'project' ? project?.name : null) || (NAV_ITEMS.find(([page]) => page === view) ? t(NAV_ITEMS.find(([page]) => page === view)[2]) : t('topbar.crumbOverview')));
  const versionEl = $('#app-version');
  if (versionEl) {
    versionEl.innerHTML = formatVersionTrigger({
      version: state.version,
      buildStamp: state.buildStamp,
      updateState: state.update,
      t,
      esc,
    });
    versionEl.classList.toggle('has-update', Boolean(state.update?.hasBadge));
    versionEl.title = t('update.triggerTitle');
    versionEl.setAttribute('aria-label', t('update.triggerTitle'));
  }
  const tabsBefore = view === 'project' ? readTabScroll() : null;
  if (view === 'project') {
    main.innerHTML = projectPage(project,featureId);
    if (state.mode === 'docs' && project && !project.error) {
      ensureProjectDocs(project.id, state.docTreeIncludeText);
    }
    if (state.mode === 'knowledge' && project?.knowledge) {
      ensureProjectKnowledge(project.id);
    }
  } else if (view === 'decisions') main.innerHTML = decisionPage();
  else if (view === 'handoffs') main.innerHTML = handoffPage();
  else if (view === 'skills') {
    main.innerHTML = skillPage();
    ensureSkills();
  } else main.innerHTML = overview();
  lastRenderedViewKey = mainViewKey(parsedRoute, state);
  if (view === 'project' && state.mode === 'tickets') applyIssueFilter();
  if (view === 'project') placeTabScroll(tabsBefore, pageOfViewKey(lastRenderedViewKey));
  renderDock();
  // Hash changes rebuild the page; keep an active fullscreen graph (and its
  // scroll position) intact so selecting a card inside fullscreen does not
  // throw the viewer back to the inline canvas.
  if (fullscreenKey) {
    const stage = [...document.querySelectorAll('.graph-stage')].find(item => item.dataset.graphKey === fullscreenKey);
    if (stage) setGraphFullscreen(stage, true);
  }
  if (graphScrolls.length) {
    // Apply saved zoom/sizer sizes before restoring scroll offsets, otherwise
    // the freshly built graph clamps the old offsets against an unscaled canvas.
    for (const stage of document.querySelectorAll('.graph-stage')) syncGraphTransform(stage);
    for (const el of document.querySelectorAll('.graph-scroll')) {
      const key = el.closest('.graph-stage')?.dataset.graphKey || '';
      const saved = graphScrolls.find(item => item.key === key);
      if (saved) {
        el.scrollLeft = saved.left;
        el.scrollTop = saved.top;
      }
    }
  }
  if (hasDom) {
    syncIssueOverlays(main, { force: true });
    reconnectOverlayObserver();
  }
  draw();
}

/**
 * Whether a dock acceptance interaction is in progress: the inline confirm bar
 * is open, focus sits in one of its reason inputs or the acceptance editor
 * controls, or the acceptance editor holds unsaved edits. The silent refresher
 * waits while this is true so a background repaint never wipes what the reader
 * is typing. `doc` is injectable so Node tests can drive it without a real DOM.
 */
export function dockAcceptanceEditing(doc = hasDom ? document : null) {
  if (!doc?.querySelector) return false;
  if (doc.querySelector('#dock .dock-action-confirm:not([hidden])')) return true;
  const active = doc.activeElement;
  if (active?.closest?.('#dock') && active.matches?.('[data-human-acceptance-toggle],[data-human-acceptance-note],[data-action-note]')) return true;
  return Boolean(doc.querySelector('#dock .dock-acceptance-editor[data-dirty="true"]'));
}

function createSilentRefresher({
  fetchDeck,
  getSnapshot = result => JSON.stringify({ projects: result.projects, handoffs: result.handoffs }),
  applyDeck,
  deferDeck = () => false,
  applyAssessment,
  onScan = () => false,
  isBlocked = () => false,
  now = () => Date.now(),
  cooldownMs = REFRESH_COOLDOWN_MS,
}) {
  let lastRefreshAt = 0;
  let lastSnapshot = null;
  let deferredSnapshot = null;
  let unreadDirty = false;
  let inFlight = false;
  let generation = 0;

  function invalidate() {
    generation++;
  }

  function record(result) {
    generation++;
    lastSnapshot = getSnapshot(result);
    deferredSnapshot = null;
    unreadDirty = false;
    lastRefreshAt = now();
  }

  async function trigger({ force = false } = {}) {
    if (inFlight) return { status: 'in-flight' };
    if (!force && isBlocked()) return { status: 'blocked' };
    if (!force && now() - lastRefreshAt < cooldownMs) return { status: 'throttled' };
    const startGen = generation;
    inFlight = true;
    try {
      const result = await fetchDeck();
      if (generation !== startGen) return { status: 'stale' };
      // Advance scan-derived indicators (e.g. handoff write-settle stability)
      // even when the server payload snapshot itself did not change.
      if (onScan(result)) unreadDirty = true;
      const snapshot = getSnapshot(result);
      if (!force && isBlocked()) return { status: 'blocked' };
      if (!force && deferDeck()) {
        if (snapshot === (deferredSnapshot ?? lastSnapshot)) return { status: 'unchanged' };
        applyAssessment(result);
        deferredSnapshot = snapshot;
        return { status: 'deferred' };
      }
      if (snapshot === lastSnapshot && deferredSnapshot === null) {
        if (!unreadDirty) return { status: 'unchanged' };
        unreadDirty = false;
        applyDeck(result);
        return { status: 'updated' };
      }
      deferredSnapshot = null;
      unreadDirty = false;
      lastSnapshot = snapshot;
      applyDeck(result);
      return { status: 'updated' };
    } catch (error) {
      if (force) throw error;
      return { status: 'error', error };
    } finally {
      lastRefreshAt = now();
      inFlight = false;
    }
  }

  return { invalidate, record, trigger, getLastSnapshot: () => lastSnapshot };
}

function applyDeckQuietly(result) {
  ticketUnread.scan(result.projects ?? []);
  const mainScroll = { left: main.scrollLeft, top: main.scrollTop };
  const graphScrolls = [...document.querySelectorAll('.graph-scroll')].map(el => ({ left: el.scrollLeft, top: el.scrollTop }));
  const openDetails = new Set([...main.querySelectorAll('details[open] > summary')].map(el => el.textContent));
  const activeEl = document.activeElement;
  const autoFilterFocused = activeEl?.matches('[data-auto-acceptance-filter]');
  const focusedFilterId = activeEl?.id === 'issue-filter' || activeEl?.id === 'doc-tree-filter' ? activeEl.id : '';
  const selStart = focusedFilterId ? activeEl.selectionStart : null;
  const selEnd = focusedFilterId ? activeEl.selectionEnd : null;

  docsFetchGen++;
  state.projectDocsCache.clear();
  Object.assign(state, result);
  renderedDockKey = '';
  state.searchIndex = buildSearchIndex(state.projects, statuses);
  paint();

  for (const summary of main.querySelectorAll('details > summary')) {
    if (openDetails.has(summary.textContent)) summary.parentElement.open = true;
  }
  [...document.querySelectorAll('.graph-scroll')].forEach((el, index) => {
    if (index < graphScrolls.length) {
      el.scrollLeft = graphScrolls[index].left;
      el.scrollTop = graphScrolls[index].top;
    }
  });
  main.scrollLeft = mainScroll.left;
  main.scrollTop = mainScroll.top;
  if (autoFilterFocused) $('[data-auto-acceptance-filter]')?.focus({ preventScroll: true });
  if (focusedFilterId) {
    const input = $('#' + focusedFilterId);
    if (input) {
      input.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null) {
        try { input.setSelectionRange(selStart, selEnd); } catch {}
      }
    }
  }
}

const refresher = createSilentRefresher({
  fetchDeck: () => api('/api/deck'),
  applyDeck: applyDeckQuietly,
  onScan: result => handoffUnread.scan(result.handoffs ?? []),
  isBlocked: () => (hasDom && (document.visibilityState === 'hidden'
    || Boolean($('#editor')?.open || $('#search-dialog')?.open)
    || Boolean($('#context-menu') && !$('#context-menu').hidden)
    || acceptingTicket || overlayRefreshing)),
  deferDeck: () => hasDom && (dockAcceptanceEditing() || Boolean(document.querySelector('.graph-stage.is-fullscreen'))),
  applyAssessment: mergeOverlayDisplay,
});

let acceptingTicket = false;
let demoLoading = false;
let docsFetchGen = 0;
let knowledgeFetchGen = 0;

// Inline confirm bar for reject / wontfix human results: the bar collects an
// optional reason so a mis-click never writes back without a confirmation step.
const confirmPromptFor = action => action === 'reject'
  ? t('acceptance.confirmReject')
  : t('acceptance.confirmWontfix');

function openAcceptConfirm(action) {
  const bar = $('#dock .dock-action-confirm');
  if (!bar) return;
  bar.dataset.pendingAction = action;
  const prompt = bar.querySelector('[data-confirm-prompt]');
  if (prompt) prompt.textContent = confirmPromptFor(action);
  bar.hidden = false;
  bar.querySelector('[data-action-note]')?.focus();
}

function closeAcceptConfirm() {
  const bar = $('#dock .dock-action-confirm');
  if (!bar) return;
  bar.hidden = true;
  delete bar.dataset.pendingAction;
  const note = bar.querySelector('[data-action-note]');
  if (note) note.value = '';
}

async function refreshAfterAcceptance() {
  try {
    const refresh = await refresher.trigger({ force: true });
    if (refresh.status === 'in-flight') setTimeout(refreshAfterAcceptance, 500);
  } catch {
    toast(t('acceptance.refreshFailed'));
  }
}

// After a one-click directory-link grant the deck reloads so the docked config
// check re-renders from the fresh registration. The route is untouched, so the
// selection stays on the same project's config detail and the granted mount's
// error entry disappears once the scan passes.
async function refreshAfterAuthorizeLink() {
  try {
    const refresh = await refresher.trigger({ force: true });
    if (refresh.status === 'in-flight') setTimeout(refreshAfterAuthorizeLink, 500);
  } catch {
    toast(t('common.temporarilyUnavailable'));
  }
}

/**
 * Register one human result through the desktop bridge, then force a refresh so
 * the dock and every list reflect the new ticket state.
 */
async function submitAcceptTicket({ projectId, detail, record, action, note = '', button = null }) {
  acceptingTicket = true;
  if (button) button.disabled = true;
  refresher.invalidate();
  try {
    const result = await desktop.acceptTicket({ projectId, path: detail.path, sourceRevision: record.sourceRevision, action, note });
    toast(result?.ok
      ? (action === 'reject' ? t('acceptance.rejected')
        : action === 'wontfix' ? t('acceptance.wontfixSaved')
        : action === 'reopen' ? t('acceptance.reopened')
        : t('acceptance.accepted'))
      : (result?.error || t('acceptance.saveFailed')));
  } catch (error) {
    toast(error.message || t('acceptance.saveFailed'));
  } finally {
    acceptingTicket = false;
    if (button) button.disabled = false;
    closeAcceptConfirm();
    await refreshAfterAcceptance();
  }
}

function refreshDocTreeInPlace(projectId) {
  if (!hasDom || !projectId) return false;
  const container = main?.querySelector('[data-doc-tree="true"]');
  if (!container || container.dataset.project !== projectId) return false;
  const project = state.projects.find(item => item.id === projectId);
  if (!project || project.error) return false;
  const [, , featureId, detail] = route();
  const features = project.features ?? [];
  const feature = features.find(item => item.id === featureId)
    ?? (featureId ? features.find(item => item.id.endsWith('/' + featureId)) : null)
    ?? current(project);
  const view = resolveProjectDocView(project, feature, state, detail);
  const countEl = $('#doc-tree-count');
  if (countEl) countEl.textContent = docTreeCountText(view);
  const bodyEl = $('#doc-tree-body');
  if (bodyEl) bodyEl.innerHTML = docTreeBodyMarkup(view);
  syncListSelection(detail);
  replacePlacedTab();
  return true;
}

function ensureProjectDocs(projectId, includeText = state.docTreeIncludeText, { force = false } = {}) {
  if (!projectId) return;
  const flag = Boolean(includeText);
  const key = projectDocsCacheKey(projectId, flag);
  const existing = state.projectDocsCache.get(key);
  if (!force && existing && (existing.status === 'ready' || existing.status === 'loading' || existing.status === 'error')) {
    return;
  }
  const gen = ++docsFetchGen;
  state.projectDocsCache.set(key, {
    status: 'loading',
    files: existing?.files ?? [],
    truncated: false,
    error: '',
    gen,
  });
  api('/api/project-docs?project=' + enc(projectId) + '&includeText=' + (flag ? '1' : '0'))
    .then(result => {
      const currentEntry = state.projectDocsCache.get(key);
      if (!currentEntry || currentEntry.gen !== gen) return;
      state.projectDocsCache.set(key, {
        status: 'ready',
        files: result.files ?? [],
        truncated: Boolean(result.truncated),
        error: '',
        gen,
      });
    })
    .catch(error => {
      const currentEntry = state.projectDocsCache.get(key);
      if (!currentEntry || currentEntry.gen !== gen) return;
      state.projectDocsCache.set(key, {
        status: 'error',
        files: [],
        truncated: false,
        error: error.message || t('docTree.loadListError'),
        gen,
      });
    })
    .finally(() => {
      const currentEntry = state.projectDocsCache.get(key);
      if (!currentEntry || currentEntry.gen !== gen) return;
      if (!refreshDocTreeInPlace(projectId)) {
        const [view, id] = route();
        if (view === 'project' && id === projectId && state.mode === 'docs') paint();
      }
    });
}

/**
 * Lazy request of the knowledge document list, mirroring the project docs
 * list: an independent cache keyed by project, a generation number dropping
 * stale responses and one repaint once the list lands. `force` retries after
 * an error.
 */
function ensureProjectKnowledge(projectId, { force = false } = {}) {
  if (!projectId) return;
  const key = String(projectId);
  const existing = state.knowledgeCache.get(key);
  if (!force && existing && (existing.status === 'ready' || existing.status === 'loading' || existing.status === 'error')) {
    return;
  }
  const gen = ++knowledgeFetchGen;
  state.knowledgeCache.set(key, {
    status: 'loading',
    files: existing?.files ?? [],
    truncated: false,
    error: '',
    gen,
  });
  api('/api/project-knowledge?project=' + enc(projectId))
    .then(result => {
      const currentEntry = state.knowledgeCache.get(key);
      if (!currentEntry || currentEntry.gen !== gen) return;
      state.knowledgeCache.set(key, {
        status: 'ready',
        files: result.files ?? [],
        dirs: Array.isArray(result.dirs) ? result.dirs : [],
        truncated: Boolean(result.truncated),
        error: '',
        gen,
      });
    })
    .catch(error => {
      const currentEntry = state.knowledgeCache.get(key);
      if (!currentEntry || currentEntry.gen !== gen) return;
      state.knowledgeCache.set(key, {
        status: 'error',
        files: [],
        truncated: false,
        error: error.message || t('knowledge.loadError'),
        gen,
      });
    })
    .finally(() => {
      const currentEntry = state.knowledgeCache.get(key);
      if (!currentEntry || currentEntry.gen !== gen) return;
      const [view, id] = route();
      if (view === 'project' && id === projectId && state.mode === 'knowledge') paint();
    });
}

async function load() {
  refresher.invalidate();
  docsFetchGen++;
  knowledgeFetchGen++;
  state.projectDocsCache.clear();
  state.knowledgeCache.clear();
  renderedDockKey = '';
  lastRenderedViewKey = '';
  $('#refresh').disabled = true;
  state.skills = null;
  state.skillError = null;
  try {
    const result = await api('/api/deck');
    ticketUnread.scan(result.projects ?? []);
    handoffUnread.scan(result.handoffs ?? []);
    refresher.record(result);
    Object.assign(state,result);
    state.searchIndex = buildSearchIndex(state.projects, statuses);
    paint();
  } catch (error) { main.innerHTML = empty(error.message); }
  finally { $('#refresh').disabled = false; }
}

// Refresh the optional display independently when a formal acceptance draft is
// open. Its ticket record (including the revision used for writeback) stays
// bound to the current editor until the ordinary refresh can safely run.
let overlayRefreshing = false;
async function reopenOverlayLayer(layerId, projectId = '') {
  refresher.invalidate();
  const result = await api('/api/deck');
  handoffUnread.scan(result.handoffs ?? []);
  if (projectId) {
    const prev = state.projectOverlayPrefs[projectId] ?? { enabled: {}, order: [] };
    state.projectOverlayPrefs = {
      ...state.projectOverlayPrefs,
      [projectId]: {
        enabled: { ...prev.enabled, [layerId]: true },
        order: prev.order ?? [],
      },
    };
    writeProjectOverlayPrefs(localStorage, state.projectOverlayPrefs);
  } else {
    state.overlayPrefs = { ...state.overlayPrefs, [layerId]: true };
    writeOverlayPrefs(localStorage, state.overlayPrefs);
  }
  if (!dockAcceptanceEditing()) {
    refresher.record(result);
    applyDeckQuietly(result);
    return;
  }
  mergeOverlayDisplay(result, true);
}

function mergeOverlayDisplay(result, repaint = false) {
  for (const project of state.projects) {
    const fresh = result.projects.find(item => item.id === project.id);
    if (!fresh) continue;
    if (JSON.stringify(project.overlayLayers) !== JSON.stringify(fresh.overlayLayers) ||
        JSON.stringify(project.overlayDiagnostics) !== JSON.stringify(fresh.overlayDiagnostics)) {
      project.overlayLayers = fresh.overlayLayers;
      project.overlayDiagnostics = fresh.overlayDiagnostics;
      repaint = true;
    }
    for (const feature of project.features ?? []) {
      const next = fresh?.features?.find(item => item.id === feature.id);
      if (!next) continue;
      if (JSON.stringify(feature.assessment) !== JSON.stringify(next.assessment) ||
          JSON.stringify(feature.overlayDiagnostics) !== JSON.stringify(next.overlayDiagnostics)) repaint = true;
      feature.assessment = next.assessment;
      feature.overlayDiagnostics = next.overlayDiagnostics;
      const rows = new Map(next.issues.map(item => [item.path, item]));
      for (const issue of feature.issues) {
        const ticket = rows.get(issue.path);
        if (issue.assessmentStale !== ticket?.assessmentStale ||
            JSON.stringify(issue.assessment) !== JSON.stringify(ticket?.assessment) ||
            JSON.stringify(issue.overlays) !== JSON.stringify(ticket?.overlays)) repaint = true;
        issue.assessment = ticket?.assessment;
        issue.assessmentStale = ticket?.assessmentStale;
        issue.overlays = ticket?.overlays;
      }
    }
  }
  if (repaint) paint();
}

function renderUpdateTrigger() {
  const versionEl = $('#app-version');
  if (!versionEl) return;
  versionEl.innerHTML = formatVersionTrigger({
    version: state.version,
    buildStamp: state.buildStamp,
    updateState: state.update,
    t,
    esc,
  });
  versionEl.classList.toggle('has-update', Boolean(state.update?.hasBadge));
  versionEl.title = t('update.triggerTitle');
  versionEl.setAttribute('aria-label', t('update.triggerTitle'));
}

function paintUpdateDialog() {
  const dialog = $('#editor');
  if (!dialog || !dialog.open || dialog.dataset.dialogKind !== 'update') return;
  const st = state.update;
  if (st?.status === 'downloading' && st.progress) {
    const bar = dialog.querySelector('progress.update-progress');
    const meta = dialog.querySelector('.update-progress-meta');
    if (bar && meta) {
      const pct = Number.isFinite(st.progress.percent) ? Math.max(0, Math.min(100, Math.round(st.progress.percent))) : null;
      if (pct === null) bar.removeAttribute('value');
      else bar.value = pct;
      const metaParts = [];
      if (st.progress.totalBytes) metaParts.push(`${formatBytes(st.progress.receivedBytes)} / ${formatBytes(st.progress.totalBytes)}`);
      else if (st.progress.receivedBytes) metaParts.push(formatBytes(st.progress.receivedBytes));
      if (pct !== null) metaParts.push(`${pct}%`);
      if (st.progress.bytesPerSecond > 0) metaParts.push(`${formatBytes(st.progress.bytesPerSecond)}/s`);
      meta.textContent = metaParts.join(' · ');
      return;
    }
  }
  dialog.innerHTML = renderUpdateDialogMarkup({
    updateState: state.update,
    version: state.version,
    isDesktop: Boolean(desktop?.checkForUpdates),
    locale: state.locale,
    t,
    esc,
  });
}

async function runBrowserUpdateCheck() {
  state.update = {
    ...(state.update ?? {}),
    status: 'checking',
    currentVersion: state.version,
    error: null,
    canInstall: false,
  };
  paintUpdateDialog();
  try {
    const response = await fetch('/api/app-update', {
      headers: { 'Accept-Language': state.locale },
    });
    const payload = await response.json();
    if (!response.ok || !payload?.ok) {
      state.update = {
        status: 'error',
        currentVersion: payload?.currentVersion ?? state.version,
        releaseUrl: payload?.releaseUrl ?? 'https://github.com/lujian101/matt-deck/releases',
        lastCheckedAt: payload?.checkedAt ?? new Date().toISOString(),
        error: payload?.error ?? t('update.status.error'),
        canInstall: false,
        release: null,
        hasBadge: false,
      };
    } else {
      state.update = {
        status: payload.updateAvailable ? 'available' : 'up-to-date',
        currentVersion: payload.currentVersion ?? state.version,
        releaseUrl: payload.releaseUrl,
        lastCheckedAt: payload.checkedAt,
        error: null,
        canInstall: false,
        release: payload,
        hasBadge: Boolean(payload.updateAvailable),
      };
    }
  } catch (error) {
    state.update = {
      status: 'error',
      currentVersion: state.version,
      releaseUrl: 'https://github.com/lujian101/matt-deck/releases',
      lastCheckedAt: new Date().toISOString(),
      error: error?.message || t('update.status.error'),
      canInstall: false,
      release: null,
      hasBadge: false,
    };
  }
  renderUpdateTrigger();
  paintUpdateDialog();
}

async function triggerUpdateCheck() {
  if (desktop?.checkForUpdates) {
    const res = await desktop.checkForUpdates();
    if (res?.state) {
      state.update = res.state;
      renderUpdateTrigger();
      paintUpdateDialog();
    }
    return;
  }
  await runBrowserUpdateCheck();
}

async function openUpdateDialog({ autoCheck = false } = {}) {
  const dialog = $('#editor');
  if (!dialog) return;
  closeNavigationDrawer();
  dialog.dataset.dialogKind = 'update';
  if (desktop?.getUpdateState && !state.update) {
    try {
      const res = await desktop.getUpdateState();
      if (res?.ok && res.state) state.update = res.state;
    } catch {}
  }
  dialog.innerHTML = renderUpdateDialogMarkup({
    updateState: state.update,
    version: state.version,
    isDesktop: Boolean(desktop?.checkForUpdates),
    locale: state.locale,
    t,
    esc,
  });
  if (!dialog.open) dialog.showModal();
  const status = state.update?.status || 'idle';
  if (autoCheck || status === 'idle' || status === 'up-to-date' || status === 'error') {
    void triggerUpdateCheck();
  }
}

async function handleUpdateAction(action, target) {
  if (action === 'close') {
    $('#editor')?.close();
    return;
  }
  if (action === 'check') {
    if (target) target.disabled = true;
    try { await triggerUpdateCheck(); } finally { if (target) target.disabled = false; }
    return;
  }
  if (action === 'download' && desktop?.downloadUpdate) {
    const res = await desktop.downloadUpdate();
    if (res?.state) {
      state.update = res.state;
      renderUpdateTrigger();
      paintUpdateDialog();
    } else if (res && !res.ok && res.error) {
      toast(res.error);
    }
    return;
  }
  if (action === 'cancel' && desktop?.cancelUpdateDownload) {
    await desktop.cancelUpdateDownload();
    return;
  }
  if (action === 'install' && desktop?.installUpdate) {
    const res = await desktop.installUpdate();
    if (res && !res.ok && res.error) toast(res.error);
    return;
  }
  if (action === 'skip' && desktop?.skipUpdateVersion) {
    const ver = state.update?.release?.latestVersion;
    if (ver) await desktop.skipUpdateVersion(ver);
    return;
  }
  if (action === 'unskip' && desktop?.skipUpdateVersion) {
    await desktop.skipUpdateVersion(null);
    return;
  }
  if (action === 'open-release') {
    if (desktop?.openUpdateReleasePage) {
      await desktop.openUpdateReleasePage();
    } else {
      const url = state.update?.release?.releaseUrl || state.update?.releaseUrl || 'https://github.com/lujian101/matt-deck/releases';
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}

async function loadDemoProject(button) {
  if (demoLoading) return;
  demoLoading = true;
  if (button) button.disabled = true;
  try {
    const result = await mutate('projects/demo', { locale: state.locale });
    await load();
    const projectId = result?.project?.id;
    if (projectId && state.projects.some(item => item.id === projectId)) {
      location.hash = href(projectId);
    }
    toast(t('onboarding.demoLoaded'));
  } catch (error) {
    toast(t('onboarding.demoFailed', { error: error.message }));
  } finally {
    demoLoading = false;
    if (button?.isConnected) button.disabled = false;
  }
}

// Re-entering the skills view reuses the last catalog younger than this
// window and force-refreshes older ones, so the missing-skills section never
// goes stale for long in a living page session.
const SKILLS_AUTO_REFRESH_MS = 5 * 60 * 1000;

function ensureSkillsCliStatus() {
  if (typeof desktop?.getSkillsCliStatus !== 'function') return;
  return desktop.getSkillsCliStatus().then(result => {
    if (!result) return;
    state.skillsCliStatus = { available: Boolean(result.available), npxPath: result.npxPath ?? null };
    if (result.activeJob && !state.skillsJob?.running) {
      state.skillsJob = { ...result.activeJob, expanded: false, stopping: false };
    }
    if (route()[0] === 'skills') paint();
  }).catch(() => {});
}

function handleSkillsCliEvent(event) {
  if (!event || !event.type) return;
  if (event.type === 'start') {
    state.skillsJob = {
      jobId: event.jobId,
      action: event.action,
      adopt: Boolean(event.adopt),
      skillIds: Array.isArray(event.skillIds) ? event.skillIds : [],
      command: event.command || '',
      running: true,
      stopping: false,
      expanded: Boolean(state.skillsJob?.expanded),
      logs: [],
      ok: null,
      cancelled: false,
      error: null,
    };
    if (route()[0] === 'skills') paint();
    return;
  }
  if (event.type === 'log') {
    if (!state.skillsJob || (event.jobId && state.skillsJob.jobId !== event.jobId)) return;
    const logs = Array.isArray(state.skillsJob.logs) ? state.skillsJob.logs : [];
    logs.push({ stream: event.stream || 'stdout', line: event.line ?? '', ts: event.ts ?? Date.now() });
    if (logs.length > 400) logs.splice(0, logs.length - 400);
    state.skillsJob.logs = logs;
    const pre = hasDom ? $('[data-skill-job-log]') : null;
    if (pre) {
      pre.textContent = logs.map(entry => entry.line).join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
    return;
  }
  if (event.type === 'done') {
    if (!state.skillsJob || (event.jobId && state.skillsJob.jobId !== event.jobId)) return;
    state.skillsJob = {
      ...state.skillsJob,
      running: false,
      stopping: false,
      ok: Boolean(event.ok),
      cancelled: Boolean(event.cancelled),
      error: event.error ?? null,
      expanded: event.ok ? state.skillsJob.expanded : true,
    };
    if (route()[0] === 'skills') paint();
  }
}

async function runSkillsCliAction({ action, skillIds, adopt = false } = {}) {
  if (!desktop?.runSkillsCli || state.skillsJob?.running) return;
  if (!Array.isArray(skillIds) || !skillIds.length) return;
  const result = await desktop.runSkillsCli({ action, skillIds, adopt });
  if (!result) return;
  if (result.ok) {
    let baselineUpdated = false;
    try {
      await mutate('skills/baseline', { ids: skillIds });
      baselineUpdated = true;
    } catch {}
    await ensureSkills({ force: true });
    toast(t(baselineUpdated ? 'skills.jobSuccessToast' : 'skills.jobSuccessNoBaselineToast', { count: skillIds.length }));
    return;
  }
  if (result.cancelled) {
    toast(t('skills.jobCancelledToast'));
    return;
  }
  if (!state.skillsJob || state.skillsJob.running) {
    state.skillsJob = {
      jobId: result.jobId || null,
      action,
      adopt: Boolean(adopt),
      skillIds,
      command: result.command || '',
      running: false,
      stopping: false,
      ok: false,
      cancelled: false,
      error: result.error || '',
      expanded: true,
      logs: state.skillsJob?.logs ?? [],
    };
  }
  toast(t('skills.jobFailedToast', { error: result.error || '' }));
  if (route()[0] === 'skills') paint();
}

function ensureSkills({ force = false } = {}) {
  if (force) { state.skills = null; state.skillsUpstream = null; state.skillError = null; }
  const fresh = Boolean(state.skills && state.skillsFetchedAt && Date.now() - state.skillsFetchedAt < SKILLS_AUTO_REFRESH_MS);
  if (!force && (fresh || state.skillLoading || (!state.skills && state.skillError))) return;
  ensureSkillsCliStatus();
  const hadCatalog = Boolean(state.skills);
  state.skillLoading = true;
  return api(hadCatalog ? '/api/skills?refresh=1' : '/api/skills')
    .then(result => {
      state.skills = result.skills;
      state.skillsUpstream = result.upstream ?? null;
      state.skillRoot = result.skillRoot ?? '';
      state.skillRootSource = result.skillRootSource ?? '';
      state.skillsIsStandardRoot = Boolean(result.isStandardGlobalRoot);
      state.skillsStandardRoot = result.standardGlobalRoot ?? '';
      state.skillsLockInfo = result.lockInfo ?? null;
      state.skillsFetchedAt = Date.now();
      state.skillError = null;
    })
    .catch(error => { if (!state.skills) state.skillError = error.message; })
    .finally(() => {
      state.skillLoading = false;
      paint();
    });
}

// Upstream frontmatter fetched on demand for missing skills; session-only,
// keyed by skill id, so re-renders keep already-fetched descriptions.
const skillUpstreamInfoCache = new Map();
const skillInfoLoading = new Set();

async function loadSkillUpstreamInfo(id) {
  if (skillUpstreamInfoCache.has(id) || skillInfoLoading.has(id)) return;
  skillInfoLoading.add(id);
  paint();
  try {
    const detail = await api('/api/skills/upstream-info?id=' + encodeURIComponent(id));
    skillUpstreamInfoCache.set(id, detail);
  } catch (error) {
    toast(t('skills.fetchUpstreamFailed', { error: error.message }));
  } finally {
    skillInfoLoading.delete(id);
    paint();
  }
}

async function recordSkillBaseline() {
  try {
    await mutate('skills/baseline', {});
    toast(t('skills.baselineSaved'));
    ensureSkills({ force: true });
  } catch (error) {
    toast(t('skills.baselineFailed', { error: error.message }));
  }
}

function openSkillRootForm() {
  const dialog = $('#editor');
  if (!dialog) return;
  const current = state.skillRootSource === 'configured' ? state.skillRoot : '';
  dialog.innerHTML = dialogTitle(t('skills.switchDialogTitle'), 'editor', t('skills.switchDialogDetail')) +
    '<form id="skill-root-form">' +
    '<label>' + esc(t('skills.folderPathLabel')) + '<input name="skillRoot" required placeholder="' + esc(state.skillRoot || 'C:/Users/you/.agents/skills') + '" value="' + esc(current) + '"></label>' +
    '<p class="form-error" role="alert"></p>' +
    '<div class="form-actions"><button type="button" class="button" data-dismiss="editor">' + esc(t('common.cancel')) + '</button><button class="button primary" type="submit">' + esc(t('skills.saveFolder')) + '</button></div>' +
    '</form>';
  dialog.showModal();
}

async function saveSkillRoot(value) {
  const result = await api('/api/settings/skill-root', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skillRoot: String(value ?? '') }),
  });
  state.skillRoot = result.skillRoot ?? '';
  state.skillRootSource = result.skillRootSource ?? '';
  state.skillPages = {};
  renderedDockKey = '';
  await ensureSkills({ force: true });
  if (state.skillError) throw new Error(t('skills.listRefreshFailed', { error: state.skillError }));
  return result;
}

async function switchSkillRoot() {
  if (typeof desktop?.pickSkillFolder === 'function') {
    const picked = await desktop.pickSkillFolder();
    if (!picked) return;
    try {
      await saveSkillRoot(picked);
      toast(t('skills.folderSwitched'));
    } catch (error) {
      toast(t('skills.switchFailed', { error: error.message }));
    }
    return;
  }
  openSkillRootForm();
}

const dialogTitle = (title,which,detail = '') => '<div class="dialog-title"><div><h2>' + esc(title) + '</h2>' +
  (detail ? '<p>' + esc(detail) + '</p>' : '') + '</div><button class="icon" data-dismiss="' + which + '" aria-label="' + esc(t('common.close')) + '">×</button></div>';

function jump(anchor,root) {
  try { [...root.querySelectorAll('[id]')].find(node => node.id === decodeURIComponent(anchor))?.scrollIntoView({block:'start'}); }
  catch {}
}

let dockToken = 0;
let renderedDockKey = '';
let lastGraphDockWidth = -1;
const dockWide = () => matchMedia(DOCK_WIDE_QUERY).matches;
const graphDockContext = () => {
  const [view] = route();
  return view === 'project' && state.mode === 'graph';
};

function currentDockKey() {
  const [, id, , detail] = route();
  // Locale participates in the render key so switching languages re-renders an
  // already-open dock detail instead of hitting the unchanged-route fast path.
  return detail ? state.locale + '|' + detail.type + '|' + (id || '') + '|' + detail.path : '';
}

function selectDetail(type, projectId, file, anchor = '') {
  if (!file) return;
  if (!projectId && type !== 'skill') return;
  const [view, id, featureId] = route();
  const detailSegment = encodeDetailSegment(type, file);
  if (!detailSegment) return;
  let hash;
  if (view === 'project' && type !== 'skill') {
    hash = '#project/' + enc(projectId) + '/' + (id === projectId ? enc(featureId || '') : '') + '/' + detailSegment;
  } else {
    const base = NAV_ITEMS.some(([page]) => page === view) ? view : 'overview';
    hash = '#' + base + '/' + enc(projectId || '') + '//' + detailSegment;
  }
  state.dockAnchor = anchor || '';
  if (location.hash === hash) {
    const body = $('#dock .dock-body');
    if (anchor && body) jump(anchor, body);
    state.dockAnchor = '';
    return;
  }
  location.hash = hash;
}

function selectDoc(projectId, file, anchor = '') {
  selectDetail('doc', projectId, file, anchor);
}

function clearDockSelection() {
  const [view, id, featureId] = route();
  state.dockAnchor = '';
  const hash = view === 'project'
    ? '#project/' + enc(id) + (featureId ? '/' + enc(featureId) : '')
    : '#' + view;
  if (location.hash === hash) renderDock();
  else location.hash = hash;
}

// The sidebar only consumes workspace width while it sits in the flex row; the
// narrow-screen drawer floats above the content, so it contributes nothing.
function measuredSidebarWidth() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return 0;
  const style = getComputedStyle(sidebar);
  if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') return 0;
  return sidebar.getBoundingClientRect().width;
}

// Viewport-derived ceiling for the panel right now: what the window can spare
// beside the measured sidebar while keeping the middle column readable.
function dockViewportLimit() {
  return dockWidthLimit(window.innerWidth, measuredSidebarWidth());
}

// On the graph page a rendered-width change reshapes the canvas; every width
// path funnels through this one width-change guard so refits coalesce.
function syncGraphDockFit(effectiveWidth) {
  if (!graphDockContext() || !dockWide()) return;
  if (lastGraphDockWidth !== -1 && effectiveWidth !== lastGraphDockWidth) scheduleGraphFit();
  lastGraphDockWidth = effectiveWidth;
}

// Render the panel at the stored width capped by what the viewport can hand
// out (readDockPrefs keeps the full 320-1100 storage range untouched, so
// narrowing the window narrows only the rendered panel and widening it brings
// the saved width back without the preference ever being overwritten).
function applyDockWidth(dockEl) {
  const effectiveWidth = clampDockWidth(state.dock.width, dockViewportLimit());
  dockEl.style.width = effectiveWidth + 'px';
  return effectiveWidth;
}

function syncDockOverlaySlot(slot, { projectId, issue, enabledMap, layers }) {
  if (!slot) return;
  const markup = dockInteractiveOverlaysMarkup({
    projectId,
    issue,
    overlayPrefs: enabledMap,
    overlayLayers: layers,
    canWriteOverlay: Boolean(desktop?.setOverlayMark),
  }) + dockOverlaySectionsMarkup({
    issue,
    overlayPrefs: enabledMap,
    overlayLayers: layers,
  });
  if (slot.innerHTML === markup) return;

  const dirtyNotes = new Map();
  for (const input of slot.querySelectorAll('[data-overlay-note]')) {
    if (input.dataset.overlayNoteDirty !== 'true') continue;
    const sec = input.closest('[data-overlay-interactive-layer]');
    dirtyNotes.set(input.dataset.overlayNote, {
      value: input.value,
      recordVersion: sec?.dataset.overlayRecordVersion ?? '',
    });
  }

  let focusInfo = null;
  const active = hasDom ? document.activeElement : null;
  if (active && slot.contains(active)) {
    if (active.dataset.overlayNote) {
      focusInfo = {
        selector: '[data-overlay-note="' + CSS.escape(active.dataset.overlayNote) + '"]',
        selStart: active.selectionStart,
        selEnd: active.selectionEnd,
      };
    } else if (active.dataset.overlayOption && active.dataset.overlayLayer) {
      focusInfo = {
        selector: '[data-overlay-option="' + CSS.escape(active.dataset.overlayOption) + '"][data-overlay-layer="' + CSS.escape(active.dataset.overlayLayer) + '"]',
      };
    } else if (active.dataset.overlayClear) {
      focusInfo = { selector: '[data-overlay-clear="' + CSS.escape(active.dataset.overlayClear) + '"]' };
    } else if (active.dataset.overlaySaveNote) {
      focusInfo = { selector: '[data-overlay-save-note="' + CSS.escape(active.dataset.overlaySaveNote) + '"]' };
    }
  }

  slot.innerHTML = markup;

  for (const [layerId, draft] of dirtyNotes) {
    const input = slot.querySelector('[data-overlay-note="' + CSS.escape(layerId) + '"]');
    if (!input || input.disabled) continue;
    const sec = input.closest('[data-overlay-interactive-layer]');
    if ((sec?.dataset.overlayRecordVersion ?? '') === draft.recordVersion) {
      input.value = draft.value;
      input.dataset.overlayNoteDirty = 'true';
    }
  }
  if (focusInfo?.selector) {
    const nextEl = slot.querySelector(focusInfo.selector);
    if (nextEl && !nextEl.disabled) {
      nextEl.focus({ preventScroll: true });
      if (typeof focusInfo.selStart === 'number' && typeof nextEl.setSelectionRange === 'function') {
        try { nextEl.setSelectionRange(focusInfo.selStart, focusInfo.selEnd ?? focusInfo.selStart); } catch { /* ignore */ }
      }
    }
  }
}

function renderDock() {
  const dockEl = $('#dock');
  if (!dockEl) return;
  const [, id, , detail] = route();
  const graphPage = graphDockContext();
  const collapsePref = graphPage ? state.dockGraphCollapsed : state.dock.collapsed;
  const collapsed = Boolean(detail) && collapsePref && dockWide();
  syncGraphSelection(detail);
  syncListSelection(detail);
  dockEl.classList.toggle('is-empty', !detail);
  dockEl.classList.toggle('has-selection', Boolean(detail));
  dockEl.classList.toggle('is-collapsed', collapsed);
  const effectiveWidth = !detail || collapsed ? 46 : clampDockWidth(state.dock.width, dockViewportLimit());
  if (graphPage && dockWide()) syncGraphDockFit(effectiveWidth);
  else lastGraphDockWidth = -1;
  if (!detail || collapsed) {
    dockToken++;
    renderedDockKey = '';
    dockEl.style.width = '';
    dockEl.innerHTML = detail ? dockCollapsedMarkup() : dockEmptyMarkup();
    return;
  }
  dockEl.style.width = effectiveWidth + 'px';
  if (detail.type === 'config') {
    renderConfigIntoDock(detail);
    return;
  }
  if (isRecordDetailType(detail.type)) {
    if (currentDockKey() === renderedDockKey && dockEl.querySelector('.dock-body')) {
      const project = state.projects.find(item => item.id === id);
      const found = findDockRecord(project, detail);
      const { enabledMap, layers } = resolveProjectOverlayContext(project, state);
      const slot = dockEl.querySelector('.dock-overlay-sections-slot');
      if (slot && detail.type === 'issue' && found?.record) {
        syncDockOverlaySlot(slot, { projectId: id, issue: found.record, enabledMap, layers });
      }
      return;
    }
    void loadRecordIntoDock(id, detail);
    return;
  }
  if (detail.type === 'skill') {
    renderSkillIntoDock(detail);
    return;
  }
  if (detail.type !== 'doc') {
    dockToken++;
    renderedDockKey = currentDockKey();
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: detail.type, title: detail.path }) +
      '<div class="dock-body">' + empty(t('dock.unsupportedDetail')) + '</div>';
    return;
  }
  if (currentDockKey() === renderedDockKey && dockEl.querySelector('.dock-body')) return;
  void loadDocIntoDock(id, detail);
}

function findDockRecord(project, detail) {
  if (!project) return null;
  if (detail.type === 'issue') {
    for (const feature of project.features ?? []) {
      const issue = (feature.issues ?? []).find(item => item.path === detail.path);
      if (issue) return { record: issue, feature };
    }
    return null;
  }
  if (detail.type === 'bug') {
    const record = (project.bugs ?? []).find(item => item.path === detail.path);
    return record ? { record } : null;
  }
  if (detail.type === 'inbox') {
    const record = (project.inbox ?? []).find(item => item.path === detail.path);
    return record ? { record } : null;
  }
  return null;
}

/**
 * Dock content of a config check selection: the report straight from the scan
 * record, or a notice when the project is unknown, unreachable or was scanned
 * without a report.
 */
function configDockMarkup({ project } = {}) {
  const badge = dockTypeBadge('config');
  const notice = !project
    ? t('dock.configMissingProject')
    : project.error || (project.configCheck ? '' : t('dock.configUnavailable'));
  if (notice) {
    return dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: project?.name || t('dock.configProjectNotFound') }) +
      '<div class="dock-body">' + empty(notice) + '</div>';
  }
  return dockResizeHandleMarkup() +
    dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: project.name }) +
    '<div class="dock-body">' + configCheckDetailMarkup({ project }) + '</div>';
}

/** Render the config check of the project named by the selection; no document request is involved. */
function renderConfigIntoDock(detail) {
  const dockEl = $('#dock');
  if (!dockEl) return;
  dockToken++;
  renderedDockKey = currentDockKey();
  dockEl.innerHTML = configDockMarkup({ project: state.projects.find(item => item.id === detail.path) });
}

async function loadRecordIntoDock(projectId, detail) {
  const dockEl = $('#dock');
  if (!dockEl) return;
  const token = ++dockToken;
  renderedDockKey = currentDockKey();
  const project = state.projects.find(item => item.id === projectId);
  const found = findDockRecord(project, detail);
  if (!project || !found) {
    const badge = dockTypeBadge(detail.type);
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: t('dock.entryNotFound') }) +
      '<div class="dock-body">' + empty(t('dock.entryMissing')) + '</div>';
    return;
  }
  const record = found.record;
  const title = detail.type === 'issue' ? record.name : record.title;
  const badge = dockTypeBadge(detail.type, record);
  dockEl.innerHTML = dockResizeHandleMarkup() +
    dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: t('dock.loadingSource') }) +
    '<div class="dock-body">' + empty(t('dock.loadingSource')) + '</div>';
  try {
    const result = await api('/api/doc?project=' + enc(projectId) + '&file=' + enc(detail.path));
    if (token !== dockToken) return;
    let body;
    if (detail.type === 'issue') {
      const blockerRecords = (record.blockerIds ?? []).map(blockerId => ({
        id: blockerId,
        record: (found.feature?.issues ?? []).find(item => item.id === blockerId) ?? null,
      }));
      const { enabledMap, layers } = resolveProjectOverlayContext(project, state);
      body = issueDetailMarkup({ projectId, issue: record, blockerRecords, siblings: found.feature?.issues ?? [], statuses, html: result.html, canAccept: Boolean(desktop?.acceptTicket), canWriteOverlay: Boolean(desktop?.setOverlayMark), overlayPrefs: enabledMap, overlayLayers: layers });
    } else if (detail.type === 'bug') {
      body = bugDetailMarkup({ bug: record, html: result.html });
    } else {
      body = inboxDetailMarkup({ item: record, html: result.html });
    }
    const change = detail.type === 'issue' ? ticketUnread.change(projectId, detail.path) : null;
    const stateLabel = snapshot => snapshot[3] ? t('common.awaitingAcceptanceShort') : snapshot[1] ? t('common.completed') : snapshot[2] ? t('common.cancelled') : (statuses[snapshot[0]] || snapshot[0] || t('common.unrecorded'));
    const changeNotice = change ? '<p class="ticket-change" role="status">' + esc(t('common.statusChanged', { from: stateLabel(change.from), to: stateLabel(change.to) })) + '</p>' : '';
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({
        typeLabel: badge.label, tone: badge.tone, title,
        file: result.file, relFile: normalizeRelPath(detail.path),
        checkProject: projectId, checkPath: detail.path,
      }) +
      '<div class="dock-body" data-preview-project="' + esc(projectId) + '">' + changeNotice + body + '</div>';
    if (change) {
      ticketUnread.acknowledge(projectId, detail.path);
      paint();
    }
    const bodyEl = dockEl.querySelector('.dock-body');
    if (bodyEl && state.dockAnchor) {
      jump(state.dockAnchor, bodyEl);
      state.dockAnchor = '';
    }
  } catch (error) {
    if (token !== dockToken) return;
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title }) +
      '<div class="dock-body">' + empty(error.message) + '</div>';
  }
}

function renderSkillIntoDock(detail) {
  const dockEl = $('#dock');
  if (!dockEl) return;
  dockToken++;
  // Skills arrive asynchronously; the readiness stamp re-renders the panel once
  // the catalog lands without disturbing an already-rendered detail.
  const stamp = state.skills ? 'ready' : state.skillError ? 'error' : 'pending';
  const key = currentDockKey() + '|' + stamp;
  if (key === renderedDockKey && dockEl.querySelector('.dock-body')) return;
  renderedDockKey = key;
  const installedSkill = (state.skills ?? []).find(item => item.file && item.file === detail.path);
  if (installedSkill) {
    const badge = dockTypeBadge('skill');
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: installedSkill.name, file: installedSkill.file }) +
      '<div class="dock-body">' + skillDocDetailMarkup({ skill: installedSkill }) + '</div>';
    return;
  }
  if (!state.skills && !state.skillError) {
    ensureSkills();
    const badge = dockTypeBadge('skill');
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: t('skills.loadingSkills') }) +
      '<div class="dock-body">' + empty(t('skills.loadingSkills')) + '</div>';
    return;
  }
  const coverage = computeCapabilityCoverage({
    projects: state.projects,
    skills: state.skills ?? [],
    handoffs: state.handoffs,
  });
  const node = coverage.byId.get(detail.path);
  const badge = dockTypeBadge('skill');
  if (!node) {
    const message = state.skillError
      ? t('skills.skillsLoadFailed', { error: state.skillError })
      : t('skills.skillNotFound');
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: state.skillError ? t('common.readFailed') : t('skills.notFound') }) +
      '<div class="dock-body">' + empty(message) + '</div>';
    return;
  }
  dockEl.innerHTML = dockResizeHandleMarkup() +
    dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: node.title }) +
    '<div class="dock-body">' + skillNodeDetailMarkup({ node }) + '</div>';
}

async function loadDocIntoDock(projectId, detail) {
  const dockEl = $('#dock');
  if (!dockEl) return;
  const token = ++dockToken;
  renderedDockKey = currentDockKey();
  const badge = dockTypeBadge('doc');
  dockEl.innerHTML = dockResizeHandleMarkup() +
    dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: t('dock.loadingSource') }) +
    '<div class="dock-body">' + empty(t('dock.loadingSource')) + '</div>';
  try {
    const result = await api('/api/doc?project=' + enc(projectId) + '&file=' + enc(detail.path));
    if (token !== dockToken) return;
    const relFile = projectId === 'handoff' ? '' : normalizeRelPath(detail.path);
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: result.title, file: result.file, relFile }) +
      '<div class="dock-body markdown" data-preview-project="' + esc(projectId) + '">' + docTocMarkup(result.toc) + result.html + '</div>';
    if (projectId === 'handoff' && handoffUnread.acknowledge(detail.path)) paint();
    const body = dockEl.querySelector('.dock-body');
    if (body && state.dockAnchor) {
      jump(state.dockAnchor, body);
      state.dockAnchor = '';
    }
  } catch (error) {
    if (token !== dockToken) return;
    dockEl.innerHTML = dockResizeHandleMarkup() +
      dockHeaderMarkup({ typeLabel: badge.label, tone: badge.tone, title: t('common.readFailed') }) +
      '<div class="dock-body">' + empty(error.message) + '</div>';
  }
}

// 表单控件按 name 生成的命名属性会遮蔽 form.id，身份判断必须读属性而非属性对象。
function isRegistrationForm(target) {
  return Boolean(target) && typeof target.getAttribute === 'function' && target.getAttribute('id') === 'registration';
}

// Forms styled by the shared `.dialog-form` rules; project registration keeps
// id="registration" because isRegistrationForm and saved selectors rely on it.
function registrationFormMarkup(kind, project, { isDesktop = false, defaultScanDirs = [] } = {}) {
  const browse = field => isDesktop ? '<button type="button" class="button browse" data-pick="' + field + '">' + esc(t('common.browse')) + '</button>' : '';
  const cancelButton = '<button type="button" class="button" data-dismiss="editor">' + esc(t('common.cancel')) + '</button>';

  // Project settings are deliberately separate from registration binding:
  // tracker roots, extra Markdown documents and directory-link grants live here.
  if (kind === 'project-settings' && project) {
    return '<form id="registration" class="dialog-form" data-endpoint="projects" data-form-mode="settings">' +
      '<input type="hidden" name="mode" value="edit">' +
      (project.id ? '<input type="hidden" name="id" value="' + esc(project.id) + '">' : '') +
      '<input type="hidden" name="root" value="' + esc(project.root) + '">' +
      '<input type="hidden" name="name" value="' + esc(project.name ?? '') + '">' +
      '<label>' + esc(t('form.trackerRoots')) + '<textarea name="trackerRoots" rows="3" placeholder="' + esc(t('form.trackerRootsPlaceholder')) + '">' + esc((project.trackerRoots ?? []).join('\n')) + '</textarea></label>' +
      '<label>' + esc(t('form.extraDocs')) + '<textarea name="documents" rows="3" placeholder="' + esc(t('form.extraDocsPlaceholder')) + '">' + esc((project.documents ?? []).join('\n')) + '</textarea></label>' +
      '<label>' + esc(t('form.allowedLinks')) + '<textarea name="allowedLinks" rows="2" placeholder="' + esc(t('form.allowedLinksPlaceholder')) + '">' + esc(allowedLinksList(project).join('\n')) + '</textarea></label>' +
      '<p class="hint">' + esc(t('form.allowedLinksHint')) + '</p>' +
      '<p class="form-error" role="alert"></p><div class="form-actions">' +
      cancelButton +
      '<button class="button primary" type="submit">' + esc(t('form.saveSettings')) + '</button></div></form>';
  }

  let fields;
  if (kind === 'project') {
    if (project) {
      // Registration edit only touches binding fields; omitted settings keys are
      // preserved by upsertProject (`input.<key> === undefined`).
      fields = '<label>' + esc(t('form.projectName')) + '<input name="name" placeholder="' + esc(t('form.projectNamePlaceholder')) + '" value="' + esc(project.name) + '"></label>' +
        '<label>' + esc(t('form.projectRoot')) + '<input name="root" readonly value="' + esc(project.root) + '"></label>';
    } else {
      const defaults = Array.isArray(defaultScanDirs) ? defaultScanDirs.filter(item => String(item ?? '').trim()) : [];
      fields = '<label>' + esc(t('form.projectName')) + '<input name="name" placeholder="' + esc(t('form.projectNamePlaceholder')) + '"></label>' +
        '<label>' + esc(t('form.projectRoot')) + '<span class="field-row"><input name="root" required placeholder="C:/Projects/my-project">' + browse('root') + '</span></label>' +
        '<label>' + esc(t('form.trackerRoots')) + '<textarea name="trackerRoots" rows="3" placeholder="' + esc(t('form.trackerRootsPlaceholder')) + '">' + esc(defaults.join('\n')) + '</textarea></label>' +
        (defaults.length ? '<p class="hint">' + esc(t('form.trackerRootsDefaultHint')) + '</p>' : '');
    }
  } else {
    fields = '<label>' + esc(t('handoff.pathLabel')) + '<span class="field-row"><input name="file" placeholder="C:/.../handoff.md" required>' + browse('file') + '</span></label>';
  }
  return '<form id="registration" class="dialog-form" data-endpoint="' + (kind === 'project' ? 'projects' : 'handoffs') + '">' +
    (project ? '<input type="hidden" name="mode" value="edit">' + (project.id ? '<input type="hidden" name="id" value="' + esc(project.id) + '">' : '') : '') +
    fields + '<p class="form-error" role="alert"></p><div class="form-actions">' +
    (project ? '<button class="link" type="button" data-remove="project" data-id="' + esc(project.id) + '">' + esc(t('common.removeRegistration')) + '</button>' : '') +
    cancelButton +
    '<button class="button primary" type="submit">' + esc(t('form.saveRegistration')) + '</button></div></form>';
}

function globalSettingsFormMarkup(defaultScanDirs = []) {
  const list = Array.isArray(defaultScanDirs) ? defaultScanDirs : [];
  return dialogTitle(t('globalSettings.title'), 'editor') +
    '<form id="global-settings-form" class="dialog-form" data-global-settings-form="true">' +
    '<label>' + esc(t('globalSettings.defaultScanDirs')) +
    '<textarea name="defaultScanDirs" rows="4" placeholder="' + esc(t('globalSettings.defaultScanDirsPlaceholder')) + '">' + esc(list.join('\n')) + '</textarea></label>' +
    '<p class="hint">' + esc(t('globalSettings.defaultScanDirsHint')) + '</p>' +
    '<p class="form-error" role="alert"></p>' +
    '<div class="form-actions">' +
    '<button type="button" class="button" data-dismiss="editor">' + esc(t('common.cancel')) + '</button>' +
    '<button type="submit" class="button primary">' + esc(t('globalSettings.save')) + '</button>' +
    '</div></form>';
}

function openGlobalSettingsForm() {
  const dialog = $('#editor');
  if (!dialog) return;
  dialog.innerHTML = globalSettingsFormMarkup(state.defaultScanDirs);
  dialog.showModal();
}

function buildRegistrationPayload(endpoint, entries) {
  const data = entries && typeof entries === 'object' ? entries : {};
  return { ...data };
}

/**
 * One directory link in normalized form, mirroring the server-side rule:
 * trimmed, backslashes slashed, trailing slashes dropped, POSIX-normalized
 * ('.' segments collapse, '..' pops the previous segment, a leading '..' is
 * kept for the backend to refuse). '' when nothing usable remains.
 */
function normalizeAllowedLinkValue(raw) {
  const trimmed = String(raw ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!trimmed) return '';
  const segments = [];
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..' && segments.length) { segments.pop(); continue; }
    segments.push(segment);
  }
  return segments.join('/');
}

// Directory links of a registration compare the way the file system compares
// paths: a Windows root (drive-letter form) folds case, anything else is exact.
const allowedLinkKeyFor = (root, value) =>
  (/^[A-Za-z]:[\\/]/.test(String(root ?? '')) ? value.toLowerCase() : value);

/**
 * The stored directory links of a registration as a string list, read
 * leniently like the backend does: arrays pass through, a hand-edited newline
 * string splits into lines, anything else yields an empty list.
 */
function allowedLinksList(project) {
  const stored = project?.allowedLinks;
  const list = Array.isArray(stored) ? stored : typeof stored === 'string' ? stored.split(/\r?\n/) : [];
  return list.filter(item => typeof item === 'string');
}

/**
 * The registration's allowed directory links with `mount` appended. Existing
 * entries keep their original spelling and order (duplicates collapse on the
 * normalized form), the new entry joins once, already normalized — so a click
 * on the config-check grant button never grows the list with variants like
 * `docs/` or `Docs` on Windows.
 */
function mergeAllowedLinks(project, mount) {
  const existing = allowedLinksList(project).filter(item => item.trim());
  const keyOf = value => allowedLinkKeyFor(project?.root, normalizeAllowedLinkValue(value) || value.trim());
  const seen = new Set(existing.map(keyOf));
  const merged = [...existing];
  const normalized = normalizeAllowedLinkValue(mount);
  if (normalized && !seen.has(allowedLinkKeyFor(project?.root, normalized))) merged.push(normalized);
  return merged;
}

/**
 * Edit payload for one-click authorization of a directory link: every original
 * registration field is carried over (`documents`/`trackerRoots` default to
 * empty like the form does), retired per-project `dirs` mappings are never
 * sent back, and `allowedLinks` is the existing list plus the granted mount,
 * deduplicated.
 */
function buildAuthorizeLinkPayload(project, mount) {
  if (!project || typeof project.id !== 'string' || !project.id) return null;
  return {
    id: project.id,
    edit: true,
    root: project.root,
    name: project.name ?? '',
    documents: Array.isArray(project.documents) ? project.documents : [],
    trackerRoots: Array.isArray(project.trackerRoots) ? project.trackerRoots : [],
    allowedLinks: mergeAllowedLinks(project, mount),
  };
}

function openForm(kind,project) {
  if (kind === 'project-settings' && !project) return;
  const dialog = $('#editor');
  const title = kind === 'project-settings'
    ? t('form.projectSettingsTitle')
    : (project ? t('form.manageProjectTitle') : kind === 'project' ? t('form.registerProjectTitle') : t('form.registerHandoffTitle'));
  const detail = kind === 'project-settings'
    ? (project.name ? project.name + ' · ' + project.root : project.root)
    : (kind === 'project' && project ? t('form.manageProjectDetail') : '');
  dialog.innerHTML = dialogTitle(title, 'editor', detail) +
    registrationFormMarkup(kind, project, { isDesktop: Boolean(desktop), defaultScanDirs: state.defaultScanDirs });
  dialog.showModal();
}

function buildCheckPrompt(project, filePath) {
  if (!project || !filePath) return '';
  const issue = allIssues(project).find(item => item.path === filePath);
  if (issue) {
    return t('form.checkIssue', {
      project: project.name,
      name: issue.name,
      root: project.root,
      path: issue.path,
      status: issue.status || t('common.unrecorded'),
      blockers: issue.blockers || t('form.unlisted'),
    });
  }
  const bug = (project.bugs ?? []).find(item => item.path === filePath);
  if (bug) {
    return t('form.checkBug', {
      project: project.name,
      name: bug.title,
      root: project.root,
      path: bug.path,
      status: bug.status || t('common.unrecorded'),
    });
  }
  const inboxItem = (project.inbox ?? []).find(item => item.path === filePath);
  if (inboxItem) {
    return t('form.checkInbox', {
      project: project.name,
      name: inboxItem.title,
      root: project.root,
      path: inboxItem.path,
    });
  }
  return '';
}

function bindNavigationMenu(sidebar, button, narrow, redraw) {
  let wideExpanded = true;
  let drawerOpen = false;

  function sync() {
    const expanded = narrow.matches ? drawerOpen : wideExpanded;
    const label = expanded ? t('nav.collapseSidebar') : t('nav.expandSidebar');
    button.setAttribute('aria-expanded', String(expanded));
    button.setAttribute('aria-label', label);
    button.title = label;
    if (!expanded && sidebar.contains(sidebar.ownerDocument.activeElement)) {
      button.focus({ preventScroll: true });
    }
    sidebar.inert = !expanded;
    sidebar.hidden = !narrow.matches && !expanded;
    sidebar.classList.toggle('open', narrow.matches && drawerOpen);
  }

  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    sync();
  }

  button.addEventListener('click', () => {
    if (narrow.matches) {
      drawerOpen = !drawerOpen;
      sync();
      if (drawerOpen) sidebar.querySelector('a')?.focus({ preventScroll: true });
    } else {
      wideExpanded = !wideExpanded;
      sync();
      redraw();
    }
  });
  sidebar.addEventListener('click', event => {
    if (event.target.closest('a')) closeDrawer();
  });
  narrow.addEventListener('change', () => {
    drawerOpen = false;
    sync();
  });
  sync();
  return closeDrawer;
}

function ensureSearchDialogShell() {
  const dialog = $('#search-dialog');
  if (!dialog) return dialog;
  if (dialog.dataset.ready) {
    const title = dialog.querySelector('.dialog-title h2');
    const detail = dialog.querySelector('.dialog-title p');
    const closeBtn = dialog.querySelector('[data-dismiss="search-dialog"]');
    const input = dialog.querySelector('#search-input');
    if (title) title.textContent = t('search.title');
    if (detail) detail.textContent = t('search.subtitle');
    if (closeBtn) closeBtn.setAttribute('aria-label', t('common.close'));
    if (input) {
      input.setAttribute('placeholder', t('search.placeholder'));
      input.setAttribute('aria-label', t('search.inputAria'));
    }
    return dialog;
  }
  dialog.innerHTML = '<div class="search-shell">' +
    dialogTitle(t('search.title'), 'search-dialog', t('search.subtitle')) +
    '<div class="search-input-wrap">' +
    '<span class="search-input-icon" aria-hidden="true">⌕</span>' +
    '<input id="search-input" type="search" autocomplete="off" spellcheck="false" placeholder="' + esc(t('search.placeholder')) + '" aria-label="' + esc(t('search.inputAria')) + '" aria-controls="search-results">' +
    '<kbd class="search-esc">Esc</kbd>' +
    '</div>' +
    '<div id="search-results" class="search-results"></div>' +
    '</div>';
  dialog.dataset.ready = 'true';
  return dialog;
}

function updateSearchResults() {
  const resultsEl = $('#search-results');
  const input = $('#search-input');
  if (!resultsEl) return;
  const results = searchCatalog(state.searchIndex, state.searchQuery);
  state.searchResults = results;
  state.searchActiveIndex = results.length
    ? Math.max(0, Math.min(state.searchActiveIndex, results.length - 1))
    : -1;
  resultsEl.innerHTML = renderSearchResults({
    query: state.searchQuery,
    results,
    activeIndex: state.searchActiveIndex,
    indexCount: state.searchIndex.length,
    projectCount: state.projects.length,
  });
  if (input) {
    if (state.searchActiveIndex >= 0) input.setAttribute('aria-activedescendant', 'search-option-' + state.searchActiveIndex);
    else input.removeAttribute('aria-activedescendant');
  }
}

function syncSearchActiveOption() {
  const resultsEl = $('#search-results');
  const input = $('#search-input');
  if (!resultsEl) return;
  for (const option of resultsEl.querySelectorAll('[data-search-index]')) {
    const isActive = Number(option.dataset.searchIndex) === state.searchActiveIndex;
    option.classList.toggle('is-active', isActive);
    option.setAttribute('aria-selected', String(isActive));
    if (isActive) option.scrollIntoView({ block: 'nearest' });
  }
  if (input) {
    if (state.searchActiveIndex >= 0) input.setAttribute('aria-activedescendant', 'search-option-' + state.searchActiveIndex);
    else input.removeAttribute('aria-activedescendant');
  }
}

function openSearchDialog() {
  const dialog = ensureSearchDialogShell();
  if (!dialog) return;
  state.searchQuery = '';
  state.searchActiveIndex = 0;
  const input = $('#search-input');
  if (input) input.value = '';
  updateSearchResults();
  if (!dialog.open) {
    state.searchReturnFocus = document.activeElement;
    dialog.showModal();
  }
  input?.focus();
}

/**
 * Scroll the list entry backing the current selection into view once a search
 * result has just re-routed the page. Ordinary list clicks keep their scroll.
 */
function revealSelectedEntry() {
  if (!state.revealSelected) return;
  state.revealSelected = false;
  main?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
}

/**
 * Land a search result in the docked panel: close the dialog, pre-set the
 * target tab (and decision project filter) so `projectPage` keeps it after the
 * hash change, then navigate. The hash carries the detail segments, so the
 * panel renders the entry and `syncListSelection` highlights its list row.
 */
async function selectSearchResult(index) {
  const item = state.searchResults[index];
  if (!item) return;
  $('#search-dialog')?.close();
  closeNavigationDrawer();
  const target = resolveSearchTarget(item, state.projects);
  if (!target) return;
  if (target.decisionFilter) state.decisionFilter = target.decisionFilter;
  if (target.mode) {
    state.mode = target.mode;
    if (target.mode === 'tickets') {
      state.issueFilter = 'all';
      state.issueQuery = '';
      const input = $('#issue-filter');
      if (input) input.value = '';
      for (const chip of main.querySelectorAll('[data-issue-filter]')) chip.setAttribute('aria-pressed', String(chip.dataset.issueFilter === 'all'));
      applyIssueFilter();
    } else if (target.mode === 'docs') {
      state.docTreeQuery = '';
      if (target.detail?.path) expandDocAncestors(state.docTreeExpanded, item.projectId, target.detail.path);
      const filterEl = $('#doc-tree-filter');
      if (filterEl && filterEl.value !== '') filterEl.value = '';
      refreshDocTreeInPlace(item.projectId);
    }
  }
  if (target.featureKey) state.feature = target.featureKey;
  state.revealSelected = Boolean(target.detail);
  if (location.hash === target.hash) {
    paint();
    revealSelectedEntry();
  } else {
    location.hash = target.hash;
  }
}

const closeNavigationDrawer = hasDom
  ? bindNavigationMenu($('#sidebar'), $('#menu'), matchMedia('(max-width: 880px)'), draw)
  : null;

async function submitOverlayMark(payload, { feedbackEl = null, triggerEl = null, noteInput = null } = {}) {
  if (!desktop?.setOverlayMark) return { ok: false, code: 'readOnly' };
  if (feedbackEl) {
    feedbackEl.hidden = true;
    feedbackEl.innerHTML = '';
  }
  if (triggerEl) triggerEl.disabled = true;
  refresher.invalidate();
  try {
    const result = await desktop.setOverlayMark(payload);
    if (result?.ok) {
      if (noteInput) delete noteInput.dataset.overlayNoteDirty;
      await refreshAfterAcceptance();
      return result;
    }
    if (result?.code === 'conflict') {
      const msg = result.error || t('desktop.overlay.conflict');
      if (feedbackEl) {
        feedbackEl.hidden = false;
        feedbackEl.innerHTML = '<span class="overlay-tone-warn">' + esc(msg) + '</span> ' +
          '<button type="button" class="button" data-overlay-refresh="true">' + esc(t('overlays.interactive.refreshNow')) + '</button>';
      }
      toast(msg);
      return result;
    }
    const msg = result?.error || t('overlays.interactive.saveFailed');
    if (feedbackEl) {
      feedbackEl.hidden = false;
      feedbackEl.innerHTML = '<span class="overlay-tone-danger">' + esc(msg) + '</span>';
    }
    toast(msg);
    return result;
  } catch (error) {
    const msg = error?.message || t('overlays.interactive.saveFailed');
    if (feedbackEl) {
      feedbackEl.hidden = false;
      feedbackEl.innerHTML = '<span class="overlay-tone-danger">' + esc(msg) + '</span>';
    }
    toast(msg);
    return { ok: false, error: msg };
  } finally {
    if (triggerEl) triggerEl.disabled = false;
  }
}

if (hasDom) {
  document.addEventListener('input', event => {
    const noteEl = event.target?.closest?.('[data-overlay-note]');
    if (noteEl) noteEl.dataset.overlayNoteDirty = 'true';
  });
  document.addEventListener('click',async event => {
    if (state.overlayMenuOpen && !event.target.closest?.('[data-overlay-menu-wrap]')) {
      state.overlayMenuOpen = false;
      const pop = $('#overlay-menu-popover');
      if (pop) pop.hidden = true;
      $('[data-overlay-menu-toggle]')?.setAttribute('aria-expanded', 'false');
    }
    const target = event.target.closest('[data-accept-ticket],[data-save-human-acceptance],[data-confirm-accept-action],[data-cancel-accept-action],[data-overlay-option],[data-overlay-clear],[data-overlay-save-note],[data-overlay-refresh],[data-authorize-link],[data-doc],[data-anchor],[data-copy],[data-dismiss],[data-open-update],[data-update-action],[data-add],[data-demo-project],[data-manage],[data-remove],[data-delete-handoff],[data-handoff-refresh],[data-check],[data-mode],[data-skills-tab],[data-skills-refresh],[data-skills-baseline],[data-skill-root-switch],[data-skill-root-reset],[data-skill-root-standard],[data-skill-cli-run],[data-skill-cli-update-all],[data-skill-cli-cancel],[data-skill-job-toggle],[data-skill-job-dismiss],[data-skill-open-terminal],[data-skill-upstream-info],[data-skill-page],[data-capability-filter],[data-capability-node],[data-skill-select],[data-scroll],[data-toggle],[data-actionable-toggle],[data-waiting-toggle],[data-checking-toggle],[data-human-toggle],[data-issue-filter],[data-overlay-menu-toggle],[data-overlay-layer-toggle],[data-overlay-layer-move],[data-overlay-custom-guide],[data-overlay-migration-preview],[data-overlay-migration-export],[data-glossary-category],[data-glossary-file],[data-knowledge-source],[data-knowledge-type],[data-knowledge-lifecycle],[data-knowledge-retry],[data-doc-tree-expand],[data-doc-tree-retry],[data-search-open],[data-search-index],[data-pick],[data-config-check],[data-dock-back],[data-dock-clear],[data-dock-collapse],[data-dock-expand],[data-dock-open],[data-dock-reveal],[data-copy-code],[data-project-settings],[data-global-settings]');
    if (!target) return;
    const data = target.dataset;
    if (data.acceptTicket !== undefined) {
      event.preventDefault();
      if (acceptingTicket || !desktop?.acceptTicket) return;
      const action = ['reject', 'wontfix', 'reopen'].includes(data.acceptAction) ? data.acceptAction : 'accept';
      const [, projectId, , detail] = route();
      const project = state.projects.find(item => item.id === projectId);
      const record = detail?.type === 'issue' ? findDockRecord(project, detail)?.record : null;
      if (!record?.sourceRevision) return;
      // 打回与标为不实施先展开内联确认条收集原因，不立即写回；通过与重新打开点击即提交。
      if (action === 'reject' || action === 'wontfix') {
        if (!record.complete && !record.cancelled) openAcceptConfirm(action);
        return;
      }
      const gate = action === 'reopen' ? (record.complete || record.cancelled) : record.acceptance;
      if (!gate) return;
      await submitAcceptTicket({ projectId, detail, record, action, button: target });
    } else if (data.confirmAcceptAction !== undefined) {
      event.preventDefault();
      if (acceptingTicket || !desktop?.acceptTicket) return;
      const bar = target.closest('.dock-action-confirm');
      const action = bar?.dataset.pendingAction;
      if (!bar || !['reject', 'wontfix'].includes(action)) return;
      const [, projectId, , detail] = route();
      const project = state.projects.find(item => item.id === projectId);
      const record = detail?.type === 'issue' ? findDockRecord(project, detail)?.record : null;
      if (!record?.sourceRevision || record.complete || record.cancelled) return;
      if (action === 'reject' && !record.acceptance) return;
      const note = bar.querySelector('[data-action-note]')?.value ?? '';
      await submitAcceptTicket({ projectId, detail, record, action, note, button: target });
    } else if (data.cancelAcceptAction !== undefined) {
      event.preventDefault();
      closeAcceptConfirm();
    } else if (data.saveHumanAcceptance !== undefined) {
      event.preventDefault();
      if (acceptingTicket || !desktop?.setHumanAcceptance) return;
      const editor = target.closest('.dock-acceptance-editor');
      if (!editor) return;
      const toggle = editor.querySelector('[data-human-acceptance-toggle]');
      if (!toggle) return;
      const [, projectId, , detail] = route();
      const project = state.projects.find(item => item.id === projectId);
      const record = detail?.type === 'issue' ? findDockRecord(project, detail)?.record : null;
      if (!record?.sourceRevision || record.complete || record.cancelled) return;
      const note = String(editor.querySelector('[data-human-acceptance-note]')?.value ?? '');
      acceptingTicket = true;
      target.disabled = true;
      refresher.invalidate();
      try {
        const result = await desktop.setHumanAcceptance({ projectId, path: detail.path, sourceRevision: record.sourceRevision, required: Boolean(toggle.checked), note });
        toast(result?.ok
          ? (toggle.checked ? t('acceptance.humanRequiredSet') : t('acceptance.autoAcceptanceSet'))
          : (result?.error || t('acceptance.settingsSaveFailed')));
      } catch (error) {
        toast(error.message || t('acceptance.settingsSaveFailed'));
      } finally {
        acceptingTicket = false;
        target.disabled = false;
        editor.dataset.dirty = 'false';
        await refreshAfterAcceptance();
      }
    } else if (data.overlayOption !== undefined || data.overlayClear !== undefined || data.overlaySaveNote !== undefined) {
      event.preventDefault();
      if (!desktop?.setOverlayMark) return;
      const section = target.closest('[data-overlay-interactive-layer]');
      if (!section) return;
      const layerId = section.dataset.overlayInteractiveLayer;
      const projectId = section.dataset.overlayProject;
      const ticketPath = section.dataset.overlayTicket;
      const selectionMode = section.dataset.overlaySelection;
      const seenRecordVersion = section.dataset.overlayRecordVersion || null;
      const currentSelected = (section.dataset.overlaySelected || '').split(',').filter(Boolean);
      const noteInput = section.querySelector('[data-overlay-note]');
      const currentNote = noteInput ? String(noteInput.value ?? '') : '';
      const project = state.projects.find(item => item.id === projectId);
      const declaredOptions = project?.overlayLayers?.find(layer => layer?.id === layerId)?.interactive?.options ?? [];
      const declaredIds = new Set(declaredOptions.map(opt => opt.id));

      let nextSelected = currentSelected;
      let nextNote = currentNote;
      if (data.overlayClear !== undefined) {
        nextSelected = [];
        nextNote = '';
      } else if (data.overlayOption !== undefined) {
        const optId = data.overlayOption;
        if (selectionMode === 'single') {
          nextSelected = currentSelected.length === 1 && currentSelected[0] === optId ? [] : [optId];
          if (!nextSelected.length) nextNote = '';
        } else {
          const baseSet = new Set(declaredIds.size ? currentSelected.filter(id => declaredIds.has(id)) : currentSelected);
          if (baseSet.has(optId)) baseSet.delete(optId);
          else baseSet.add(optId);
          nextSelected = declaredOptions.length
            ? declaredOptions.map(opt => opt.id).filter(id => baseSet.has(id))
              .concat(currentSelected.filter(id => !declaredIds.has(id)))
            : [...baseSet];
          if (!nextSelected.length) nextNote = '';
        }
      }

      const feedbackEl = section.querySelector('[data-overlay-feedback]');
      await submitOverlayMark({
        projectId,
        layerId,
        ticketPath,
        seenRecordVersion,
        selected: nextSelected,
        note: nextNote,
      }, { feedbackEl, triggerEl: target, noteInput });
    } else if (data.overlayRefresh !== undefined) {
      event.preventDefault();
      await refreshAfterAcceptance();
    } else if (data.searchOpen) {
      closeNavigationDrawer();
      openSearchDialog();
    } else if (data.searchIndex !== undefined) {
      event.preventDefault();
      await selectSearchResult(Number(data.searchIndex));
    } else if (data.dockBack || data.dockClear) {
      event.preventDefault();
      clearDockSelection();
    } else if (data.dockCollapse) {
      if (graphDockContext()) {
        state.dockGraphCollapsed = true;
        writeGraphCollapsed(localStorage, true);
      } else {
        state.dock.collapsed = true;
        writeDockPrefs(localStorage, { collapsed: true });
      }
      renderDock();
    } else if (data.dockExpand) {
      if (graphDockContext()) {
        state.dockGraphCollapsed = false;
        writeGraphCollapsed(localStorage, false);
      } else {
        state.dock.collapsed = false;
        writeDockPrefs(localStorage, { collapsed: false });
      }
      renderDock();
    } else if (data.dockOpen) {
      if (desktop?.openFile) {
        const result = await desktop.openFile(data.dockOpen);
        if (result && !result.ok) toast(result.error || t('common.openFileFailed'));
      } else {
        await copy(data.dockOpen);
      }
    } else if (data.dockReveal) {
      // Reveal the open document in the system file manager (desktop only);
      // in the browser the path falls back to the clipboard like "open original".
      if (desktop?.revealFile) {
        const result = await desktop.revealFile(data.dockReveal);
        if (result && !result.ok) toast(result.error || t('common.revealFileFailed'));
      } else {
        await copy(data.dockReveal);
      }
    } else if (data.configCheck !== undefined) {
      event.preventDefault();
      selectDetail('config', data.configCheck, data.configCheck);
    } else if (data.authorizeLink !== undefined) {
      // One-click grant of a blocked directory link: carry the whole
      // registration over (never solidifying resolvedDirs), then reload the
      // deck so this config check re-renders with the mount authorized.
      event.preventDefault();
      event.stopPropagation();
      if (target.disabled || !data.authorizeLink) return;
      const project = state.projects.find(item => item.id === (data.project || route()[1]));
      if (!project) { toast(t('dock.configMissingProject')); return; }
      const payload = buildAuthorizeLinkPayload(project, data.authorizeLink);
      if (!payload) return;
      target.disabled = true;
      try {
        await mutate('projects', payload);
        toast(t('form.registrationSaved'));
        await refreshAfterAuthorizeLink();
      } catch (error) {
        toast(error.message || t('common.temporarilyUnavailable'));
      } finally {
        target.disabled = false;
      }
    } else if (data.doc) {
      event.preventDefault();
      const detailType = DETAIL_TYPES.includes(data.detailType) ? data.detailType : 'doc';
      selectDetail(detailType, data.project || target.closest('[data-preview-project]')?.dataset.previewProject, data.doc, data.anchor || '');
    } else if (data.anchor) {
      event.preventDefault();
      jump(data.anchor, target.closest('.markdown') || target.closest('#dock') || main);
    } else if (data.copyCode !== undefined) {
      event.preventDefault();
      const code = target.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
      await copy(code);
    } else if (data.copy) await copy(data.copy);
    else if (data.pick) {
      const form = target.closest('form');
      const errorEl = form?.querySelector('.form-error');
      const value = data.pick === 'root' ? await desktop?.pickFolder() : await desktop?.pickMarkdownFile();
      const input = form?.querySelector('[name="' + (data.pick === 'root' ? 'root' : 'file') + '"]');
      if (value && input) {
        input.value = value;
        if (errorEl) errorEl.textContent = '';
      }
    }
    else if (data.dismiss) $('#' + data.dismiss).close();
    else if (data.globalSettings !== undefined) {
      event.preventDefault();
      openGlobalSettingsForm();
    }
    else if (data.openUpdate !== undefined) {
      event.preventDefault();
      await openUpdateDialog({ autoCheck: false });
    }
    else if (data.updateAction) {
      event.preventDefault();
      await handleUpdateAction(data.updateAction, target);
    }
    else if (data.add) { closeNavigationDrawer(); openForm(data.add); }
    else if (data.demoProject !== undefined) { event.preventDefault(); await loadDemoProject(target); }
    else if (data.manage) openForm('project',state.projects.find(item => item.id === data.manage));
    else if (data.projectSettings) openForm('project-settings',state.projects.find(item => item.id === data.projectSettings));
    else if (data.actionableToggle !== undefined) {
      state.actionableOpen = !state.actionableOpen;
      paint();
      document.querySelector('[data-actionable-toggle]')?.focus({preventScroll:true});
    } else if (data.waitingToggle !== undefined) {
      state.waitingOpen = !state.waitingOpen;
      paint();
      document.querySelector('[data-waiting-toggle]')?.focus({preventScroll:true});
    } else if (data.checkingToggle !== undefined) {
      state.checkingOpen = !state.checkingOpen;
      paint();
      document.querySelector('[data-checking-toggle]')?.focus({preventScroll:true});
    } else if (data.humanToggle !== undefined) {
      state.humanOpen = !state.humanOpen;
      paint();
      document.querySelector('[data-human-toggle]')?.focus({preventScroll:true});
    } else if (data.overlayMenuToggle !== undefined) {
      state.overlayMenuOpen = !state.overlayMenuOpen;
      const pop = $('#overlay-menu-popover');
      if (pop) pop.hidden = !state.overlayMenuOpen;
      target.setAttribute('aria-expanded', String(state.overlayMenuOpen));
      if (state.overlayMenuOpen) {
        (pop?.querySelector('[data-overlay-layer-toggle]') ?? pop?.querySelector('[data-overlay-custom-guide]'))?.focus({ preventScroll: true });
      }
    } else if (data.overlayLayerToggle) {
      const layerId = data.overlayLayerToggle;
      if (overlayRefreshing) return;
      const [, projectId] = route();
      const project = state.projects.find(item => item.id === projectId);
      const { enabledMap, order, layers } = resolveProjectOverlayContext(project, state);
      const nextEnabled = !isOverlayLayerEnabled(layerId, enabledMap, layers);
      const menuScrollTop = $('#overlay-menu-popover .overlay-menu-list')?.scrollTop ?? 0;
      const saveProjectEnabled = enabled => {
        if (projectId) {
          const prev = state.projectOverlayPrefs[projectId] ?? { enabled: {}, order: [] };
          state.projectOverlayPrefs = {
            ...state.projectOverlayPrefs,
            [projectId]: {
              enabled: { ...prev.enabled, [layerId]: enabled },
              order: prev.order ?? order,
            },
          };
          writeProjectOverlayPrefs(localStorage, state.projectOverlayPrefs);
        } else {
          state.overlayPrefs = { ...state.overlayPrefs, [layerId]: enabled };
          writeOverlayPrefs(localStorage, state.overlayPrefs);
        }
      };
      if (layerId === 'assessment' && nextEnabled) {
        overlayRefreshing = true;
        target.disabled = true;
        try { await reopenOverlayLayer(layerId, projectId); }
        catch {
          saveProjectEnabled(false);
          paint();
          toast(t('common.temporarilyUnavailable'));
        }
        finally { overlayRefreshing = false; }
      } else {
        saveProjectEnabled(nextEnabled);
        paint();
      }
      const nextList = $('#overlay-menu-popover .overlay-menu-list');
      if (nextList) nextList.scrollTop = menuScrollTop;
      const nextBtn = document.querySelector('[data-overlay-layer-toggle="' + CSS.escape(layerId) + '"]');
      nextBtn?.focus({ preventScroll: true });
      nextBtn?.scrollIntoView?.({ block: 'nearest' });
    } else if (data.overlayLayerMove) {
      const layerId = data.overlayLayerMove;
      const dir = data.overlayMoveDir;
      const [, projectId] = route();
      const project = state.projects.find(item => item.id === projectId);
      if (!project || !projectId) return;
      const { order, layers } = resolveProjectOverlayContext(project, state);
      const prev = state.projectOverlayPrefs[projectId] ?? { enabled: {}, order: [] };
      const nextOrder = moveOverlayLayer(layers, order, layerId, dir);
      const menuScrollTop = $('#overlay-menu-popover .overlay-menu-list')?.scrollTop ?? 0;
      state.projectOverlayPrefs = {
        ...state.projectOverlayPrefs,
        [projectId]: {
          enabled: { ...prev.enabled },
          order: nextOrder,
        },
      };
      writeProjectOverlayPrefs(localStorage, state.projectOverlayPrefs);
      paint();
      const nextList = $('#overlay-menu-popover .overlay-menu-list');
      if (nextList) nextList.scrollTop = menuScrollTop;
      const sameBtn = document.querySelector('[data-overlay-layer-move="' + CSS.escape(layerId) + '"][data-overlay-move-dir="' + CSS.escape(dir) + '"]');
      const altDir = dir === 'up' ? 'down' : 'up';
      const altBtn = document.querySelector('[data-overlay-layer-move="' + CSS.escape(layerId) + '"][data-overlay-move-dir="' + CSS.escape(altDir) + '"]');
      const fallbackToggle = document.querySelector('[data-overlay-layer-toggle="' + CSS.escape(layerId) + '"]');
      const focusTarget = (sameBtn && !sameBtn.disabled) ? sameBtn : (altBtn && !altBtn.disabled) ? altBtn : fallbackToggle;
      focusTarget?.focus({ preventScroll: true });
      focusTarget?.scrollIntoView?.({ block: 'nearest' });
    } else if (data.overlayCustomGuide !== undefined) {
      state.overlayMenuOpen = false;
      const pop = $('#overlay-menu-popover');
      if (pop) pop.hidden = true;
      $('[data-overlay-menu-toggle]')?.setAttribute('aria-expanded', 'false');
      const [, projectId] = route();
      const project = state.projects.find(item => item.id === projectId) ?? null;
      const diagnostics = (project?.overlayDiagnostics ?? []).filter(item => item?.layerId !== 'assessment');
      const dialog = $('#editor');
      state.overlayMigrationPreview = null;
      state.overlayMigrationNotice = null;
      dialog.innerHTML = customOverlayGuideDialogMarkup({
        project,
        diagnostics,
        locale: state.locale,
        desktopCapable: Boolean(desktop?.previewLegacyOverlayMigration),
      });
      dialog.showModal();
    } else if (data.overlayMigrationPreview !== undefined) {
      if (!desktop?.previewLegacyOverlayMigration) return;
      const [, projectId] = route();
      const project = state.projects.find(item => item.id === projectId) ?? null;
      if (!project) return;
      target.disabled = true;
      const preview = await desktop.previewLegacyOverlayMigration({ projectId: project.id });
      const diagnostics = (project?.overlayDiagnostics ?? []).filter(item => item?.layerId !== 'assessment');
      state.overlayMigrationPreview = preview?.ok ? preview : null;
      state.overlayMigrationNotice = preview?.ok
        ? null
        : { tone: 'danger', text: preview?.error || t('overlays.guide.migrationExportFailed', { error: '' }) };
      const dialog = $('#editor');
      if (dialog?.open) {
        dialog.innerHTML = customOverlayGuideDialogMarkup({
          project,
          diagnostics,
          locale: state.locale,
          desktopCapable: true,
          migrationPreview: state.overlayMigrationPreview,
          migrationNotice: state.overlayMigrationNotice,
        });
      }
    } else if (data.overlayMigrationExport !== undefined) {
      if (!desktop?.exportLegacyOverlayMigration) return;
      const [, projectId] = route();
      const project = state.projects.find(item => item.id === projectId) ?? null;
      if (!project) return;
      target.disabled = true;
      const res = await desktop.exportLegacyOverlayMigration({ projectId: project.id });
      if (!res?.canceled) {
        const diagnostics = (project?.overlayDiagnostics ?? []).filter(item => item?.layerId !== 'assessment');
        if (res?.ok) {
          state.overlayMigrationNotice = {
            tone: 'info',
            text: t('overlays.guide.migrationExportedNotice', {
              written: res.written?.length ?? 0,
              dir: res.exportDir ?? '',
              unchanged: res.unchanged?.length ?? 0,
              conflicts: res.skippedConflicts?.length ?? 0,
            }),
          };
        } else if (res?.code === 'protectedTarget') {
          state.overlayMigrationNotice = {
            tone: 'warn',
            text: t('overlays.guide.migrationExportProtected'),
          };
        } else {
          state.overlayMigrationNotice = {
            tone: 'danger',
            text: t('overlays.guide.migrationExportFailed', { error: res?.error || res?.code || '' }),
          };
        }
        const dialog = $('#editor');
        if (dialog?.open) {
          dialog.innerHTML = customOverlayGuideDialogMarkup({
            project,
            diagnostics,
            locale: state.locale,
            desktopCapable: true,
            migrationPreview: state.overlayMigrationPreview,
            migrationNotice: state.overlayMigrationNotice,
          });
        }
      } else {
        target.disabled = false;
      }
    } else if (data.issueFilter) {
      state.issueFilter = data.issueFilter;
      for (const chip of document.querySelectorAll('.filter-chips [data-issue-filter]')) {
        chip.setAttribute('aria-pressed',String(chip.dataset.issueFilter === state.issueFilter));
      }
      applyIssueFilter();
    } else if (data.glossaryCategory) {
      state.glossaryCategory = data.glossaryCategory;
      paint();
      document.querySelector('[data-glossary-category="' + state.glossaryCategory + '"]')?.focus({preventScroll:true});
    } else if (data.glossaryFile) {
      state.glossaryFile = data.glossaryFile;
      paint();
      document.querySelector('[data-glossary-file="' + state.glossaryFile + '"]')?.focus({preventScroll:true});
    } else if (data.knowledgeSource) {
      state.knowledgeSource = data.knowledgeSource;
      paint();
      [...document.querySelectorAll('[data-knowledge-source]')]
        .find(el => el.dataset.knowledgeSource === state.knowledgeSource)
        ?.focus({preventScroll:true});
    } else if (data.knowledgeType) {
      state.knowledgeType = data.knowledgeType;
      paint();
      document.querySelector('[data-knowledge-type="' + state.knowledgeType + '"]')?.focus({preventScroll:true});
    } else if (data.knowledgeLifecycle) {
      state.knowledgeLifecycle = data.knowledgeLifecycle;
      paint();
      document.querySelector('[data-knowledge-lifecycle="' + state.knowledgeLifecycle + '"]')?.focus({preventScroll:true});
    } else if (data.knowledgeRetry !== undefined) {
      const sectionEl = target.closest('[data-knowledge]');
      const projectId = sectionEl?.dataset.project || route()[1] || '';
      if (projectId) {
        ensureProjectKnowledge(projectId, { force: true });
        paint();
      }
    } else if (data.docTreeExpand) {
      const treeEl = target.closest('[data-doc-tree]');
      const projectId = treeEl?.dataset.project || route()[1] || '';
      if (projectId) {
        if (data.docTreeExpand === 'all') {
          const project = state.projects.find(item => item.id === projectId);
          const [, , featureId, detail] = route();
          const features = project?.features ?? [];
          const feature = features.find(item => item.id === featureId)
            ?? (featureId ? features.find(item => item.id.endsWith('/' + featureId)) : null)
            ?? current(project);
          const view = project ? resolveProjectDocView(project, feature, state, detail) : { files: [] };
          const allFolders = collectFolderPaths(buildDocTree(view.files));
          state.docTreeExpanded.set(projectId, new Set(allFolders));
        } else {
          state.docTreeExpanded.set(projectId, new Set());
        }
        refreshDocTreeInPlace(projectId);
      }
    } else if (data.docTreeRetry) {
      const treeEl = target.closest('[data-doc-tree]');
      const projectId = treeEl?.dataset.project || route()[1] || '';
      if (projectId) {
        ensureProjectDocs(projectId, state.docTreeIncludeText, { force: true });
        refreshDocTreeInPlace(projectId);
      }
    } else if (data.skillsTab) {
      state.skillsTab = data.skillsTab === 'installed' ? 'installed' : 'map';
      paint();
      document.querySelector('[data-skills-tab="' + state.skillsTab + '"]')?.focus({preventScroll:true});
    } else if (data.skillsRefresh) {
      ensureSkills({ force: true });
    } else if (data.skillsBaseline) {
      recordSkillBaseline();
    } else if (data.skillRootSwitch) {
      event.preventDefault();
      if (!target.disabled) await switchSkillRoot();
    } else if (data.skillRootReset) {
      event.preventDefault();
      if (!target.disabled) {
        target.disabled = true;
        try {
          await saveSkillRoot('');
          toast(t('skills.defaultRestored'));
        } catch (error) {
          toast(t('skills.resetFailed', { error: error.message }));
        } finally {
          target.disabled = false;
        }
      }
    } else if (data.skillRootStandard) {
      event.preventDefault();
      if (!target.disabled && state.skillsStandardRoot) {
        target.disabled = true;
        try {
          await saveSkillRoot(state.skillsStandardRoot);
          toast(t('skills.folderSwitched'));
        } catch (error) {
          toast(t('skills.switchFailed', { error: error.message }));
        } finally {
          target.disabled = false;
        }
      }
    } else if (data.skillCliRun) {
      event.preventDefault();
      event.stopPropagation();
      if (target.disabled) return;
      const skillId = data.skillId || '';
      const mode = data.skillCliRun;
      const skill = (state.skills ?? []).find(item => item.id === skillId);
      if (!skillId || !skill) return;
      if (mode === 'overwrite') {
        if (!window.confirm(t('skills.confirmOverwrite', { name: skill.name || skillId }))) return;
        await runSkillsCliAction({ action: 'update', skillIds: [skillId], adopt: false });
      } else if (mode === 'adopt') {
        if (!window.confirm(t('skills.confirmAdopt', { name: skill.name || skillId }))) return;
        await runSkillsCliAction({ action: 'update', skillIds: [skillId], adopt: true });
      } else if (mode === 'install') {
        await runSkillsCliAction({ action: 'install', skillIds: [skillId], adopt: false });
      } else if (mode === 'update') {
        await runSkillsCliAction({ action: 'update', skillIds: [skillId], adopt: false });
      }
    } else if (data.skillCliUpdateAll) {
      event.preventDefault();
      if (target.disabled) return;
      const ids = updatableManagedSkills(state.skills).map(item => item.id);
      if (!ids.length) return;
      await runSkillsCliAction({ action: 'update', skillIds: ids, adopt: false });
    } else if (data.skillCliCancel) {
      event.preventDefault();
      if (target.disabled || !desktop?.cancelSkillsCli || !state.skillsJob?.running) return;
      state.skillsJob.stopping = true;
      paint();
      await desktop.cancelSkillsCli(state.skillsJob.jobId);
    } else if (data.skillJobToggle) {
      event.preventDefault();
      if (!state.skillsJob) return;
      state.skillsJob.expanded = !state.skillsJob.expanded;
      paint();
    } else if (data.skillJobDismiss) {
      event.preventDefault();
      if (state.skillsJob?.running) return;
      state.skillsJob = null;
      paint();
    } else if (data.skillOpenTerminal) {
      event.preventDefault();
      if (desktop?.openTerminal && state.skillRoot) {
        const result = await desktop.openTerminal(state.skillRoot);
        if (result && !result.ok) toast(result.error || t('common.temporarilyUnavailable'));
      }
    } else if (data.skillUpstreamInfo) {
      event.preventDefault();
      loadSkillUpstreamInfo(data.skillUpstreamInfo);
    } else if (data.skillPage) {
      event.preventDefault();
      const [sectionId, rawPage] = String(data.skillPage).split(':');
      const page = Number(rawPage);
      if (sectionId && Number.isFinite(page)) {
        state.skillPages = { ...(state.skillPages ?? {}), [sectionId]: page };
        paint();
      }
    } else if (data.capabilityFilter) {
      state.capabilityFilter = data.capabilityFilter;
      paint();
      document.querySelector('[data-capability-filter="' + state.capabilityFilter + '"]')?.focus({preventScroll:true});
    } else if (data.capabilityNode) {
      selectDetail('skill', '', data.capabilityNode);
    } else if (data.skillSelect) {
      selectDetail('skill', '', data.skillSelect);
    } else if (data.mode) {
      state.mode = data.mode;
      paint();
      document.querySelector('[data-mode="' + data.mode + '"]')?.focus({preventScroll:true});
    } else if (data.scroll) {
      event.preventDefault();
      document.getElementById(data.scroll)?.scrollIntoView({behavior:'smooth'});
    } else if (data.deleteHandoff) {
      const item = state.handoffs.find(entry => entry.id === data.deleteHandoff);
      if (!item) return;
      if (!window.confirm(t('handoff.confirmDelete', { title: item.title }))) return;
      try {
        await mutate('handoffs/delete',{id:data.deleteHandoff});
        await load();
        toast(t('handoff.deleted'));
      } catch (error) { toast(error.message); }
    } else if (data.handoffRefresh !== undefined) {
      target.disabled = true;
      try {
        await load();
        toast(t('handoff.refreshed'));
      } finally { target.disabled = false; }
    } else if (data.remove) {
      try {
        await mutate('remove',{kind:data.remove,id:data.id});
        if (data.remove === 'project') { $('#editor').close(); location.hash = 'overview'; }
        await load();
        toast(t('contextMenu.registrationRemoved'));
      } catch (error) { toast(error.message); }
    } else if (data.check) {
      const project = state.projects.find(item => item.id === data.project);
      const prompt = buildCheckPrompt(project, data.check);
      if (prompt) await copy(prompt);
    }
  });

  document.addEventListener('submit',async event => {
    const form = event.target;
    if (form?.getAttribute?.('id') === 'global-settings-form') {
      event.preventDefault();
      const save = form.querySelector('[type="submit"]');
      const errorEl = form.querySelector('.form-error');
      save.disabled = true;
      if (errorEl) errorEl.textContent = '';
      try {
        const value = String(form.querySelector('[name="defaultScanDirs"]')?.value ?? '');
        const res = await api('/api/settings/scan-dirs', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ defaultScanDirs: value }),
        });
        state.defaultScanDirs = res.defaultScanDirs ?? [];
        $('#editor').close();
        toast(t('globalSettings.saved'));
      } catch (error) {
        if (errorEl) errorEl.textContent = error.message;
      } finally {
        save.disabled = false;
      }
      return;
    }
    if (form?.getAttribute?.('id') === 'skill-root-form') {
      event.preventDefault();
      const save = form.querySelector('[type="submit"]');
      const errorEl = form.querySelector('.form-error');
      save.disabled = true;
      if (errorEl) errorEl.textContent = '';
      try {
        const value = String(form.querySelector('[name="skillRoot"]')?.value ?? '');
        await saveSkillRoot(value);
        $('#editor').close();
        toast(t('skills.folderSwitched'));
      } catch (error) {
        if (errorEl) errorEl.textContent = error.message;
      } finally {
        save.disabled = false;
      }
      return;
    }
    if (!isRegistrationForm(form)) return;
    event.preventDefault();
    const save = form.querySelector('[type="submit"]');
    const errorEl = form.querySelector('.form-error');
    save.disabled = true;
    if (errorEl) errorEl.textContent = '';
    try {
      const payload = buildRegistrationPayload(form.dataset.endpoint, Object.fromEntries(new FormData(form)));
      await mutate(form.dataset.endpoint, payload);
      $('#editor').close();
      await load();
      toast(form.dataset.formMode === 'settings' ? t('form.settingsSaved') : t('form.registrationSaved'));
    } catch (error) { if (errorEl) errorEl.textContent = error.message; }
    finally { save.disabled = false; }
  });

  document.addEventListener('change', event => {
    if (event.target.matches('[data-auto-acceptance-filter]')) {
      state.autoAcceptanceOnly = event.target.checked;
      paint();
      document.querySelector('[data-auto-acceptance-filter]')?.focus({ preventScroll: true });
    } else if (event.target.id === 'feature') {
      location.hash = href(event.target.dataset.project, event.target.value);
    } else if (event.target.id === 'decision-filter') {
      state.decisionFilter = event.target.value || 'all';
      paint();
      $('#decision-filter')?.focus({ preventScroll: true });
    } else if (event.target.matches('[data-doc-include-text]')) {
      state.docTreeIncludeText = Boolean(event.target.checked);
      const projectId = event.target.closest('[data-doc-tree]')?.dataset.project || route()[1] || '';
      if (projectId) {
        const key = projectDocsCacheKey(projectId, state.docTreeIncludeText);
        const existing = state.projectDocsCache.get(key);
        if (existing?.status !== 'ready') {
          ensureProjectDocs(projectId, state.docTreeIncludeText);
        }
        refreshDocTreeInPlace(projectId);
      }
    }
  });
  document.addEventListener('input',event => {
    // Typing inside the dock acceptance editor marks it dirty so the silent
    // refresher holds off until the reader saves or leaves the panel.
    const editor = event.target.closest?.('.dock-acceptance-editor');
    if (editor) editor.dataset.dirty = 'true';
    if (event.target.id === 'issue-filter') {
      state.issueQuery = event.target.value;
      applyIssueFilter();
    } else if (event.target.id === 'glossary-filter') {
      // The glossary list re-renders from the view state; the caret stays where the reader left it.
      const { selectionStart, selectionEnd } = event.target;
      state.glossaryQuery = event.target.value;
      paint();
      const input = $('#glossary-filter');
      if (input) {
        input.focus({ preventScroll: true });
        try { input.setSelectionRange(selectionStart, selectionEnd); } catch {}
      }
    } else if (event.target.id === 'knowledge-filter') {
      // The knowledge list re-renders from the view state; the caret stays where the reader left it.
      const { selectionStart, selectionEnd } = event.target;
      state.knowledgeQuery = event.target.value;
      paint();
      const input = $('#knowledge-filter');
      if (input) {
        input.focus({ preventScroll: true });
        try { input.setSelectionRange(selectionStart, selectionEnd); } catch {}
      }
    } else if (event.target.id === 'doc-tree-filter') {
      state.docTreeQuery = event.target.value;
      const projectId = event.target.closest('[data-doc-tree]')?.dataset.project || route()[1] || '';
      refreshDocTreeInPlace(projectId);
    } else if (event.target.id === 'search-input') {
      state.searchQuery = event.target.value;
      state.searchActiveIndex = 0;
      updateSearchResults();
    }
  });
  main.addEventListener('toggle', event => {
    const folderEl = event.target;
    if (!folderEl?.classList?.contains('doc-folder')) return;
    if (String(state.docTreeQuery || '').trim()) return;
    const folderPath = folderEl.dataset.docFolder;
    const projectId = folderEl.closest('[data-doc-tree]')?.dataset.project || route()[1] || '';
    if (!folderPath || !projectId) return;
    const expanded = getDocExpandedSet(projectId);
    if (!expanded) return;
    if (folderEl.open) expanded.add(folderPath);
    else expanded.delete(folderPath);
  }, true);

  main.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    const scrollEl = event.target.closest('.graph-scroll');
    if (!scrollEl) return;
    const stage = scrollEl.closest('.graph-stage');
    const graph = stage?.querySelector('.graph');
    const canvasWrap = stage?.querySelector('.graph-canvas');
    const graphKey = stage?.dataset.graphKey;
    if (!stage || !graph || !canvasWrap || !graphKey) return;
    event.preventDefault();
    const prevZoom = getGraphZoom(graphKey);
    const step = event.deltaY < 0 ? 0.12 : -0.12;
    const nextZoom = clampZoom(prevZoom + step);
    if (nextZoom === prevZoom) return;
    const prevCanvasRect = canvasWrap.getBoundingClientRect();
    const logicalX = (event.clientX - prevCanvasRect.left) / prevZoom;
    const logicalY = (event.clientY - prevCanvasRect.top) / prevZoom;
    graphZoomState.set(graphKey, nextZoom);
    syncGraphTransform(stage);
    const nextCanvasRect = canvasWrap.getBoundingClientRect();
    scrollEl.scrollLeft = Math.max(0, scrollEl.scrollLeft + (nextCanvasRect.left + logicalX * nextZoom - event.clientX));
    scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + (nextCanvasRect.top + logicalY * nextZoom - event.clientY));
    drawGraph(graph);
  }, { passive: false });

  main.addEventListener('pointerdown', event => {
    const dragHandle = event.target.closest('[data-graph-drag-handle]');
    if (dragHandle) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const card = dragHandle.closest('.issue');
      const graph = card?.closest('.graph');
      const stage = graph?.closest('.graph-stage');
      const graphKey = stage?.dataset.graphKey || '';
      const issueId = card?.dataset.issue || '';
      if (!card || !graph || !stage || !graphKey || !issueId) return;
      const zoom = getGraphZoom(graphKey);
      const offsets = getGraphOffsets(graphKey);
      const baseOffset = offsets?.get(issueId) ?? { x: 0, y: 0 };
      const startX = event.clientX;
      const startY = event.clientY;
      let moved = false;
      let rafId = 0;

      const onMove = moveEvent => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!moved && Math.hypot(dx, dy) > 3) {
          moved = true;
          card.classList.add('is-dragging');
        }
        if (!moved) return;
        const nextOffset = computeDragOffset(baseOffset, dx, dy, zoom);
        offsets.set(issueId, nextOffset);
        card.style.transform = 'translate(' + nextOffset.x + 'px, ' + nextOffset.y + 'px)';
        const resetBtn = stage.querySelector('[data-graph-reset-layout]');
        if (resetBtn) resetBtn.hidden = false;
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            drawGraph(graph);
          });
        }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        card.classList.remove('is-dragging');
        if (moved) {
          graph.dataset.justDragged = '1';
          setTimeout(() => { delete graph.dataset.justDragged; }, 0);
          drawGraph(graph);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return;
    }

    const scrollEl = event.target.closest('.graph-scroll');
    if (!scrollEl) return;
    if (event.button === 1) {
      event.preventDefault();
    } else if (event.button !== 0 || event.target.closest('button, a, input, select, textarea')) {
      return;
    }
    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = scrollEl.scrollLeft;
    const startTop = scrollEl.scrollTop;
    let moved = false;

    const onMove = moveEvent => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        scrollEl.classList.add('is-panning');
      }
      if (!moved) return;
      scrollEl.scrollLeft = startLeft - dx;
      scrollEl.scrollTop = startTop - dy;
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      scrollEl.classList.remove('is-panning');
      if (moved) {
        scrollEl.dataset.justPanned = '1';
        setTimeout(() => { delete scrollEl.dataset.justPanned; }, 0);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  main.addEventListener('click', event => {
    const zoomBtn = event.target.closest('[data-graph-zoom]');
    if (zoomBtn) {
      const stage = zoomBtn.closest('.graph-stage');
      const scrollEl = stage?.querySelector('.graph-scroll');
      const graph = stage?.querySelector('.graph');
      const graphKey = stage?.dataset.graphKey;
      if (stage && graph && graphKey) {
        const action = zoomBtn.dataset.graphZoom;
        if (action === 'fit' && scrollEl) {
          fitGraphStage(stage);
          return;
        }
        const currentZoom = getGraphZoom(graphKey);
        let nextZoom = currentZoom;
        if (action === 'out') nextZoom = clampZoom(currentZoom - 0.15);
        else if (action === 'in') nextZoom = clampZoom(currentZoom + 0.15);
        else if (action === 'reset') nextZoom = 1;
        graphZoomState.set(graphKey, nextZoom);
        drawGraph(graph);
      }
      return;
    }
    const resetBtn = event.target.closest('[data-graph-reset-layout]');
    if (resetBtn) {
      const stage = resetBtn.closest('.graph-stage');
      const graph = stage?.querySelector('.graph');
      const graphKey = stage?.dataset.graphKey;
      if (stage && graph && graphKey) {
        graphOffsetState.delete(graphKey);
        drawGraph(graph);
      }
      return;
    }
    const unlockBtn = event.target.closest('[data-graph-unlock]');
    if (unlockBtn) {
      const graph = unlockBtn.closest('.graph-stage')?.querySelector('.graph');
      clearGraphSelection(graph);
      return;
    }
    const expandBtn = event.target.closest('[data-graph-expand]');
    if (expandBtn) {
      const stage = expandBtn.closest('.graph-stage');
      if (stage) setGraphFullscreen(stage, !stage.classList.contains('is-fullscreen'));
      return;
    }
    const scrollEl = event.target.closest('.graph-scroll');
    if (scrollEl?.dataset.justPanned === '1') {
      delete scrollEl.dataset.justPanned;
      return;
    }
    const graphNode = event.target.closest('.graph');
    if (graphNode?.dataset.justDragged === '1') {
      delete graphNode.dataset.justDragged;
      return;
    }
    if (event.target.closest('[data-graph-drag-handle]')) return;
    const issueTarget = issueCardClickTarget(event.target, window.getSelection?.()?.toString());
    if (issueTarget) {
      selectDetail('issue', issueTarget.projectId, issueTarget.docPath);
      return;
    }
    const glossaryCardEl = glossaryCardClickTarget(event.target, window.getSelection?.()?.toString());
    if (glossaryCardEl) {
      selectDetail('doc', glossaryCardEl.dataset.ctxProject, glossaryCardEl.dataset.ctxDoc);
      return;
    }
    // Clicking a card's own title button also locks the chain; the document-level
    // data-doc handler still performs the detail selection afterwards.
    const cardTitle = event.target.closest('.graph .issue h3 button[data-doc]');
    if (cardTitle) {
      const card = cardTitle.closest('.issue');
      const graph = card?.closest('.graph');
      if (graph) {
        const entry = getGraphFocus(graph);
        entry.lockedId = card.dataset.issue || null;
        syncGraphFocus(graph);
      }
      return;
    }
    const card = event.target.closest('.graph .issue');
    if (card && !event.target.closest('button, a')) {
      const graph = card.closest('.graph');
      const entry = getGraphFocus(graph);
      const id = card.dataset.issue || null;
      if (entry.lockedId === id) {
        clearGraphSelection(graph);
      } else {
        entry.lockedId = id;
        syncGraphFocus(graph);
        selectGraphCard(card);
      }
      return;
    }
    if (graphNode && !card) {
      clearGraphSelection(graphNode);
      return;
    }
    if (scrollEl && !card) {
      const graph = scrollEl.querySelector('.graph');
      if (graph) clearGraphSelection(graph);
    }
  });

  // Enter or Space on a focused glossary card opens its source document.
  main.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest?.('.glossary-card[data-glossary-open]');
    if (!card || event.target !== card) return;
    event.preventDefault();
    selectDetail('doc', card.dataset.ctxProject, card.dataset.ctxDoc);
  });

  const contextMenuEl = $('#context-menu');
  let activeMenuItems = [];
  const closeContextMenu = () => {
    if (!contextMenuEl || contextMenuEl.hidden) return;
    contextMenuEl.hidden = true;
    contextMenuEl.innerHTML = '';
    activeMenuItems = [];
  };
  const openContextMenu = (x, y, items) => {
    if (!contextMenuEl || !items.length) return;
    const cleaned = [];
    for (const item of items) {
      if (item.type === 'separator') {
        if (cleaned.length && cleaned.at(-1).type !== 'separator') cleaned.push(item);
      } else {
        cleaned.push(item);
      }
    }
    if (cleaned.at(-1)?.type === 'separator') cleaned.pop();
    if (!cleaned.length) return;

    activeMenuItems = cleaned;
    contextMenuEl.innerHTML = cleaned.map((item, idx) => {
      if (item.type === 'separator') return '<hr class="context-menu-sep" role="separator">';
      // Path header row: shows the document's own path in words (tooltip has
      // the absolute path) so the menu itself reveals what the copy actions
      // will put on the clipboard.
      if (item.type === 'path') return '<div class="context-menu-path" title="' + esc(item.abs || item.label) + '">' + uiIcon(item.icon) + '<span>' + esc(item.label) + '</span></div>';
      if (item.type === 'heading') {
        return '<div class="context-menu-heading" role="presentation"><span>' + esc(item.label) + '</span>' +
          (item.meta ? '<span class="context-menu-heading-meta">' + esc(item.meta) + '</span>' : '') + '</div>';
      }
      if (item.type === 'hint') {
        const tone = item.tone ? ' overlay-tone-' + esc(item.tone) : '';
        return '<div class="context-menu-hint' + tone + '" role="presentation">' + esc(item.label) + '</div>';
      }
      if (item.type === 'overlay-option') {
        const role = item.role || 'menuitemcheckbox';
        const toneClass = item.tone ? ' overlay-tone-' + esc(item.tone) : '';
        return '<button type="button" role="' + esc(role) + '" aria-checked="' + Boolean(item.checked) + '"' +
          ' class="context-menu-item context-menu-overlay-option' + toneClass + (item.checked ? ' is-checked' : '') + '"' +
          ' data-ctx-action-index="' + idx + '"' + (item.disabled ? ' disabled' : '') + '>' +
          '<span class="context-menu-check" aria-hidden="true">' + (item.checked ? '✓' : '') + '</span>' +
          '<span class="context-menu-option-label">' + esc(item.label) + '</span></button>';
      }
      return '<button type="button" role="menuitem" class="context-menu-item' + (item.danger ? ' danger' : '') +
        '" data-ctx-action-index="' + idx + '"' + (item.disabled ? ' disabled' : '') + '>' + uiIcon(item.icon) + '<span>' + esc(item.label) + '</span></button>';
    }).join('');
    contextMenuEl.hidden = false;
    const rect = contextMenuEl.getBoundingClientRect();
    const pos = clampMenuPosition(x, y, rect.width, rect.height, window.innerWidth, window.innerHeight);
    contextMenuEl.style.left = pos.left + 'px';
    contextMenuEl.style.top = pos.top + 'px';
    contextMenuEl.scrollTop = 0;
    contextMenuEl.querySelector('.context-menu-item:not(:disabled)')?.focus({ preventScroll: true });
  };
  const runContextMenuAction = async item => {
    closeContextMenu();
    if (!item) return;
    if (item.action === 'copy') {
      await copy(item.payload);
    } else if (item.action === 'open-folder') {
      const res = await desktop?.openFolder?.(item.payload);
      if (res && !res.ok) toast(res.error || t('common.openFolderFailed'));
    } else if (item.action === 'open-terminal') {
      const res = await desktop?.openTerminal?.(item.payload);
      if (res && !res.ok) toast(res.error || t('common.openTerminalFailed'));
    } else if (item.action === 'reveal-file') {
      const res = await desktop?.revealFile?.(item.payload);
      if (res && !res.ok) toast(res.error || t('common.revealFileFailed'));
    } else if (item.action === 'open-file') {
      const res = await desktop?.openFile?.(item.payload);
      if (res && !res.ok) toast(res.error || t('common.openFileFailed'));
    } else if (item.action === 'refresh') {
      state.skills = null;
      state.skillError = null;
      await load();
      toast(t('contextMenu.refreshedProjects'));
    } else if (item.action === 'move-project-top' || item.action === 'move-project-up' || item.action === 'move-project-down') {
      const actionMap = { 'move-project-top': 'top', 'move-project-up': 'up', 'move-project-down': 'down' };
      commitProjectOrder(orderProjectIds(state.projects, actionMap[item.action], item.payload));
    } else if (item.action === 'sort-projects-name') {
      commitProjectOrder(orderProjectIds(state.projects, 'sort-name'));
    } else if (item.action === 'project-settings') {
      const project = state.projects.find(entry => entry.id === item.payload);
      if (project) openForm('project-settings', project);
    } else if (item.action === 'manage-project') {
      const project = state.projects.find(entry => entry.id === item.payload);
      if (project) openForm('project', project);
    } else if (item.action === 'remove-project') {
      const project = state.projects.find(entry => entry.id === item.payload);
      if (!project) return;
      if (!window.confirm(t('contextMenu.confirmRemoveProject', { name: project.name }))) return;
      try {
        await mutate('remove', { kind: 'project', id: project.id });
        if (route()[0] === 'project' && route()[1] === project.id) location.hash = 'overview';
        await load();
        toast(t('contextMenu.registrationRemoved'));
      } catch (error) {
        toast(error.message);
      }
    } else if (item.action === 'check') {
      const project = state.projects.find(entry => entry.id === item.payload?.projectId);
      const prompt = buildCheckPrompt(project, item.payload?.path);
      if (prompt) await copy(prompt);
    } else if (item.action === 'overlay-mark') {
      if (!desktop?.setOverlayMark || item.disabled) return;
      await submitOverlayMark(item.payload);
    }
  };

  document.addEventListener('contextmenu', event => {
    const projectItem = event.target.closest('[data-ctx-project-item]');
    const isDesktop = Boolean(desktop?.openFolder);
    if (projectItem) {
      const project = state.projects.find(item => item.id === projectItem.dataset.ctxProjectItem);
      if (!project) return;
      event.preventDefault();
      const projectIndex = state.projects.findIndex(item => item.id === project.id);
      openContextMenu(event.clientX, event.clientY, buildProjectMenuItems(project, { isDesktop, index: projectIndex, total: state.projects.length }));
      return;
    }
    const docEl = event.target.closest('[data-ctx-doc]');
    if (docEl) {
      const projectId = docEl.dataset.ctxProject || docEl.closest('[data-preview-project]')?.dataset.previewProject;
      const project = state.projects.find(item => item.id === projectId);
      const relPath = docEl.dataset.ctxDoc;
      if (!project || !relPath) return;
      event.preventDefault();
      const hasCheckPrompt = Boolean(buildCheckPrompt(project, relPath));
      const kind = docEl.dataset.ctxKind || '';
      const issue = kind === 'issue'
        ? (project.features ?? []).flatMap(f => f.issues ?? []).find(it => it.path === relPath) ?? null
        : null;
      const { enabledMap, layers } = resolveProjectOverlayContext(project, state);
      openContextMenu(event.clientX, event.clientY, buildDocMenuItems({
        project,
        relPath,
        kind,
        issueKind: docEl.dataset.ctxIssueKind || '',
        mapPath: docEl.dataset.ctxMap || '',
        hasCheckPrompt,
        isDesktop,
        issue,
        overlayLayers: layers,
        overlayPrefs: enabledMap,
        canWriteOverlay: Boolean(desktop?.setOverlayMark),
      }));
      return;
    }
    closeContextMenu();
  });

  contextMenuEl?.addEventListener('click', event => {
    const btn = event.target.closest('[data-ctx-action-index]');
    if (!btn) return;
    event.stopPropagation();
    const item = activeMenuItems[Number(btn.dataset.ctxActionIndex)];
    void runContextMenuAction(item);
  });

  $('#tree')?.addEventListener('pointerdown', event => {
    const handle = event.target.closest?.('[data-tree-drag-handle]');
    if (!handle || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    handle.focus({ preventScroll: true });
    startProjectTreeDrag(event, handle);
  });

  $('#tree')?.addEventListener('keydown', event => {
    const handle = event.target.closest?.('[data-tree-drag-handle]');
    if (!handle || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    event.stopPropagation();
    const id = handle.dataset.treeDragHandle;
    commitProjectOrder(orderProjectIds(state.projects, event.key === 'ArrowUp' ? 'up' : 'down', id), { focusHandleId: id });
  });

  contextMenuEl?.addEventListener('keydown', event => {
    const buttons = [...contextMenuEl.querySelectorAll('.context-menu-item:not(:disabled)')];
    if (!buttons.length) return;
    const currentIndex = buttons.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = buttons[(currentIndex + delta + buttons.length) % buttons.length];
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeContextMenu();
    }
  });

  document.addEventListener('mousedown', event => {
    if (contextMenuEl && !contextMenuEl.hidden && !contextMenuEl.contains(event.target)) {
      closeContextMenu();
    }
  });
  window.addEventListener('blur', closeContextMenu);
  // Layout shifts and scrolling the menu itself must keep the choices available.
  for (const type of ['wheel', 'touchmove']) {
    window.addEventListener(type, event => {
      if (!contextMenuEl?.hidden && !contextMenuEl?.contains(event.target)) closeContextMenu();
    }, { passive: true, capture: true });
  }

  main.addEventListener('mouseover',event => {
    const card = event.target.closest('.graph .issue');
    if (!card) return;
    const graph = card.closest('.graph');
    const entry = getGraphFocus(graph);
    const id = card.dataset.issue || null;
    if (entry.hoverId !== id) { entry.hoverId = id; syncGraphFocus(graph); }
  });
  main.addEventListener('mouseout',event => {
    const fromCard = event.target.closest('.graph .issue');
    if (!fromCard) return;
    const graph = fromCard.closest('.graph');
    const toCard = event.relatedTarget?.closest?.('.graph .issue');
    if (toCard && toCard.closest('.graph') === graph) return;
    const entry = getGraphFocus(graph);
    if (entry.hoverId !== null) { entry.hoverId = null; syncGraphFocus(graph); }
  });
  main.addEventListener('focusin',event => {
    const card = event.target.closest('.graph .issue');
    if (!card) return;
    const graph = card.closest('.graph');
    const entry = getGraphFocus(graph);
    const id = card.dataset.issue || null;
    if (entry.focusId !== id) { entry.focusId = id; syncGraphFocus(graph); }
  });
  main.addEventListener('focusout',event => {
    const fromCard = event.target.closest('.graph .issue');
    if (!fromCard) return;
    const graph = fromCard.closest('.graph');
    const toCard = event.relatedTarget?.closest?.('.graph .issue');
    if (toCard && toCard.closest('.graph') === graph) return;
    const entry = getGraphFocus(graph);
    if (entry.focusId !== null) { entry.focusId = null; syncGraphFocus(graph); }
  });
  $('#search-dialog').addEventListener('click',event => {
    if (event.target === $('#search-dialog')) $('#search-dialog').close();
  });
  // A closed dialog keeps the hidden search input focused, which makes the "/" shortcut ignore the next key.
  $('#search-dialog').addEventListener('close',() => {
    const dialog = $('#search-dialog');
    const target = state.searchReturnFocus;
    state.searchReturnFocus = null;
    const otherModalOpen = Boolean($('#editor')?.open);
    if (!otherModalOpen && target?.isConnected && target !== document.body && !target.closest('dialog')) target.focus({ preventScroll: true });
    if (dialog.contains(document.activeElement)) document.activeElement.blur();
  });
  $('#search-dialog').addEventListener('keydown',event => {
    const count = state.searchResults.length;
    if (!count) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      state.searchActiveIndex = (state.searchActiveIndex + 1) % count;
      syncSearchActiveOption();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      state.searchActiveIndex = (state.searchActiveIndex - 1 + count) % count;
      syncSearchActiveOption();
    } else if (event.key === 'Enter' && !event.isComposing) {
      const focusedOption = event.target?.closest?.('[data-search-index]');
      if (focusedOption) {
        event.preventDefault();
        selectSearchResult(Number(focusedOption.dataset.searchIndex));
      } else if (event.target?.id === 'search-input' || event.target?.closest?.('#search-results')) {
        event.preventDefault();
        selectSearchResult(state.searchActiveIndex >= 0 ? state.searchActiveIndex : 0);
      }
    }
  });
  $('#theme').addEventListener('click',() => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('matt-theme',state.theme);
    setTheme();
    draw();
  });
  $('#lang')?.addEventListener('click', () => {
    const next = toggleLocale(state.locale);
    state.locale = next;
    try { localStorage.setItem(LOCALE_STORAGE_KEY, next); } catch {}
    desktop?.setLocale?.(next)?.catch?.(() => {});
    applyLocaleChrome();
    setTheme();
    if (state.skills) ensureSkills({ force: true });
    paint();
    draw();
    void load();
  });
  $('#refresh').addEventListener('click',() => { state.skills = null; state.skillError = null; load(); });
  window.addEventListener('hashchange', () => {
    closeContextMenu();
    closeNavigationDrawer();
    state.overlayMenuOpen = false;
    const nextRoute = route();
    if (!shouldRepaintOnHashChange(lastRenderedViewKey, nextRoute, state)) {
      const [, projectId, , detail] = nextRoute;
      state.selectedCapabilityId = detail?.type === 'skill' ? detail.path : '';
      if (state.revealSelected && nextRoute[0] === 'project' && state.mode === 'docs') {
        const filterEl = $('#doc-tree-filter');
        if (filterEl && filterEl.value !== state.docTreeQuery) filterEl.value = state.docTreeQuery;
        refreshDocTreeInPlace(projectId);
      }
      renderDock();
      revealSelectedEntry();
      return;
    }
    paint();
    main.scrollTo(0, 0);
    revealSelectedEntry();
  });
  // Converge the rendered dock width after a viewport change without
  // re-rendering the panel body; the graph page re-fits through the same
  // width-change guard renderDock uses.
  function syncDockWidth() {
    const dockEl = $('#dock');
    if (!dockEl) return;
    if (dockEl.classList.contains('is-empty') || dockEl.classList.contains('is-collapsed')) return;
    syncGraphDockFit(applyDockWidth(dockEl));
  }
  let dockWasWide = dockWide();
  window.addEventListener('resize',() => {
    closeContextMenu();
    if (dockWide() !== dockWasWide) {
      dockWasWide = dockWide();
      renderDock();
    } else {
      // Within one breakpoint the panel content is unchanged; only converge
      // the rendered width against the new viewport limit, never the stored
      // preference.
      syncDockWidth();
    }
    draw();
    scheduleOverlayMeasure();
  });
  // Keyboard navigation and Escape closing for the generic overlay popover.
  document.addEventListener('keydown', event => {
    if (!state.overlayMenuOpen) return;
    if ($('#search-dialog')?.open || $('#editor')?.open || ($('#context-menu') && !$('#context-menu').hidden)) return;
    const pop = $('#overlay-menu-popover');
    if (event.key === 'Escape') {
      event.preventDefault();
      state.overlayMenuOpen = false;
      if (pop) pop.hidden = true;
      const trigger = $('[data-overlay-menu-toggle]');
      trigger?.setAttribute('aria-expanded', 'false');
      trigger?.focus({ preventScroll: true });
      return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && pop?.contains(document.activeElement)) {
      const items = [...pop.querySelectorAll('[data-overlay-layer-toggle],[data-overlay-layer-move]:not(:disabled),[data-overlay-custom-guide]')];
      if (!items.length) return;
      event.preventDefault();
      const idx = items.indexOf(document.activeElement);
      const next = items[(idx + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      next?.focus({ preventScroll: true });
    }
  });

  $('#dock').addEventListener('pointerdown',event => {
    const handle = event.target.closest('[data-dock-resize]');
    if (!handle || event.button !== 0) return;
    event.preventDefault();
    const dockEl = $('#dock');
    const startX = event.clientX;
    // Start from the rendered width: on medium screens the dock can be capped
    // below the stored preference, and dragging must respond from the first pixel.
    const startWidth = Math.round(dockEl.getBoundingClientRect().width) || state.dock.width;
    let moved = false;
    const onMove = moveEvent => {
      const next = clampDockWidth(startWidth + (startX - moveEvent.clientX), dockViewportLimit());
      if (next === state.dock.width) return;
      state.dock.width = next;
      dockEl.style.width = next + 'px';
      moved = true;
      syncGraphDockFit(next);
      scheduleOverlayMeasure();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (moved) {
        writeDockPrefs(localStorage, { width: state.dock.width });
        syncGraphDockFit(state.dock.width);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  // Double-clicking the drag handle snaps the panel back to the default width
  // and persists it through the same path as a drag; the handle only exists on
  // an expanded panel, so collapsed or empty states can never reach this.
  $('#dock').addEventListener('dblclick',event => {
    if (!event.target.closest('[data-dock-resize]')) return;
    state.dock.width = DOCK_DEFAULT_WIDTH;
    writeDockPrefs(localStorage, { width: DOCK_DEFAULT_WIDTH });
    syncGraphDockFit(applyDockWidth($('#dock')));
  });
  // Desktop bridge pushes a nudge whenever registered project files change on
  // disk; the silent refresher's own guards still decide whether to repaint.
  if (typeof document.fonts?.ready?.then === 'function') {
    document.fonts.ready.then(() => scheduleOverlayMeasure({ force: true })).catch(() => {});
  }
  if (typeof desktop?.onProjectsChanged === 'function') {
    desktop.onProjectsChanged(() => refresher.trigger());
  }
  if (typeof desktop?.onSkillsCliEvent === 'function') {
    desktop.onSkillsCliEvent(event => handleSkillsCliEvent(event));
  }
  if (typeof desktop?.onUpdateState === 'function') {
    desktop.onUpdateState(nextState => {
      state.update = nextState;
      renderUpdateTrigger();
      paintUpdateDialog();
    });
  }
  if (typeof desktop?.onOpenUpdateDialog === 'function') {
    desktop.onOpenUpdateDialog(options => {
      void openUpdateDialog({ autoCheck: Boolean(options?.autoCheck) });
    });
  }
  if (typeof desktop?.getUpdateState === 'function') {
    desktop.getUpdateState().then(res => {
      if (res?.ok && res.state) {
        state.update = res.state;
        renderUpdateTrigger();
        paintUpdateDialog();
      }
    }).catch(() => {});
  }
  $('#editor')?.addEventListener('change', event => {
    const checkbox = event.target.closest?.('[data-update-auto-check]');
    if (!checkbox || !desktop?.setAutoCheckUpdates) return;
    void desktop.setAutoCheckUpdates(Boolean(checkbox.checked));
  });
  $('#editor')?.addEventListener('click', event => {
    const dialog = $('#editor');
    if (event.target !== dialog || dialog.dataset.dialogKind !== 'update') return;
    const st = state.update?.status;
    if (st === 'downloading' || st === 'verifying' || st === 'installing') return;
    dialog.close();
  });
  $('#editor')?.addEventListener('close', () => {
    if ($('#editor')?.dataset.dialogKind === 'update') delete $('#editor').dataset.dialogKind;
  });
  window.setInterval(() => refresher.trigger(), 5000);
  window.addEventListener('focus',() => refresher.trigger());
  document.addEventListener('visibilitychange',() => { if (document.visibilityState === 'visible') refresher.trigger(); });
  window.addEventListener('keydown',event => {
    if (event.key === 'Escape') {
      if (contextMenuEl && !contextMenuEl.hidden) {
        closeContextMenu();
        return;
      }
      const fullStage = document.querySelector('.graph-stage.is-fullscreen');
      if (fullStage) {
        setGraphFullscreen(fullStage, false);
        return;
      }
      closeNavigationDrawer();
    }
    const hasOtherModalOpen = Boolean($('#editor')?.open);
    const isSearchOpen = Boolean($('#search-dialog')?.open);
    if (shouldHandleSearchShortcut(event, { hasOtherModalOpen, isSearchOpen })) {
      event.preventDefault();
      closeNavigationDrawer();
      if (isSearchOpen) {
        const input = $('#search-input');
        input?.focus();
        input?.select();
      } else {
        openSearchDialog();
      }
    }
  });
  applyLocaleChrome();
  setTheme();
  if (desktop?.getLocale) {
    desktop.getLocale().then(info => {
      const localPreferred = localStorage.getItem(LOCALE_STORAGE_KEY);
      const next = resolveLocale({
        preferred: info?.preferred || localPreferred,
        systemLocale: info?.systemLocale || detectSystemLocale(),
      });
      if (next === state.locale) return;
      state.locale = next;
      try {
        if (info?.preferred) localStorage.setItem(LOCALE_STORAGE_KEY, next);
      } catch {}
      applyLocaleChrome();
      setTheme();
      paint();
      draw();
    }).catch(() => {});
  }
  load();
}

export {
  ISSUE_FILTERS,
  applyIssueFilter,
  bindNavigationMenu,
  bugStatusMeta,
  buildAuthorizeLinkPayload,
  buildCheckPrompt,
  buildRegistrationPayload,
  configDockMarkup,
  createSilentRefresher,
  current,
  decisionPage,
  featureOptionLabel,
  featureState,
  globalSettingsFormMarkup,
  glossaryView,
  handoffAgeLabel,
  handoffRow,
  href,
  isRegistrationForm,
  issueCardClickTarget,
  issueFilterTags,
  knowledgeView,
  mainViewKey,
  matchesIssueFilter,
  mergeAllowedLinks,
  navMarkup,
  normalizeAllowedLinkValue,
  orderProjectIds,
  computeTreeDropIndex,
  moveProjectIds,
  projectTreeMarkup,
  projectPage,
  registrationFormMarkup,
  renderCapabilityMap,
  renderFeatureOptions,
  renderOverview,
  route,
  shouldRepaintOnHashChange,
  skillPage,
  skillInstallCommand,
  skillUpdateCommand,
  sliceAttention,
  specSummaryMarkup,
};

