import { uiIcon } from './icons.mjs';
import { t } from './i18n.mjs';

export const OVERLAY_PREFS_STORAGE_KEY = 'matt-ticket-overlays';
export const OVERLAY_PROJECT_PREFS_STORAGE_KEY = 'matt-ticket-overlay-projects';
export const LEGACY_ASSESSMENT_STORAGE_KEY = 'matt-show-assessment';
export const OVERLAY_CARD_MAX_BADGES = 3;
export const OVERLAY_CARD_MAX_ROWS = 3;
export const OVERLAY_GRAPH_MAX_ROWS = 2;
export const OVERLAY_MAX_TOOLTIP_LINES = 6;
export const OVERLAY_TONES = Object.freeze(['neutral', 'info', 'warn', 'danger', 'accent']);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isSafeKey = key => typeof key === 'string' && key.length > 0 && !UNSAFE_KEYS.has(key);

const esc = value => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeTone = tone => (typeof tone === 'string' && OVERLAY_TONES.includes(tone) ? tone : 'neutral');

/**
 * Read persisted per-layer visibility preferences from storage.
 * Automatically migrates the legacy `matt-show-assessment` key when the new
 * map has not yet stored an explicit choice for `assessment`.
 */
export function readOverlayPrefs(storage) {
  const prefs = {};
  if (!storage) return prefs;
  try {
    const raw = storage.getItem(OVERLAY_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (isRecord(parsed)) {
        for (const [id, enabled] of Object.entries(parsed)) {
          if (id && id !== '__proto__' && typeof enabled === 'boolean') prefs[id] = enabled;
        }
      }
    }
  } catch { /* ignore unreadable storage */ }
  if (!Object.hasOwn(prefs, 'assessment')) {
    try {
      const legacy = storage.getItem(LEGACY_ASSESSMENT_STORAGE_KEY);
      if (legacy === 'false') prefs.assessment = false;
      else if (legacy === 'true') prefs.assessment = true;
    } catch { /* ignore unreadable storage */ }
  }
  return prefs;
}

export function writeOverlayPrefs(storage, prefs) {
  if (!storage) return;
  try {
    const clean = {};
    for (const [id, enabled] of Object.entries(isRecord(prefs) ? prefs : {})) {
      if (isSafeKey(id) && typeof enabled === 'boolean') clean[id] = enabled;
    }
    storage.setItem(OVERLAY_PREFS_STORAGE_KEY, JSON.stringify(clean));
    if (Object.hasOwn(clean, 'assessment')) {
      storage.setItem(LEGACY_ASSESSMENT_STORAGE_KEY, String(clean.assessment));
    }
  } catch { /* local preference unavailable */ }
}

function normalizeEnabledMap(raw) {
  const enabled = {};
  if (!isRecord(raw)) return enabled;
  for (const [id, value] of Object.entries(raw)) {
    if (isSafeKey(id) && typeof value === 'boolean') enabled[id] = value;
  }
  return enabled;
}

