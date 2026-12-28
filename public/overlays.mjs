import { t } from './i18n.mjs';

export const OVERLAY_PREFS_STORAGE_KEY = 'matt-ticket-overlays';
export const LEGACY_ASSESSMENT_STORAGE_KEY = 'matt-show-assessment';
export const OVERLAY_CARD_MAX_BADGES = 3;
export const OVERLAY_MAX_TOOLTIP_LINES = 6;
export const OVERLAY_MAX_WORK_STATES = 6;
export const OVERLAY_TONES = Object.freeze(['neutral', 'info', 'warn', 'danger', 'accent']);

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
      if (id && id !== '__proto__' && typeof enabled === 'boolean') clean[id] = enabled;
    }
    storage.setItem(OVERLAY_PREFS_STORAGE_KEY, JSON.stringify(clean));
    if (Object.hasOwn(clean, 'assessment')) {
      storage.setItem(LEGACY_ASSESSMENT_STORAGE_KEY, String(clean.assessment));
    }
  } catch { /* local preference unavailable */ }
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
 * List the overlay layers available for one project. Prefers the backend
 * `project.overlayLayers` catalog and falls back cleanly for lightweight unit
 * test fixtures that build a project object without running `/api/deck`.
 */
export function projectOverlayLayers(project, prefs = {}) {
  if (!project || project.error) return [];
  if (Array.isArray(project.overlayLayers) && project.overlayLayers.length) {
    return project.overlayLayers;
  }
  const layers = [
    {
      id: 'in-progress',
      label: t('overlays.layers.inProgress'),
      defaultEnabled: true,
      kind: 'local-interactive',
    },
  ];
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
    });
  }
  return layers;
}

/**
 * Fallback projection for synthetic unit-test tickets that do not yet carry
 * `issue.overlays` from the backend protocol.
 */
function fallbackOverlayEntry(issue, layerId) {
  if (!issue || issue.overlays) return null;
  if (layerId === 'in-progress') {
    if (!issue.inProgress || issue.complete || issue.cancelled) return null;
    const note = String(issue.inProgress.note ?? '').trim();
    const label = String(issue.inProgress.label ?? '').trim() || t('ticketInProgress.badge');
    const tone = normalizeTone(issue.inProgress.tone || 'accent');
    return {
      active: { label, tone, ...(note ? { tooltip: note } : {}) },
      ...(note ? { tooltipLines: [note] } : {}),
    };
  }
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

/**
 * Resolve the bounded card/graph overlay slots for one ticket across all
 * currently enabled layers:
 *  - at most 1 `active` slot (local work state always takes priority over
 *    read-only custom layers)
 *  - at most 3 `badges` across all enabled layers combined, allocated fairly
 *    via round-robin so every enabled layer gets at least 1 visible badge
 *    before remaining slots are filled in layer order
 *  - `overflowCount` reporting how many badges were folded into `+N`
 *  - merged plain-text `tooltipLines` (including folded badge labels)
 *  - searchable plain-text string covering enabled `active` and all badges
 */
export function resolveIssueOverlays(issue, { prefs = {}, layers = [] } = {}) {
  const orderedIds = [];
  for (const layer of layers ?? []) {
    if (layer?.id && !orderedIds.includes(layer.id)) orderedIds.push(layer.id);
  }
  if (isRecord(issue?.overlays)) {
    for (const id of Object.keys(issue.overlays)) {
      if (id && !orderedIds.includes(id)) orderedIds.push(id);
    }
  }
  if (!orderedIds.length) {
    orderedIds.push('in-progress', 'assessment');
  }

  let localActive = null;
  let fallbackActive = null;
  let fallbackActiveLayerId = '';
  const perLayerBadges = [];
  const tooltipLines = [];
  const searchTerms = [];

  for (const layerId of orderedIds) {
    if (!isOverlayLayerEnabled(layerId, prefs, layers)) continue;
    const entry = isRecord(issue?.overlays) ? issue.overlays[layerId] : fallbackOverlayEntry(issue, layerId);
    if (!isRecord(entry)) continue;

    if (isRecord(entry.active) && entry.active.label) {
      const candidate = {
        label: String(entry.active.label),
        tone: normalizeTone(entry.active.tone || 'accent'),
        ...(entry.active.tooltip ? { tooltip: String(entry.active.tooltip) } : {}),
      };
      if (layerId === 'in-progress') {
        localActive = candidate;
      } else if (!fallbackActive) {
        fallbackActive = candidate;
        fallbackActiveLayerId = layerId;
      }
    }

    if (Array.isArray(entry.badges) && entry.badges.length) {
      const queue = [];
      for (const badge of entry.badges) {
        if (!isRecord(badge) || !badge.label) continue;
        const label = String(badge.label);
        queue.push({ label, tone: normalizeTone(badge.tone) });
        searchTerms.push(label);
      }
      if (queue.length) perLayerBadges.push(queue);
    }

    if (Array.isArray(entry.tooltipLines)) {
      for (const line of entry.tooltipLines) {
        const text = String(line ?? '').trim();
        if (text && !tooltipLines.includes(text)) tooltipLines.push(text);
      }
    }
  }

  const active = localActive ?? fallbackActive;
  const activeLayerId = localActive ? 'in-progress' : (fallbackActive ? fallbackActiveLayerId : '');
  if (active?.label) searchTerms.unshift(active.label);

  // Round-robin allocation across enabled badge-carrying layers so a built-in
  // 3-badge layer (like assessments) never hides custom layer badges.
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
  };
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
  if (source === 'project') return t('overlays.sourceProject');
  if (source === 'local') return t('overlays.sourceLocal');
  if (source === 'both') return t('overlays.sourceBoth');
  return '';
}

