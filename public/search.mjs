import { compareStrings, t } from './i18n.mjs';
import { issueStatusMeta } from './graph.mjs';

// Live getters resolve status labels in the active locale on every read while
// keeping the exported table shape (`statuses[token]`, `Object.values`, spread).
export const DEFAULT_STATUSES = Object.freeze({
  get 'ready-for-agent'() { return t('status.readyForAgent'); },
  get 'ready-for-human'() { return t('status.readyForHuman'); },
  get 'needs-triage'() { return t('status.needsTriage'); },
  get 'needs-info'() { return t('status.needsInfo'); },
  get wontfix() { return t('status.wontfix'); },
  get open() { return t('status.open'); },
  get claimed() { return t('status.claimed'); },
  get resolved() { return t('status.resolved'); },
  get closed() { return t('status.done'); },
  get done() { return t('status.done'); },
  get completed() { return t('status.done'); },
  get accepted() { return t('status.done'); },
  get cancelled() { return t('status.cancelled'); },
});

export const SEARCH_KIND_META = {
  project: { get label() { return t('search.kindProject'); }, icon: '▣', tone: 'blue', rank: 0 },
  feature: { get label() { return t('search.kindFeature'); }, icon: '◈', tone: 'purple', rank: 1 },
  issue: { get label() { return t('search.kindIssue'); }, icon: '✦', tone: 'green', rank: 2 },
  bug: { get label() { return t('search.kindBug'); }, icon: '⚑', tone: 'red', rank: 2 },
  inbox: { get label() { return t('search.kindInbox'); }, icon: '◌', tone: 'blue', rank: 2 },
  adr: { get label() { return t('search.kindAdr'); }, icon: '◇', tone: 'purple', rank: 3 },
  doc: { get label() { return t('search.kindDoc'); }, icon: '▤', tone: '', rank: 4 },
};

export const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const countKey = (base, count) => base + (Number(count) === 1 ? 'One' : 'Other');

export function pickCurrentFeature(project) {
  const features = [...(project?.features ?? [])].sort((a, b) => (b?.mtime ?? 0) - (a?.mtime ?? 0));
  return features.find(item => item.issues?.some(issue => issue.active))
    ?? features.find(item => item.issues?.some(issue => !issue.complete && !issue.cancelled))
    ?? features[0];
}

/**
 * Build a flat, zero-IO search index from already-loaded project catalog metadata.
 */