function normalizeOrderList(raw) {
  const order = [];
  if (!Array.isArray(raw)) return order;
  const seen = new Set();
  for (const id of raw) {
    if (!isSafeKey(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  return order;
}

/**
 * Read per-project overlay switches and layer display order from storage.
 * Structure: `{ [projectId]: { enabled: { [layerId]: boolean }, order: string[] } }`.
 */
export function readProjectOverlayPrefs(storage) {
  const prefs = {};
  if (!storage) return prefs;
  try {
    const raw = storage.getItem(OVERLAY_PROJECT_PREFS_STORAGE_KEY);
    if (!raw) return prefs;
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) return prefs;
    for (const [projectId, entry] of Object.entries(parsed)) {
      if (!isSafeKey(projectId) || !isRecord(entry)) continue;
      prefs[projectId] = {
        enabled: normalizeEnabledMap(entry.enabled),
        order: normalizeOrderList(entry.order),
      };
    }
  } catch { /* ignore unreadable storage */ }
  return prefs;
}

export function writeProjectOverlayPrefs(storage, projectPrefs) {
  if (!storage) return;
  try {
    const clean = {};
    for (const [projectId, entry] of Object.entries(isRecord(projectPrefs) ? projectPrefs : {})) {
      if (!isSafeKey(projectId) || !isRecord(entry)) continue;
      clean[projectId] = {
        enabled: normalizeEnabledMap(entry.enabled),
        order: normalizeOrderList(entry.order),
      };
    }
    storage.setItem(OVERLAY_PROJECT_PREFS_STORAGE_KEY, JSON.stringify(clean));
  } catch { /* local preference unavailable */ }
}

/**
 * Merge legacy global overlay switches with one project's explicit switches
 * and order. Project overrides win without mutating global or sibling entries.
 */
export function effectiveOverlayPrefs(projectId, { overlayPrefs = {}, projectOverlayPrefs = {} } = {}) {
  const globalEnabled = normalizeEnabledMap(overlayPrefs);
  const projectEntry = isSafeKey(projectId) && isRecord(projectOverlayPrefs) && Object.hasOwn(projectOverlayPrefs, projectId)
    ? projectOverlayPrefs[projectId]
    : null;
  const enabledMap = {
    ...globalEnabled,
    ...normalizeEnabledMap(projectEntry?.enabled),
  };
  const order = normalizeOrderList(projectEntry?.order);
  return { enabledMap, order };
}

/**
 * Order layers by a project's saved order list. Existing saved IDs appear
 * first in saved order; newly discovered layers stably append in backend order.
 */
export function sortOverlayLayers(layers = [], order = []) {
  const list = Array.isArray(layers) ? layers.filter(layer => isRecord(layer) && isSafeKey(layer.id)) : [];
  if (!list.length) return [];
  const cleanOrder = normalizeOrderList(order);
  if (!cleanOrder.length) return list.slice();
  const byId = new Map();
  for (const layer of list) {
    if (!byId.has(layer.id)) byId.set(layer.id, layer);
  }
  const ordered = [];
  const placed = new Set();
  for (const id of cleanOrder) {
    const layer = byId.get(id);
    if (!layer || placed.has(id)) continue;
    ordered.push(layer);
    placed.add(id);
  }
  for (const layer of list) {
    if (!placed.has(layer.id)) {
      ordered.push(layer);
      placed.add(layer.id);
    }
  }
  return ordered;
}

/**
 * Move one layer up or down among the currently visible layers while preserving
 * any temporarily absent layer IDs remembered in `currentOrder`.
 */
export function moveOverlayLayer(layers = [], currentOrder = [], layerId, direction) {
  const visible = sortOverlayLayers(layers, currentOrder).map(layer => layer.id);
  const idx = visible.indexOf(layerId);
  if (idx < 0) return normalizeOrderList(currentOrder.length ? currentOrder : visible);
  const targetIdx = direction === 'up' ? idx - 1 : direction === 'down' ? idx + 1 : idx;
  if (targetIdx < 0 || targetIdx >= visible.length || targetIdx === idx) {
    const saved = normalizeOrderList(currentOrder);
    if (!saved.length) return visible;
    const extras = saved.filter(id => !visible.includes(id));
    return [...visible, ...extras];
  }
  const nextVisible = visible.slice();
  [nextVisible[idx], nextVisible[targetIdx]] = [nextVisible[targetIdx], nextVisible[idx]];
  const extras = normalizeOrderList(currentOrder).filter(id => !nextVisible.includes(id));
  return [...nextVisible, ...extras];
}

/**
 * Resolve whether one overlay layer is enabled under the current preferences
 * and declared layer list.
 */
export function isOverlayLayerEnabled(layerId, prefs = {}, layers = []) {
  if (isRecord(prefs) && Object.hasOwn(prefs, layerId)) return Boolean(prefs[layerId]);
  const found = (layers ?? []).find(layer => layer?.id === layerId);
  return found ? found.defaultEnabled !== false : true;
}

/**
 * List the overlay layers available for one project in effective display order.
 * Always honors an explicit `project.overlayLayers` array from the backend
 * (including `[]` when no layers are configured). Falls back to companion
 * `assessment` detection only for lightweight unit-test fixtures that omit
 * `overlayLayers`.
 */
export function projectOverlayLayers(project, prefs = {}, { order = [] } = {}) {
  if (!project || project.error) return [];
  if (Array.isArray(project.overlayLayers)) {
    return sortOverlayLayers(project.overlayLayers, order);
  }
  const layers = [];
  const hasAssessment = (project.features ?? []).some(feature =>
    Boolean(feature?.assessment) ||
    (feature?.overlayDiagnostics ?? []).some(item => item?.layerId === 'assessment') ||
    (feature?.issues ?? []).some(issue => Boolean(issue?.overlays?.assessment || issue?.assessment || issue?.assessmentStale)),
  );
  if (hasAssessment || prefs?.assessment === false) {
    layers.push({
      id: 'assessment',
      label: t('overlays.layers.assessment'),
      defaultEnabled: true,
      kind: 'companion-readonly',
      source: 'builtin',
    });
  }
  return sortOverlayLayers(layers, order);
}

/**
 * Fallback projection for synthetic unit-test tickets that do not yet carry
 * `issue.overlays` from the backend protocol.
 */
function fallbackOverlayEntry(issue, layerId) {
  if (!issue || issue.overlays) return null;
  if (layerId === 'assessment') {
    if (issue.kind !== 'implementation') return null;
    if (issue.assessmentStale) {
      const label = t('assessment.staleTicket');
      return { badges: [{ label, tone: 'warn' }], tooltipLines: [label] };
    }
    const assessment = issue.assessment;
    if (!assessment) return null;
    const stars = Number(assessment.difficulty?.stars ?? 0);
    const starsLabel = `${'★'.repeat(Math.max(0, Math.min(5, stars)))} ${t(stars === 1 ? 'assessment.stars' : 'assessment.starsPlural', { count: stars })}`.trim();
    const riskTone = { low: 'neutral', medium: 'warn', high: 'danger', critical: 'danger' }[assessment.risk] ?? 'neutral';
    return {
      badges: [
        { label: starsLabel, tone: 'neutral' },
        { label: t('assessment.risk.' + assessment.risk), tone: riskTone },
        { label: t('assessment.visibility.' + assessment.visibility), tone: 'info' },
      ],
    };
  }
  return null;
}

function stripTrailingInteractiveBadges(entryBadges, rawInteractiveItems) {
  const badges = Array.isArray(entryBadges) ? entryBadges.filter(b => isRecord(b) && b.label) : [];
  if (!rawInteractiveItems.length || badges.length < rawInteractiveItems.length) {
    return badges;
  }
  const offset = badges.length - rawInteractiveItems.length;
  let matchesTail = true;
  for (let i = 0; i < rawInteractiveItems.length; i += 1) {
    const b = badges[offset + i];
    const it = rawInteractiveItems[i];
    if (String(b.label) !== String(it.label) || normalizeTone(b.tone) !== normalizeTone(it.tone)) {
      matchesTail = false;
      break;
    }
  }
  return matchesTail ? badges.slice(0, offset) : badges;
}

function buildInteractiveRowItems(entry, layer) {
  const interactive = isRecord(entry?.interactive) ? entry.interactive : null;
  if (!interactive) return [];
  const rawItems = Array.isArray(interactive.items) ? interactive.items.filter(item => isRecord(item) && item.id) : [];
  const rawSelected = Array.isArray(interactive.selected) ? interactive.selected.filter(Boolean).map(String) : [];
  const itemById = new Map();
  for (const item of rawItems) {
    const id = String(item.id);
    if (!itemById.has(id)) itemById.set(id, item);
  }
  const selectedIds = rawSelected.length ? rawSelected : rawItems.map(item => String(item.id));
  const selectedSet = new Set(selectedIds);
  const declaredOptions = Array.isArray(layer?.interactive?.options) ? layer.interactive.options : [];
  const declaredIds = new Set();
  const ordered = [];

  for (const opt of declaredOptions) {
    if (!isRecord(opt) || !opt.id) continue;
    const id = String(opt.id);
    declaredIds.add(id);
    if (!selectedSet.has(id)) continue;
    ordered.push({
      id,
      label: String(opt.label || itemById.get(id)?.label || id),
      tone: normalizeTone(opt.tone || itemById.get(id)?.tone),
      removed: false,
      interactive: true,
    });
  }

  const seenRemoved = new Set();
  for (const id of selectedIds) {
    if (declaredIds.has(id) || seenRemoved.has(id)) continue;
    seenRemoved.add(id);
    const snap = itemById.get(id);
    ordered.push({
      id,
      label: String(snap?.label || id),
      tone: 'neutral',
      removed: true,
      interactive: true,
    });
  }

  return ordered;
}

/**
 * Pure horizontal fit solver for a single overlay row. Reserves exact space
 * for the `+N items` pill when any tail item is hidden, and never drops the
 * first item (truncating with ellipsis when even item 0 + pill overflows).
 */
export function computeHorizontalFit({
  itemWidths = [],
  labelWidth = 0,
  availWidth = 0,
  gap = 0,
  moreWidthFor = () => 0,
} = {}) {
  const widths = Array.isArray(itemWidths) ? itemWidths.map(w => Math.max(0, Number(w) || 0)) : [];
  const total = widths.length;
  if (!total) return { visibleCount: 0, overflowCount: 0, truncateFirst: false };
  const avail = Math.max(0, Number(availWidth) || 0);
  const spacing = Math.max(0, Number(gap) || 0);
  const labelW = Math.max(0, Number(labelWidth) || 0);
  const prefixW = labelW > 0 ? labelW + spacing : 0;

  let allSum = prefixW;
  for (let i = 0; i < total; i += 1) {
    allSum += widths[i] + (i > 0 ? spacing : 0);
  }
  if (allSum <= avail) {
    return { visibleCount: total, overflowCount: 0, truncateFirst: false };
  }

  if (total === 1) {
    return { visibleCount: 1, overflowCount: 0, truncateFirst: true };
  }

  let running = prefixW;
  let best = 0;
  for (let k = 1; k < total; k += 1) {
    running += widths[k - 1] + (k > 1 ? spacing : 0);
    const remaining = total - k;
    const moreW = Math.max(0, Number(moreWidthFor(remaining)) || 0);
    const needed = running + spacing + moreW;
    if (needed <= avail) {
      best = k;
    } else {
      break;
    }
  }

  if (best >= 1) {
    return { visibleCount: best, overflowCount: total - best, truncateFirst: false };
  }
  return { visibleCount: 1, overflowCount: total - 1, truncateFirst: true };
}

/**
 * Pure vertical row budget solver for overlay rows on cards and graph nodes.
 * Keeps total visible height bounded and reports folded non-empty layer count.
 */
export function computeRowVisibility({
  rowHeights = [],
  gap = 0,
  moreHeight = 0,
  maxRows = OVERLAY_CARD_MAX_ROWS,
  maxHeight = Infinity,
} = {}) {
  const heights = Array.isArray(rowHeights) ? rowHeights.map(h => Math.max(0, Number(h) || 0)) : [];
  const total = heights.length;
  if (!total) return { visibleRows: 0, overflowLayers: 0 };
  const spacing = Math.max(0, Number(gap) || 0);
  const rowCap = Math.max(1, Math.floor(Number(maxRows) || OVERLAY_CARD_MAX_ROWS));
  const heightCap = Number.isFinite(maxHeight) && maxHeight > 0 ? maxHeight : Infinity;

  let allHeight = 0;
  for (let i = 0; i < total; i += 1) {
    allHeight += heights[i] + (i > 0 ? spacing : 0);
  }
  if (total <= rowCap && allHeight <= heightCap) {
    return { visibleRows: total, overflowLayers: 0 };
  }

  const maxWithMore = Math.max(1, rowCap - 1);
  const moreH = Math.max(0, Number(moreHeight) || 0);
  let visibleRows = 0;
  let running = 0;
  for (let i = 0; i < Math.min(total - 1, maxWithMore); i += 1) {
    const nextRunning = running + heights[i] + (i > 0 ? spacing : 0);
    const totalWithMore = nextRunning + spacing + moreH;
    if (totalWithMore <= heightCap || i === 0) {
      running = nextRunning;
      visibleRows = i + 1;
    } else {
      break;
    }
  }
  if (visibleRows < 1) visibleRows = 1;
  return { visibleRows, overflowLayers: Math.max(0, total - visibleRows) };
}

/**
 * Format the compact item-overflow pill text (`+N 项` / `+1 item` / `+N items`).
 */
export function formatOverlayMoreItems(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  return t(n === 1 ? 'overlays.moreItemsShortOne' : 'overlays.moreItemsShort', { count: n });
}

/**
 * Format the compact layer-overflow pill text (`+M 层` / `+1 layer` / `+M layers`).
 */
export function formatOverlayMoreLayers(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  return t(n === 1 ? 'overlays.moreLayersShortOne' : 'overlays.moreLayersShort', { count: n });
}

/**
 * Resolve the unified overlay projection for one ticket across all currently
 * enabled layers in project preference order:
 *  - `rows`: ordered enabled, non-empty layer rows preserving `layerId`,
 *    `label`, `source`, `isInteractive`, FULL `items` (interactive multi-select
 *    ordered by definition, NEVER truncated to 3), `note`, and `tooltipLines`
 *  - `active` / `activeLayerId`: first enabled layer carrying `active`
 *  - `badges` / `overflowCount`: legacy round-robin summary kept for
 *    compatibility with existing tests
 *  - `tooltipLines`: merged plain-text tooltip lines
 *  - `searchText`: searchable plain-text covering enabled `active`, all items,
 *    and notes
 */
export function resolveIssueOverlays(issue, { prefs = {}, layers = [] } = {}) {
  const layerMap = new Map();
  const orderedIds = [];
  for (const layer of layers ?? []) {
    if (!layer?.id) continue;
    layerMap.set(layer.id, layer);
    if (!orderedIds.includes(layer.id)) orderedIds.push(layer.id);
  }
  if (isRecord(issue?.overlays)) {
    for (const id of Object.keys(issue.overlays)) {
      if (id && !orderedIds.includes(id)) orderedIds.push(id);
    }
  }
  if (!orderedIds.length) {
    orderedIds.push('assessment');
  }

  let active = null;
  let activeLayerId = '';
  const rows = [];
  const perLayerBadges = [];
  const tooltipLines = [];
  const searchTerms = [];

  for (const layerId of orderedIds) {
    if (!isOverlayLayerEnabled(layerId, prefs, layers)) continue;
    const layer = layerMap.get(layerId) ?? null;
    const entry = isRecord(issue?.overlays) ? issue.overlays[layerId] : fallbackOverlayEntry(issue, layerId);
    if (!isRecord(entry)) continue;

    let layerActive = null;
    if (isRecord(entry.active) && entry.active.label) {
      layerActive = {
        label: String(entry.active.label),
        tone: normalizeTone(entry.active.tone || 'accent'),
        ...(entry.active.tooltip ? { tooltip: String(entry.active.tooltip) } : {}),
      };
      if (!active) {
        active = layerActive;
        activeLayerId = layerId;
      }
    }

    const interactiveItems = buildInteractiveRowItems(entry, layer);
    const rawInteractiveItems = Array.isArray(entry.interactive?.items)
      ? entry.interactive.items.filter(item => isRecord(item) && item.label)
      : [];
    const staticBadges = interactiveItems.length
      ? stripTrailingInteractiveBadges(entry.badges, rawInteractiveItems)
      : (Array.isArray(entry.badges) ? entry.badges.filter(b => isRecord(b) && b.label) : []);

    const rowItems = [];
    for (const badge of staticBadges) {
      const label = String(badge.label);
      const tone = normalizeTone(badge.tone);
      rowItems.push({ label, tone, removed: false, interactive: false });
      searchTerms.push(label);
    }
    for (const item of interactiveItems) {
      rowItems.push(item);
      searchTerms.push(item.label);
    }

    const layerNote = typeof entry.interactive?.note === 'string' ? entry.interactive.note.trim() : '';
    if (layerNote) searchTerms.push(layerNote);

    const rowTooltipLines = [];
    if (Array.isArray(entry.tooltipLines)) {
      for (const line of entry.tooltipLines) {
        const text = String(line ?? '').trim();
        if (!text) continue;
        if (!rowTooltipLines.includes(text)) rowTooltipLines.push(text);
        if (!tooltipLines.includes(text)) tooltipLines.push(text);
      }
    }
    if (layerNote && !rowTooltipLines.includes(layerNote)) {
      rowTooltipLines.push(layerNote);
      if (!tooltipLines.includes(layerNote)) tooltipLines.push(layerNote);
    }

    if (rowItems.length) {
      rows.push({
        layerId,
        label: String(layer?.label || layerId),
        source: String(layer?.source || ''),
        isInteractive: Boolean(layer?.interactive || entry.interactive),
        active: layerActive,
        items: rowItems,
        note: layerNote,
        tooltipLines: rowTooltipLines,
        multiOnSingle: Boolean(entry.interactive?.multiOnSingle),
      });
      perLayerBadges.push(rowItems.map(({ label, tone }) => ({ label, tone })));
    }
  }

  if (active?.label) searchTerms.unshift(active.label);

  // Keep legacy round-robin projection for compatibility with existing callers.
  const badges = [];
  const overflowLabels = [];
  const cursors = perLayerBadges.map(() => 0);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let i = 0; i < perLayerBadges.length; i += 1) {
      const queue = perLayerBadges[i];
      if (cursors[i] >= queue.length) continue;
      const next = queue[cursors[i]];
      cursors[i] += 1;
      progressed = true;
      if (badges.length < OVERLAY_CARD_MAX_BADGES) {
        badges.push(next);
      } else {
        overflowLabels.push(next.label);
      }
    }
  }

  if (overflowLabels.length && tooltipLines.length < OVERLAY_MAX_TOOLTIP_LINES) {
    const moreLine = t('overlays.moreBadgesTooltip', { items: overflowLabels.join(' · ') });
    if (moreLine && !tooltipLines.includes(moreLine)) tooltipLines.push(moreLine);
  }

  return {
    active,
    activeLayerId,
    badges,
    overflowCount: overflowLabels.length,
    tooltipLines,
    searchText: searchTerms.join(' '),
    rows,
  };
}