/**
 * Render the single header trigger and lightweight checkbox popover for
 * toggling ticket overlay layers and opening management/custom-layer guides.
 */
export function overlayMenuMarkup(layers = [], prefs = {}, open = false) {
  if (!Array.isArray(layers) || !layers.length) return '';
  const enabledCount = layers.filter(layer => isOverlayLayerEnabled(layer.id, prefs, layers)).length;
  const items = layers.map(layer => {
    const enabled = isOverlayLayerEnabled(layer.id, prefs, layers);
    const sourceText = layerSourceLabel(layer.source);
    return '<button type="button" class="overlay-menu-item" role="menuitemcheckbox" aria-checked="' + enabled + '" data-overlay-layer-toggle="' + esc(layer.id) + '">' +
      '<span class="overlay-menu-check" aria-hidden="true">' + (enabled ? '✓' : '') + '</span>' +
      '<span class="overlay-menu-label">' + esc(layer.label) + '</span>' +
      (sourceText ? '<span class="overlay-menu-source">' + esc(sourceText) + '</span>' : '') +
      '</button>';
  }).join('');
  return '<div class="overlay-menu-wrap" data-overlay-menu-wrap="true">' +
    '<button type="button" class="button overlay-menu-trigger" data-overlay-menu-toggle="true" aria-haspopup="menu" aria-expanded="' + Boolean(open) + '" aria-controls="overlay-menu-popover">' +
    '<span>' + esc(t('overlays.toggle')) + '</span>' +
    '<span class="overlay-menu-count">' + enabledCount + '/' + layers.length + '</span>' +
    '</button>' +
    '<div id="overlay-menu-popover" class="panel overlay-menu-popover" role="menu" aria-label="' + esc(t('overlays.menuAria')) + '"' + (open ? '' : ' hidden') + '>' +
    '<p class="overlay-menu-title">' + esc(t('overlays.menuTitle')) + '</p>' +
    '<div class="overlay-menu-list">' + items + '</div>' +
    '<div class="overlay-menu-foot">' +
    '<button type="button" class="overlay-menu-action" role="menuitem" data-overlay-manage-states="true">' + esc(t('overlays.manageWorkStates')) + '</button>' +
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
    'issues/01-example.md': {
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
    'issues/01-example.md': {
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

export function customOverlaySampleJson(locale = 'zh-CN') {
  return locale === 'en' ? CUSTOM_OVERLAY_SAMPLE_JSON_EN : CUSTOM_OVERLAY_SAMPLE_JSON;
}

/**
 * Build a ready-to-paste prompt for any AI assistant so non-technical users
 * can generate a valid read-only overlay JSON file without writing JSON by hand.
 */
export function buildCustomOverlayAiPrompt({
  projectName = '',
  featureId = '',
  targetMode = 'project',
  localDir = '',
  locale = 'zh-CN',
} = {}) {
  const isLocal = targetMode === 'local';
  const featurePath = featureId && featureId !== '.' ? featureId : '.scratch/<feature>';
  const targetPath = isLocal
    ? (localDir ? localDir.replaceAll('\\', '/') + '/<layer-name>.json' : '<Matt Deck dataDir>/overlays/<projectId>/<layer-name>.json')
    : (featurePath + '/overlays/<layer-name>.json');
  const ticketKeyHint = isLocal
    ? (featurePath + '/issues/<NN>-<slug>.md')
    : 'issues/<NN>-<slug>.md';
  return t(isLocal ? 'overlays.guide.aiPromptLocal' : 'overlays.guide.aiPromptProject', {
    project: projectName || t('overlays.guide.currentProject', undefined, locale),
    targetPath,
    ticketKeyHint,
    sample: customOverlaySampleJson(locale),
  }, locale);
}

/**
 * Render one editable row of the global local work-state management dialog.
 */
export function workStateRowMarkup(item = {}, index = 0, total = 1) {
  const tone = normalizeTone(item.tone || 'accent');
  const toneOptions = OVERLAY_TONES.map(code =>
    '<option value="' + code + '"' + (code === tone ? ' selected' : '') + '>' + esc(t('overlays.tones.' + code)) + '</option>',
  ).join('');
  return '<div class="work-state-row" data-work-state-row="' + index + '">' +
    '<input type="hidden" name="state-id" value="' + esc(item.id || '') + '">' +
    '<span class="work-state-swatch overlay-tone-' + esc(tone) + '" aria-hidden="true"></span>' +
    '<input type="text" name="state-label" maxlength="32" required value="' + esc(item.label || '') + '" placeholder="' + esc(t('overlays.workStates.labelPlaceholder')) + '" aria-label="' + esc(t('overlays.workStates.labelAria')) + '">' +
    '<select name="state-tone" aria-label="' + esc(t('overlays.workStates.toneAria')) + '">' + toneOptions + '</select>' +
    '<button type="button" class="button work-state-remove" data-work-state-remove="true"' + (total <= 1 ? ' disabled' : '') + '>' + esc(t('overlays.workStates.remove')) + '</button>' +
    '</div>';
}

/**
 * Render the modal form for managing global local work states (1..6 items).
 */
export function workStatesDialogMarkup(workStates = []) {
  const list = Array.isArray(workStates) && workStates.length
    ? workStates.slice(0, OVERLAY_MAX_WORK_STATES)
    : [{ id: 'in-progress', label: t('ticketInProgress.badge'), tone: 'accent' }];
  const rows = list.map((item, index) => workStateRowMarkup(item, index, list.length)).join('');
  return '<form class="form overlay-dialog" data-work-states-form="true">' +
    '<h2>' + esc(t('overlays.workStates.title')) + '</h2>' +
    '<p class="hint">' + esc(t('overlays.workStates.hint')) + '</p>' +
    '<div class="work-state-list" data-work-state-list="true">' + rows + '</div>' +
    '<div class="work-state-toolbar">' +
    '<button type="button" class="button" data-work-state-add="true"' + (list.length >= OVERLAY_MAX_WORK_STATES ? ' disabled' : '') + '>' + esc(t('overlays.workStates.add')) + '</button>' +
    '<button type="button" class="button" data-work-state-reset="true">' + esc(t('overlays.workStates.reset')) + '</button>' +
    '</div>' +
    '<p class="form-error" role="alert"></p>' +
    '<div class="form-actions">' +
    '<button type="button" class="button" data-dismiss="editor">' + esc(t('common.cancel')) + '</button>' +
    '<button type="submit" class="button primary">' + esc(t('overlays.workStates.save')) + '</button>' +
    '</div></form>';
}

/**
 * Render the AI-friendly zero-hand-coding guide modal for custom read-only
 * declarative overlay JSON files.
 */
export function customOverlayGuideDialogMarkup({
  project = null,
  feature = null,
  isDesktop = false,
  localDir = '',
  diagnostics = [],
  locale = 'zh-CN',
} = {}) {
  const featurePath = feature?.id && feature.id !== '.' ? feature.id : '.scratch/<feature>';
  const projectPrompt = buildCustomOverlayAiPrompt({
    projectName: project?.name,
    featureId: feature?.id,
    targetMode: 'project',
    locale,
  });
  const localPrompt = buildCustomOverlayAiPrompt({
    projectName: project?.name,
    featureId: feature?.id,
    targetMode: 'local',
    localDir,
    locale,
  });
  const sample = customOverlaySampleJson(locale);
  const diagHtml = Array.isArray(diagnostics) && diagnostics.length
    ? '<section class="overlay-guide-block overlay-guide-diags"><h3>' + esc(t('overlays.guide.diagnosticsTitle')) + '</h3><ul>' +
      diagnostics.map(item => '<li class="overlay-tone-' + esc(normalizeTone(item.tone)) + '">' + esc(item.text) + '</li>').join('') +
      '</ul></section>'
    : '';

  return '<div class="form overlay-dialog overlay-guide-dialog">' +
    '<h2>' + esc(t('overlays.guide.title')) + '</h2>' +
    '<p class="hint">' + esc(t('overlays.guide.intro')) + '</p>' +
    '<div class="overlay-guide-cards">' +
    '<section class="overlay-guide-card">' +
    '<h3>' + esc(t('overlays.guide.projectOptionTitle')) + '</h3>' +
    '<p>' + esc(t('overlays.guide.projectOptionDesc')) + '</p>' +
    '<code class="overlay-guide-path">' + esc(featurePath + '/overlays/<name>.json') + '</code>' +
    '<div class="overlay-guide-actions">' +
    '<button type="button" class="button primary" data-copy="' + esc(projectPrompt) + '">' + esc(t('overlays.guide.copyAiPromptProject')) + '</button>' +
    '</div></section>' +
    '<section class="overlay-guide-card">' +
    '<h3>' + esc(t('overlays.guide.localOptionTitle')) + '</h3>' +
    '<p>' + esc(t('overlays.guide.localOptionDesc')) + '</p>' +
    (localDir ? '<code class="overlay-guide-path">' + esc(localDir) + '</code>' : '') +
    '<div class="overlay-guide-actions">' +
    '<button type="button" class="button primary" data-copy="' + esc(localPrompt) + '">' + esc(t('overlays.guide.copyAiPromptLocal')) + '</button>' +
    (isDesktop && project?.id
      ? '<button type="button" class="button" data-open-local-overlays="' + esc(project.id) + '">' + esc(t('overlays.guide.openLocalDir')) + '</button>'
      : '') +
    '</div></section>' +
    '</div>' +
    '<details class="overlay-guide-sample">' +
    '<summary>' + esc(t('overlays.guide.sampleSummary')) + '</summary>' +
    '<pre><code>' + esc(sample) + '</code></pre>' +
    '<button type="button" class="button" data-copy="' + esc(sample) + '">' + esc(t('overlays.guide.copySample')) + '</button>' +
    '</details>' +
    diagHtml +
    '<div class="form-actions">' +
    '<button type="button" class="button primary" data-dismiss="editor">' + esc(t('common.close')) + '</button>' +
    '</div></div>';
}