export function buildSearchIndex(projects = [], statuses = DEFAULT_STATUSES) {
  const entries = [];

  for (const project of projects ?? []) {
    if (!project?.id) continue;
    const projectName = project.name || project.id;
    const features = project.features ?? [];
    const defaultFeature = pickCurrentFeature(project);
    const projectIssues = features.flatMap(feature => feature.issues ?? []);
    const projectDone = projectIssues.filter(issue => issue.complete).length;

    entries.push({
      id: `project:${project.id}`,
      kind: 'project',
      typeLabel: SEARCH_KIND_META.project.label,
      title: projectName,
      subtitle: project.error ? `${project.root || ''} · ${project.error}` : (project.root || ''),
      badge: project.error
        ? t('search.dirError')
        : projectIssues.length
          ? t('search.doneRatio', { done: projectDone, total: projectIssues.length })
          : t('search.featureCount', { count: features.length }),
      badgeTone: project.error ? 'amber' : 'blue',
      projectId: project.id,
      projectName,
      featureId: defaultFeature?.id ?? null,
      docPath: null,
      mtime: defaultFeature?.mtime ?? 0,
      searchText: [projectName, project.id, project.root, project.error].filter(Boolean).join(' '),
    });

    const seenDocs = new Set();

    for (const adr of project.adrs ?? []) {
      if (!adr?.path || seenDocs.has(adr.path)) continue;
      seenDocs.add(adr.path);
      const dateMatch = String(adr.path).match(/20\d{2}-\d{2}-\d{2}/)?.[0] ?? '';
      entries.push({
        id: `adr:${project.id}:${adr.path}`,
        kind: 'adr',
        typeLabel: SEARCH_KIND_META.adr.label,
        title: adr.name || adr.path,
        subtitle: `${projectName} · ${adr.path}`,
        badge: dateMatch ? `ADR · ${dateMatch}` : t('search.architectureDecision'),
        badgeTone: 'purple',
        projectId: project.id,
        projectName,
        featureId: null,
        docPath: adr.path,
        mtime: adr.mtime ?? 0,
        searchText: [adr.name, adr.path, projectName, 'ADR', t('search.architectureDecision'), t('search.keywordDecision'), 'decision'].filter(Boolean).join(' '),
      });
    }

    for (const entry of project.outOfScope ?? []) {
      if (!entry?.path || seenDocs.has(entry.path)) continue;
      seenDocs.add(entry.path);
      entries.push({
        id: `out-of-scope:${project.id}:${entry.path}`,
        kind: 'adr',
        typeLabel: SEARCH_KIND_META.adr.label,
        title: entry.name || entry.path,
        subtitle: `${projectName} · ${entry.path}`,
        badge: t('search.outOfScope'),
        badgeTone: 'amber',
        projectId: project.id,
        projectName,
        featureId: null,
        docPath: entry.path,
        mtime: entry.mtime ?? 0,
        searchText: [entry.name, entry.path, projectName, '.out-of-scope', 'out-of-scope', 'wontfix', t('search.outOfScope'), t('search.keywordOutOfScope'), t('search.keywordDecision')].filter(Boolean).join(' '),
      });
    }

    for (const feature of features) {
      if (!feature?.id) continue;
      const featureName = feature.name || feature.id;
      const issues = feature.issues ?? [];
      const done = issues.filter(issue => issue.complete).length;

      entries.push({
        id: `feature:${project.id}:${feature.id}`,
        kind: 'feature',
        typeLabel: SEARCH_KIND_META.feature.label,
        title: featureName,
        subtitle: `${projectName} · ${feature.id}`,
        badge: issues.length
          ? t('search.doneRatio', { done, total: issues.length })
          : (feature.map ? t('search.explorationMap') : t('search.spec')),
        badgeTone: issues.length && done === issues.length ? 'green' : 'purple',
        projectId: project.id,
        projectName,
        featureId: feature.id,
        docPath: null,
        mtime: feature.mtime ?? 0,
        searchText: [featureName, feature.id, feature.sourceRoot, projectName, t('search.keywordFeature'), 'feature', t('search.keywordMilestone'), 'milestone'].filter(Boolean).join(' '),
      });

      if (feature.spec?.path && !seenDocs.has(feature.spec.path)) {
        seenDocs.add(feature.spec.path);
        const specTitle = feature.spec.name || featureName;
        entries.push({
          id: `doc:${project.id}:${feature.spec.path}`,
          kind: 'doc',
          typeLabel: SEARCH_KIND_META.doc.label,
          title: specTitle,
          subtitle: `${projectName} · ${featureName} · ${feature.spec.path}`,
          badge: t('search.spec'),
          badgeTone: 'blue',
          projectId: project.id,
          projectName,
          featureId: feature.id,
          docPath: feature.spec.path,
          mtime: feature.spec.mtime ?? feature.mtime ?? 0,
          searchText: [specTitle, feature.spec.path, featureName, feature.id, projectName, t('search.spec'), 'spec'].filter(Boolean).join(' '),
        });
      }

      if (feature.map?.path && !seenDocs.has(feature.map.path)) {
        seenDocs.add(feature.map.path);
        const mapTitle = feature.map.name || featureName;
        entries.push({
          id: `doc:${project.id}:${feature.map.path}`,
          kind: 'doc',
          typeLabel: SEARCH_KIND_META.doc.label,
          title: mapTitle,
          subtitle: `${projectName} · ${featureName} · ${feature.map.path}`,
          badge: t('search.explorationMap'),
          badgeTone: 'blue',
          projectId: project.id,
          projectName,
          featureId: feature.id,
          docPath: feature.map.path,
          mtime: feature.map.mtime ?? feature.mtime ?? 0,
          searchText: [mapTitle, feature.map.path, featureName, feature.id, projectName, t('search.explorationMap'), 'map'].filter(Boolean).join(' '),
        });
      }

      for (const issue of issues) {
        if (!issue?.path) continue;
        const statusMeta = issueStatusMeta(issue, statuses);
        const rawStatus = issue.status || issue.canonicalStatus || '';
        const translatedStatus = statuses[issue.canonicalStatus] || statuses[issue.status] || '';
        const subtitleParts = [projectName, featureName, rawStatus, issue.path].filter(Boolean);
        entries.push({
          id: `issue:${project.id}:${issue.path}`,
          kind: 'issue',
          typeLabel: SEARCH_KIND_META.issue.label,
          title: issue.name || issue.path,
          subtitle: subtitleParts.join(' · '),
          badge: statusMeta.label,
          badgeTone: statusMeta.tone,
          projectId: project.id,
          projectName,
          featureId: feature.id,
          docPath: issue.path,
          mtime: issue.mtime ?? 0,
          searchText: [
            issue.name,
            issue.id ? `#${issue.id}` : '',
            issue.id,
            rawStatus,
            translatedStatus,
            statusMeta.label,
            issue.path,
            featureName,
            feature.id,
            projectName,
          ].filter(Boolean).join(' '),
        });
      }
    }

    for (const docEntry of project.other ?? []) {
      if (!docEntry?.path || seenDocs.has(docEntry.path)) continue;
      seenDocs.add(docEntry.path);
      const isRoadmap = /(?:^|\/)roadmap\.md$/i.test(docEntry.path);
      entries.push({
        id: `doc:${project.id}:${docEntry.path}`,
        kind: 'doc',
        typeLabel: SEARCH_KIND_META.doc.label,
        title: docEntry.name || docEntry.path,
        subtitle: `${projectName} · ${docEntry.path}`,
        badge: isRoadmap ? t('search.roadmap') : t('search.projectDoc'),
        badgeTone: '',
        projectId: project.id,
        projectName,
        featureId: null,
        docPath: docEntry.path,
        mtime: docEntry.mtime ?? 0,
        searchText: [docEntry.name, docEntry.path, projectName, isRoadmap ? 'roadmap ' + t('search.roadmap') : t('search.kindDoc')].filter(Boolean).join(' '),
      });
    }

    // Triage records live outside the feature tree but open in their own list
    // views, so the global search indexes them alongside tickets and docs.
    for (const bug of project.bugs ?? []) {
      if (!bug?.path || seenDocs.has(bug.path)) continue;
      seenDocs.add(bug.path);
      const status = String(bug.status ?? '').trim();
      entries.push({
        id: `bug:${project.id}:${bug.path}`,
        kind: 'bug',
        typeLabel: SEARCH_KIND_META.bug.label,
        title: bug.title || bug.path,
        subtitle: [projectName, status ? t('common.statusWithValue', { status }) : '', bug.path].filter(Boolean).join(' · '),
        badge: status || t('common.unrecordedStatus'),
        badgeTone: '',
        projectId: project.id,
        projectName,
        featureId: null,
        docPath: bug.path,
        mtime: bug.mtime ?? 0,
        searchText: [bug.title, bug.path, projectName, status, t('search.keywordBug'), 'bug'].filter(Boolean).join(' '),
      });
    }

    for (const inboxItem of project.inbox ?? []) {
      if (!inboxItem?.path || seenDocs.has(inboxItem.path)) continue;
      seenDocs.add(inboxItem.path);
      entries.push({
        id: `inbox:${project.id}:${inboxItem.path}`,
        kind: 'inbox',
        typeLabel: SEARCH_KIND_META.inbox.label,
        title: inboxItem.title || inboxItem.path,
        subtitle: `${projectName} · ${inboxItem.path}`,
        badge: t('search.draft'),
        badgeTone: 'blue',
        projectId: project.id,
        projectName,
        featureId: null,
        docPath: inboxItem.path,
        mtime: inboxItem.mtime ?? 0,
        searchText: [inboxItem.title, inboxItem.path, projectName, t('search.kindInbox'), t('search.keywordIdea'), 'inbox'].filter(Boolean).join(' '),
      });
    }
  }

  return entries;
}