/**
 * Render unified, ordered, non-empty overlay rows shared by list cards and
 * dependency graph nodes. All items are rendered untruncated in the DOM; the
 * live layout pass measures actual widths/heights to toggle `hidden` and fill
 * the accessible `+N items` and `+M layers` buttons without inline styles.
 */
export function overlayRowsMarkup(rows = [], { compact = false, projectId = '', issuePath = '' } = {}) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const detailAttrs = projectId && issuePath
    ? ' data-doc="' + esc(issuePath) + '" data-project="' + esc(projectId) + '" data-detail-type="issue"'
    : '';
  const rowHtml = rows.map(row => {
    const itemSummary = row.items.map(item => item.removed ? `${item.label} (${t('overlays.interactive.removedTag')})` : item.label).join(' · ');
    const rowTitleParts = [`${row.label}: ${itemSummary}`];
    if (row.note) rowTitleParts.push(row.note);
    const rowTitle = rowTitleParts.join('\n');
    const itemsHtml = row.items.map(item => {
      const itemTitle = item.removed
        ? `${item.label} · ${t('overlays.interactive.removedTag')}`
        : item.label;
      return '<span class="badge overlay-badge overlay-tone-' + esc(normalizeTone(item.tone)) +
        ' issue-overlay-item' + (item.removed ? ' is-removed' : '') + '"' +
        ' data-overlay-item-label="' + esc(item.label) + '"' +
        ' title="' + esc(itemTitle) + '">' + esc(item.label) + '</span>';
    }).join('');
    const moreBtn = row.items.length > 1
      ? '<button type="button" class="badge overlay-badge overlay-overflow overlay-tone-neutral issue-overlay-more"' +
        ' data-overlay-row-more="' + esc(row.layerId) + '" data-overflow-kind="items"' + detailAttrs + ' hidden></button>'
      : '';
    return '<div class="issue-overlay-row" data-overlay-row="' + esc(row.layerId) + '"' +
      ' data-overlay-row-label="' + esc(row.label) + '" title="' + esc(rowTitle) + '">' +
      '<span class="issue-overlay-row-label">' + esc(row.label) + '</span>' +
      itemsHtml + moreBtn + '</div>';
  }).join('');
  const layersMoreBtn = rows.length > 1
    ? '<button type="button" class="badge overlay-badge overlay-layers-overflow overlay-tone-neutral issue-overlay-layers-more"' +
      ' data-overlay-layers-more="true" data-overflow-kind="layers"' + detailAttrs + ' hidden></button>'
    : '';
  return '<div class="issue-overlays' + (compact ? ' is-compact' : '') + '"' +
    ' data-overlay-rows="true" data-overlay-variant="' + (compact ? 'graph' : 'card') + '">' +
    rowHtml + layersMoreBtn + '</div>';
}