/**
 * Search indexed catalog records using case-insensitive multi-token matching and relevance ranking.
 */
export function searchCatalog(index = [], query = '', { limit = 40 } = {}) {
  const normalized = String(query ?? '').trim().toLowerCase();
  if (!normalized) return [];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];

  const scored = [];
  for (const item of index) {
    const haystack = String(item.searchText || `${item.title} ${item.subtitle} ${item.badge}`).toLowerCase();
    if (!tokens.every(token => haystack.includes(token))) continue;

    const titleLower = String(item.title || '').toLowerCase();
    const subtitleLower = String(item.subtitle || '').toLowerCase();
    let score = 10;
    if (titleLower === normalized) score += 120;
    else if (titleLower.startsWith(normalized)) score += 80;
    else if (titleLower.includes(normalized)) score += 50;
    else if (tokens.every(token => titleLower.includes(token))) score += 30;
    if (subtitleLower.includes(normalized)) score += 15;

    scored.push({ item, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const rankDiff = (SEARCH_KIND_META[a.item.kind]?.rank ?? 9) - (SEARCH_KIND_META[b.item.kind]?.rank ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const mtimeDiff = (b.item.mtime ?? 0) - (a.item.mtime ?? 0);
    if (mtimeDiff !== 0) return mtimeDiff;
    return compareStrings(a.item.title, b.item.title);
  });

  return scored.slice(0, limit).map(entry => entry.item);
}

/**
 * Determine whether a keydown event should trigger the global search modal.
 */
export function shouldHandleSearchShortcut(event, { hasOtherModalOpen = false, isSearchOpen = false } = {}) {
  if (!event || hasOtherModalOpen) return false;
  const key = String(event.key ?? '');
  const ctrl = Boolean(event.ctrlKey);
  const meta = Boolean(event.metaKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);

  if ((ctrl || meta) && !alt && !shift && key.toLowerCase() === 'k') {
    return true;
  }

  if (!ctrl && !meta && !alt && key === '/') {
    if (isSearchOpen) return false;
    const target = event.target;
    const tag = String(target?.tagName ?? '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return false;
    }
    if (target?.closest?.('input,textarea,select,[contenteditable="true"]')) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Whether the page runs on macOS, where the search shortcut reads ⌘K. Trusts
 * `userAgentData.platform` first and falls back to the legacy `navigator.platform`.
 */
export function isMacPlatform(navigatorLike = globalThis.navigator) {
  const source = navigatorLike ?? {};
  const hint = String(source.userAgentData?.platform ?? source.platform ?? '');
  return /^mac/i.test(hint);
}

/**
 * Label for the search shortcut badge: ⌘ K on macOS, Ctrl K elsewhere.
 */
export function searchShortcutLabel(navigatorLike = globalThis.navigator) {
  return isMacPlatform(navigatorLike) ? '⌘ K' : 'Ctrl K';
}

/**
 * Render HTML for the search dialog results list without inline styles or event handlers.
 */
export function renderSearchResults({
  query = '',
  results = [],
  activeIndex = 0,
  indexCount = 0,
  projectCount = 0,
} = {}) {
  const trimmed = String(query ?? '').trim();
  if (!trimmed) {
    return '<div class="search-empty">' +
      '<p>' + esc(t('search.indexedPre')) + ' <strong>' + esc(projectCount) + '</strong> ' + esc(t(countKey('search.indexedMid', projectCount))) +
      ' <strong>' + esc(indexCount) + '</strong> ' + esc(t('search.indexedPost')) + '</p>' +
      '<p class="hint">' + esc(t('search.emptyHint')) + '</p>' +
      '</div>';
  }
  if (!results.length) {
    return '<div class="search-empty"><p>' + esc(t('search.noMatchPre')) + '<strong>' + esc(trimmed) + '</strong>' + esc(t('search.noMatchPost')) + '</p>' +
      '<p class="hint">' + esc(t('search.noMatchHint')) + '</p></div>';
  }

  const items = results.map((item, index) => {
    const meta = SEARCH_KIND_META[item.kind] ?? SEARCH_KIND_META.doc;
    const active = index === activeIndex;
    const actionLabel = item.kind === 'project' || item.kind === 'feature' ? t('search.jumpView') : t('search.viewDetail');
    return '<button type="button" class="search-item' + (active ? ' is-active' : '') + '"' +
      ' id="search-option-' + index + '" role="option" aria-selected="' + String(active) + '"' +
      ' data-search-index="' + index + '">' +
      '<span class="row-icon ' + esc(meta.tone) + '" aria-hidden="true">' + esc(meta.icon) + '</span>' +
      '<span class="search-item-body">' +
      '<span class="search-item-top">' +
      '<span class="search-item-title">' + esc(item.title) + '</span>' +
      '<span class="search-item-badges">' +
      '<span class="badge ' + esc(meta.tone) + '">' + esc(meta.label || item.typeLabel) + '</span>' +
      (item.badge ? '<span class="badge ' + esc(item.badgeTone || '') + '">' + esc(item.badge) + '</span>' : '') +
      '</span></span>' +
      '<span class="search-item-meta">' +
      '<span class="search-item-sub">' + esc(item.subtitle) + '</span>' +
      '<span class="search-item-action">' + esc(actionLabel) + '</span>' +
      '</span></span></button>';
  }).join('');

  return '<div class="search-summary"><span>' + esc(t(countKey('search.summaryCount', results.length), { count: results.length })) + '</span><span>' + esc(t('search.summaryKeys')) + '</span></div>' +
    '<div class="search-list" role="listbox" aria-label="' + esc(t('search.resultsAria')) + '">' + items + '</div>';
}