export function overlayActiveMarkup(active) {
  if (!active?.label) return '';
  return '<span class="badge overlay-active overlay-tone-' + esc(normalizeTone(active.tone)) + '">' + esc(active.label) + '</span>';
}

export function overlayBadgesMarkup(badges, overflowCount = 0) {
  if (!Array.isArray(badges) || !badges.length) return '';
  const items = badges.slice(0, OVERLAY_CARD_MAX_BADGES).map(badge =>
    '<span class="badge overlay-badge overlay-tone-' + esc(normalizeTone(badge.tone)) + '">' + esc(badge.label) + '</span>',
  );
  const overflow = Number(overflowCount) > 0 ? Math.floor(Number(overflowCount)) : 0;
  if (overflow > 0) {
    items.push('<span class="badge overlay-badge overlay-overflow overlay-tone-neutral" title="' + esc(t('overlays.overflowHint', { count: overflow })) + '">+' + overflow + '</span>');
  }
  return '<div class="issue-overlays">' + items.join('') + '</div>';
}

/**
 * Render feature-level and project-level overlay diagnostics (for example
 * stale companion files or custom JSON warnings) for currently enabled layers.
 */
export function overlayDiagnosticsMarkup(feature, { prefs = {}, layers = [], project = null } = {}) {
  const combined = [];
  if (feature) {
    let diagnostics = Array.isArray(feature.overlayDiagnostics) ? feature.overlayDiagnostics : [];
    if (!diagnostics.length && feature.assessment?.reason) {
      diagnostics = [{
        layerId: 'assessment',
        tone: feature.assessment.status === 'stale' ? 'warn' : 'danger',
        text: t('assessment.diagnostics.' + feature.assessment.reason),
      }];
    }
    combined.push(...diagnostics);
  }
  if (Array.isArray(project?.overlayDiagnostics)) {
    combined.push(...project.overlayDiagnostics);
  }
  const seen = new Set();
  const visible = combined.filter(item => {
    if (!item?.layerId || !item?.text) return false;
    if (!isOverlayLayerEnabled(item.layerId, prefs, layers)) return false;
    const key = item.layerId + '\0' + item.text;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!visible.length) return '';
  return visible.map(item =>
    '<p class="overlay-diagnostic overlay-tone-' + esc(normalizeTone(item.tone)) + '" role="status">' + esc(item.text) + '</p>',
  ).join('');
}

function layerSourceLabel(source) {
  if (source === 'user') return t('overlays.sourceUser');
  if (source === 'project') return t('overlays.sourceProject');
  return '';
}

/**
 * Render the single header trigger and lightweight checkbox popover for
 * toggling ticket overlay layers and opening the onboarding guide. Always
 * stays visible even with zero configured layers so users can discover how
 * to add declarative overlays without pre-populating any defaults.
 */
export function overlayMenuMarkup(layers = [], prefs = {}, open = false) {
  const list = Array.isArray(layers) ? layers : [];
  const enabledCount = list.filter(layer => isOverlayLayerEnabled(layer.id, prefs, list)).length;
  const canReorder = list.length > 1;
  const items = list.length
    ? list.map((layer, index) => {
      const enabled = isOverlayLayerEnabled(layer.id, prefs, list);
      const sourceText = layerSourceLabel(layer.source);
      const moveControls = canReorder
        ? '<span class="overlay-menu-moves">' +
          '<button type="button" class="overlay-menu-move" data-overlay-layer-move="' + esc(layer.id) + '" data-overlay-move-dir="up"' +
          ' aria-label="' + esc(t('overlays.moveUp', { label: layer.label })) + '" title="' + esc(t('overlays.moveUp', { label: layer.label })) + '"' +
          (index === 0 ? ' disabled' : '') + '>' + uiIcon('arrow-up') + '</button>' +
          '<button type="button" class="overlay-menu-move" data-overlay-layer-move="' + esc(layer.id) + '" data-overlay-move-dir="down"' +
          ' aria-label="' + esc(t('overlays.moveDown', { label: layer.label })) + '" title="' + esc(t('overlays.moveDown', { label: layer.label })) + '"' +
          (index === list.length - 1 ? ' disabled' : '') + '>' + uiIcon('arrow-down') + '</button>' +
          '</span>'
        : '';
      return '<div class="overlay-menu-row" role="none" data-overlay-menu-row="' + esc(layer.id) + '">' +
        '<button type="button" class="overlay-menu-item" role="menuitemcheckbox" aria-checked="' + enabled + '" data-overlay-layer-toggle="' + esc(layer.id) + '">' +
        '<span class="overlay-menu-check" aria-hidden="true">' + (enabled ? '✓' : '') + '</span>' +
        '<span class="overlay-menu-label">' + esc(layer.label) + '</span>' +
        (sourceText ? '<span class="overlay-menu-source">' + esc(sourceText) + '</span>' : '') +
        '</button>' +
        moveControls +
        '</div>';
    }).join('')
    : '<p class="overlay-menu-empty hint">' + esc(t('overlays.emptyHint')) + '</p>';
  return '<div class="overlay-menu-wrap" data-overlay-menu-wrap="true">' +
    '<button type="button" class="button overlay-menu-trigger" data-overlay-menu-toggle="true" aria-haspopup="menu" aria-expanded="' + Boolean(open) + '" aria-controls="overlay-menu-popover">' +
    '<span>' + esc(t('overlays.toggle')) + '</span>' +
    (list.length ? '<span class="overlay-menu-count">' + enabledCount + '/' + list.length + '</span>' : '') +
    '</button>' +
    '<div id="overlay-menu-popover" class="panel overlay-menu-popover" role="menu" aria-label="' + esc(t('overlays.menuAria')) + '"' + (open ? '' : ' hidden') + '>' +
    '<p class="overlay-menu-title">' + esc(t('overlays.menuTitle')) + '</p>' +
    '<div class="overlay-menu-list">' + items + '</div>' +
    '<div class="overlay-menu-foot">' +
    '<button type="button" class="overlay-menu-action" role="menuitem" data-overlay-custom-guide="true">' + esc(t('overlays.customGuideAction')) + '</button>' +
    '</div>' +
    '</div></div>';
}

export const CUSTOM_OVERLAY_SAMPLE_JSON = JSON.stringify({
  schemaVersion: 1,
  id: 'sprint-plan',
  label: '迭代排期',
  defaultEnabled: true,
  tickets: {
    '.scratch/alpha/issues/01-example.md': {
      active: { label: '本周重点', tone: 'info' },
      badges: [
        { label: 'P0', tone: 'danger' },
        { label: '预计 2h', tone: 'neutral' },
      ],
      tooltipLines: ['负责人：小王 · 目标周五前合入'],
      dockSections: [
        {
          title: '排期与备注',
          kv: [
            { label: '优先级', value: 'P0', tone: 'danger' },
            { label: '负责人', value: '小王' },
          ],
          list: ['接口契约已确认', '合入前补齐回归用例'],
        },
      ],
    },
  },
}, null, 2);

const CUSTOM_OVERLAY_SAMPLE_JSON_EN = JSON.stringify({
  schemaVersion: 1,
  id: 'sprint-plan',
  label: 'Sprint Plan',
  defaultEnabled: true,
  tickets: {
    '.scratch/alpha/issues/01-example.md': {
      active: { label: 'This week', tone: 'info' },
      badges: [
        { label: 'P0', tone: 'danger' },
        { label: 'Est. 2h', tone: 'neutral' },
      ],
      tooltipLines: ['Owner: Alex · Target Friday'],
      dockSections: [
        {
          title: 'Schedule & Notes',
          kv: [
            { label: 'Priority', value: 'P0', tone: 'danger' },
            { label: 'Owner', value: 'Alex' },
          ],
          list: ['API contract confirmed', 'Run regression checks before merge'],
        },
      ],
    },
  },
}, null, 2);

export const INTERACTIVE_OVERLAY_SAMPLE_JSON = JSON.stringify({
  schemaVersion: 1,
  id: 'work-focus',
  label: '推进与关注',
  defaultEnabled: true,
  interactive: {
    selection: 'multiple',
    options: [
      { id: 'in-progress', label: '推进中', tone: 'accent' },
      { id: 'needs-review', label: '待复核', tone: 'warn' },
      { id: 'blocked-external', label: '外部阻塞', tone: 'danger' },
    ],
    allowNote: true,
    autoClearWhen: ['complete', 'cancelled'],
  },
}, null, 2);

const INTERACTIVE_OVERLAY_SAMPLE_JSON_EN = JSON.stringify({
  schemaVersion: 1,
  id: 'work-focus',
  label: 'Focus & Review',
  defaultEnabled: true,
  interactive: {
    selection: 'multiple',
    options: [
      { id: 'in-progress', label: 'In progress', tone: 'accent' },
      { id: 'needs-review', label: 'Needs review', tone: 'warn' },
      { id: 'blocked-external', label: 'External block', tone: 'danger' },
    ],
    allowNote: true,
    autoClearWhen: ['complete', 'cancelled'],
  },
}, null, 2);

export function customOverlaySampleJson(locale = 'zh-CN') {
  return locale === 'en' ? CUSTOM_OVERLAY_SAMPLE_JSON_EN : CUSTOM_OVERLAY_SAMPLE_JSON;
}

export function interactiveOverlaySampleJson(locale = 'zh-CN') {
  return locale === 'en' ? INTERACTIVE_OVERLAY_SAMPLE_JSON_EN : INTERACTIVE_OVERLAY_SAMPLE_JSON;
}

/**
 * Build a ready-to-paste prompt for any AI assistant so users can generate a
 * valid read-only or interactive overlay JSON file targeting either the
 * user-level or project-level directory.
 */
export function buildCustomOverlayAiPrompt({
  projectName = '',
  targetMode = 'project',
  layerKind = 'readonly',
  locale = 'zh-CN',
} = {}) {
  const isUser = targetMode === 'user';
  const isInteractive = layerKind === 'interactive';
  const targetPath = isUser
    ? '~/.matt-deck/overlays/<layer-name>.json'
    : '<projectRoot>/.matt-deck/overlays/<layer-name>.json';
  const ticketKeyHint = '.scratch/<feature>/issues/<NN>-<slug>.md';
  const key = isInteractive
    ? (isUser ? 'overlays.guide.aiPromptUserInteractive' : 'overlays.guide.aiPromptProjectInteractive')
    : (isUser ? 'overlays.guide.aiPromptUser' : 'overlays.guide.aiPromptProject');
  return t(key, {
    project: projectName || t('overlays.guide.currentProject', undefined, locale),
    targetPath,
    ticketKeyHint,
    sample: isInteractive ? interactiveOverlaySampleJson(locale) : customOverlaySampleJson(locale),
  }, locale);
}

/**
 * Build the self-contained offline handbook that a maintainer can copy to a
 * workspace agent so it can safely read effective definitions and maintain
 * per-project `*.deck-state.json` files while Matt Deck is closed.
 */
export function buildOverlayAgentHandbook({
  projectName = '',
  locale = 'zh-CN',
} = {}) {
  return t('overlays.guide.commitLock', undefined, locale) + '\n\n' + t('overlays.guide.agentHandbook', {
    project: projectName || t('overlays.guide.currentProject', undefined, locale),
  }, locale);
}

function migrationPreviewMarkup(preview, locale) {
  if (!preview || !preview.ok) return '';
  if (!preview.hasAnyLegacy) {
    return '<p class="hint overlay-migration-empty">' + esc(t('overlays.guide.migrationEmpty', undefined, locale)) + '</p>';
  }

  const blocks = [];
  const warning = value => '<li class="overlay-tone-warn">' + esc(value) + '</li>';
  const omitted = entries => (entries ?? []).map(item =>
    warning(t('overlays.guide.migrationOmitted', { key: item.rawKey }, locale))).join('');
  const ws = preview.workState;
  if (ws?.found) {
    const details = [];
    if (ws.overlayFileError) {
      details.push('<p class="overlay-diagnostic overlay-tone-danger">' + esc(t('overlays.guide.migrationOverlayCorrupted', undefined, locale)) + '</p>');
    } else {
      details.push('<p class="hint">' + esc(t('overlays.guide.migrationWorkStateSummary', {
        migratable: ws.migratableTickets?.length ?? 0,
        already: ws.alreadyMigrated?.length ?? 0,
        conflicts: ws.selectionConflicts?.length ?? 0,
        ambiguous: ws.ambiguousTickets?.length ?? 0,
        unmatched: ws.unmatchedTickets?.length ?? 0,
      }, locale)) + '</p>');
    }
    if (Array.isArray(ws.definitionConflicts) && ws.definitionConflicts.length) {
      details.push('<p class="overlay-diagnostic overlay-tone-warn">' + esc(t('overlays.guide.migrationDefConflict', {
        paths: ws.definitionConflicts.map(item => `${item.scope}: ${item.file}`).join(', '),
      }, locale)) + '</p>');
    }
    if (ws.stateFileError) {
      details.push('<p class="overlay-diagnostic overlay-tone-danger">' + esc(t('overlays.guide.migrationStateCorrupted', {
        path: ws.targetStateRelPath || `${preview.layerId}.deck-state.json`,
      }, locale)) + '</p>');
    }
    if (Array.isArray(ws.selectionConflicts) && ws.selectionConflicts.length) {
      details.push('<ul class="overlay-migration-list">' + ws.selectionConflicts.map(item =>
        '<li class="overlay-tone-warn">' + esc(t('overlays.guide.migrationSelectionConflict', { path: item.path }, locale)) + '</li>',
      ).join('') + '</ul>');
    }
    if (Array.isArray(ws.ambiguousTickets) && ws.ambiguousTickets.length) {
      details.push('<ul class="overlay-migration-list">' + ws.ambiguousTickets.map(item =>
        '<li class="overlay-tone-warn">' + esc(t('overlays.guide.migrationAmbiguousKey', {
          key: item.rawKey,
          candidates: (item.candidates ?? []).join(', '),
        }, locale)) + '</li>',
      ).join('') + '</ul>');
    }
    if (ws.unmatchedTickets?.length) details.push('<ul>' + omitted(ws.unmatchedTickets) + '</ul>');
    const copyBtns = [];
    if (ws.definitionJson) {
      copyBtns.push('<button type="button" class="button" data-copy="' + esc(ws.definitionJson) + '">' + esc(t('overlays.guide.migrationCopyDef', undefined, locale)) + '</button>');
    }
    if (ws.stateJson) {
      copyBtns.push('<button type="button" class="button" data-copy="' + esc(ws.stateJson) + '">' + esc(t('overlays.guide.migrationCopyState', undefined, locale)) + '</button>');
    }
    if (copyBtns.length) {
      details.push('<div class="overlay-guide-actions">' + copyBtns.join('') + '</div>');
    }
    blocks.push('<div class="overlay-migration-block"><h4>' + esc(t('overlays.guide.migrationWorkStateTitle', undefined, locale)) + '</h4>' + details.join('') + '</div>');
  }

  const ro = preview.readOnly;
  if (ro?.found) {
    const details = [];
    if (ro.invalidFiles?.length) details.push('<ul>' + ro.invalidFiles.map(item =>
      warning(t('overlays.guide.migrationOmitted', { key: item.source + ' (' + item.code + ')' }, locale))).join('') + '</ul>');
    if (Array.isArray(ro.duplicateIdConflicts) && ro.duplicateIdConflicts.length) {
      details.push('<ul class="overlay-migration-list">' + ro.duplicateIdConflicts.map(item =>
        '<li class="overlay-tone-warn">' + esc(t('overlays.guide.migrationDuplicateId', {
          id: item.layerId,
          sources: (item.sources ?? []).join(' / '),
        }, locale)) + '</li>',
      ).join('') + '</ul>');
    }
    if (Array.isArray(ro.items) && ro.items.length) {
      details.push('<ul class="overlay-migration-list">' + ro.items.map(item => {
        const line = '<span>' + esc(t('overlays.guide.migrationReadOnlyItem', {
          source: item.source,
          target: item.targetRelPath,
          count: item.convertedCount ?? 0,
        }, locale)) + '</span>';
        const conflictNote = item.hasTargetConflict
          ? ' <em class="overlay-tone-warn">' + esc(t('overlays.guide.migrationTargetConflict', undefined, locale)) + '</em>'
          : '';
        const copyBtn = item.convertedJson
          ? ' <button type="button" class="link" data-copy="' + esc(item.convertedJson) + '">' + esc(t('overlays.guide.migrationCopyConverted', undefined, locale)) + '</button>'
          : '';
        const errors = omitted(item.unmatchedTickets) + (item.ambiguousTickets ?? []).map(entry =>
          warning(t('overlays.guide.migrationAmbiguousKey', {
            key: entry.rawKey, candidates: entry.candidates.join(' / '),
          }, locale))).join('') + (item.invalidCount ? warning(t('overlays.guide.migrationInvalidRows', { count: item.invalidCount }, locale)) : '');
        return '<li>' + line + conflictNote + copyBtn + (errors ? '<ul>' + errors + '</ul>' : '') + '</li>';
      }).join('') + '</ul>');
    }
    blocks.push('<div class="overlay-migration-block"><h4>' + esc(t('overlays.guide.migrationReadOnlyTitle', undefined, locale)) + '</h4>' + details.join('') + '</div>');
  }

  const hasExportable = Boolean((ws?.found && (ws.definitionJson || ws.stateJson)) || (ro?.items ?? []).some(i => i?.convertedJson));
  const exportAction = hasExportable
    ? '<div class="overlay-guide-actions"><button type="button" class="button primary" data-overlay-migration-export="true">' + esc(t('overlays.guide.migrationExportButton', undefined, locale)) + '</button></div>'
    : '';

  return '<div class="overlay-migration-preview">' + blocks.join('') + exportAction + '</div>';
}

/**
 * Render the onboarding guide modal for declarative two-tier overlay
 * definitions, clearly distinguishing read-only info from interactive marks,
 * explaining whole-layer override precedence, providing copyable AI prompts,
 * loadable samples, the offline workspace agent handbook, and explicit legacy
 * migration controls.
 */
export function customOverlayGuideDialogMarkup({
  project = null,
  diagnostics = [],
  locale = 'zh-CN',
  desktopCapable = false,
  migrationPreview = null,
  migrationNotice = null,
} = {}) {
  const projectPromptReadOnly = buildCustomOverlayAiPrompt({
    projectName: project?.name,
    targetMode: 'project',
    layerKind: 'readonly',
    locale,
  });
  const userPromptReadOnly = buildCustomOverlayAiPrompt({
    projectName: project?.name,
    targetMode: 'user',
    layerKind: 'readonly',
    locale,
  });
  const projectPromptInteractive = buildCustomOverlayAiPrompt({
    projectName: project?.name,
    targetMode: 'project',
    layerKind: 'interactive',
    locale,
  });
  const userPromptInteractive = buildCustomOverlayAiPrompt({
    projectName: project?.name,
    targetMode: 'user',
    layerKind: 'interactive',
    locale,
  });
  const readonlySample = customOverlaySampleJson(locale);
  const interactiveSample = interactiveOverlaySampleJson(locale);
  const handbook = buildOverlayAgentHandbook({ projectName: project?.name, locale });

  const diagHtml = Array.isArray(diagnostics) && diagnostics.length
    ? '<section class="overlay-guide-block overlay-guide-diags"><h3>' + esc(t('overlays.guide.diagnosticsTitle', undefined, locale)) + '</h3><ul>' +
      diagnostics.map(item => '<li class="overlay-tone-' + esc(normalizeTone(item.tone)) + '">' + esc(item.text) + '</li>').join('') +
      '</ul></section>'
    : '';

  let migrationControls = '';
  if (!desktopCapable) {
    migrationControls = '<p class="hint">' + esc(t('overlays.guide.migrationBrowserNote', undefined, locale)) + '</p>';
  } else if (!project) {
    migrationControls = '<p class="hint">' + esc(t('overlays.guide.migrationNoProjectNote', undefined, locale)) + '</p>';
  } else if (project.isDemo) {
    migrationControls = '<p class="hint">' + esc(t('overlays.guide.migrationDemoNote', undefined, locale)) + '</p>';
  } else {
    migrationControls = '<div class="overlay-guide-actions">' +
      '<button type="button" class="button" data-overlay-migration-preview="true">' + esc(t('overlays.guide.migrationPreviewButton', undefined, locale)) + '</button>' +
      '</div>' +
      (migrationNotice?.text
        ? '<p class="overlay-diagnostic overlay-tone-' + esc(normalizeTone(migrationNotice.tone || 'info')) + '" role="status">' + esc(migrationNotice.text) + '</p>'
        : '') +
      migrationPreviewMarkup(migrationPreview, locale);
  }

  return '<div class="form overlay-dialog overlay-guide-dialog">' +
    '<h2>' + esc(t('overlays.guide.title', undefined, locale)) + '</h2>' +
    '<p class="hint">' + esc(t('overlays.guide.intro', undefined, locale)) + '</p>' +
    '<div class="overlay-guide-cards">' +
    '<section class="overlay-guide-card">' +
    '<h3>' + esc(t('overlays.guide.userOptionTitle', undefined, locale)) + '</h3>' +
    '<p>' + esc(t('overlays.guide.userOptionDesc', undefined, locale)) + '</p>' +
    '<code class="overlay-guide-path">~/.matt-deck/overlays/&lt;name&gt;.json</code>' +
    '<div class="overlay-guide-actions">' +
    '<button type="button" class="button primary" data-copy="' + esc(userPromptReadOnly) + '">' + esc(t('overlays.guide.copyAiPromptUser', undefined, locale)) + '</button>' +
    '<button type="button" class="button" data-copy="' + esc(userPromptInteractive) + '">' + esc(t('overlays.guide.copyAiPromptUserInteractive', undefined, locale)) + '</button>' +
    '</div></section>' +
    '<section class="overlay-guide-card">' +
    '<h3>' + esc(t('overlays.guide.projectOptionTitle', undefined, locale)) + '</h3>' +
    '<p>' + esc(t('overlays.guide.projectOptionDesc', undefined, locale)) + '</p>' +
    '<code class="overlay-guide-path">&lt;projectRoot&gt;/.matt-deck/overlays/&lt;name&gt;.json</code>' +
    '<div class="overlay-guide-actions">' +
    '<button type="button" class="button primary" data-copy="' + esc(projectPromptReadOnly) + '">' + esc(t('overlays.guide.copyAiPromptProject', undefined, locale)) + '</button>' +
    '<button type="button" class="button" data-copy="' + esc(projectPromptInteractive) + '">' + esc(t('overlays.guide.copyAiPromptProjectInteractive', undefined, locale)) + '</button>' +
    '</div></section>' +
    '</div>' +
    '<p class="hint">' + esc(t('overlays.guide.precedenceNote', undefined, locale)) + '</p>' +
    '<p class="hint">' + esc(t('overlays.guide.gitignoreNote', undefined, locale)) + '</p>' +
    '<details class="overlay-guide-sample">' +
    '<summary>' + esc(t('overlays.guide.sampleSummary', undefined, locale)) + '</summary>' +
    '<pre><code>' + esc(readonlySample) + '</code></pre>' +
    '<button type="button" class="button" data-copy="' + esc(readonlySample) + '">' + esc(t('overlays.guide.copySample', undefined, locale)) + '</button>' +
    '</details>' +
    '<details class="overlay-guide-sample">' +
    '<summary>' + esc(t('overlays.guide.interactiveSampleSummary', undefined, locale)) + '</summary>' +
    '<p class="hint">' + esc(t('overlays.guide.interactiveSampleHint', undefined, locale)) + '</p>' +
    '<pre><code>' + esc(interactiveSample) + '</code></pre>' +
    '<button type="button" class="button" data-copy="' + esc(interactiveSample) + '">' + esc(t('overlays.guide.copyInteractiveSample', undefined, locale)) + '</button>' +
    '</details>' +
    '<details class="overlay-guide-sample">' +
    '<summary>' + esc(t('overlays.guide.handbookSummary', undefined, locale)) + '</summary>' +
    '<p class="hint">' + esc(t('overlays.guide.handbookHint', undefined, locale)) + '</p>' +
    '<pre><code>' + esc(handbook) + '</code></pre>' +
    '<button type="button" class="button primary" data-copy="' + esc(handbook) + '">' + esc(t('overlays.guide.copyHandbook', undefined, locale)) + '</button>' +
    '</details>' +
    '<section class="overlay-guide-block overlay-guide-migration">' +
    '<h3>' + esc(t('overlays.guide.migrationTitle', undefined, locale)) + '</h3>' +
    '<p class="hint">' + esc(t('overlays.guide.migrationNote', undefined, locale)) + '</p>' +
    migrationControls +
    '</section>' +
    diagHtml +
    '<div class="form-actions">' +
    '<button type="button" class="button primary" data-dismiss="editor">' + esc(t('common.close', undefined, locale)) + '</button>' +
    '</div></div>';
}
