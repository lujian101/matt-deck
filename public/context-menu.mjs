/**
 * Pure context-menu data builders and path helpers shared by the frontend and Node tests.
 */

import { t } from './i18n.mjs';
import { isOverlayLayerEnabled } from './overlays.mjs';

export function normalizeRelPath(relPath) {
  return String(relPath ?? '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\//, '');
}

export function joinAbsPath(root, relPath) {
  const cleanRoot = String(root ?? '').trim().replaceAll('\\', '/').replace(/\/+$/, '');
  const cleanRel = normalizeRelPath(relPath).replace(/^\/+/, '');
  if (!cleanRel) return cleanRoot;
  if (!cleanRoot) return cleanRel;
  return cleanRoot + '/' + cleanRel;
}

function parseAbsPath(raw) {
  const text = String(raw ?? '').trim().replaceAll('\\', '/');
  if (!text) return null;
  let prefix = '';
  let rest = '';
  let isWindows = false;
  if (/^[a-zA-Z]:(?:\/|$)/.test(text)) {
    prefix = text.slice(0, 2) + '/';
    rest = text.slice(2);
    isWindows = true;
  } else if (text.startsWith('//')) {
    const match = text.match(/^(\/\/[^/]+\/[^/]+)(?:\/|$)/);
    if (!match) return null;
    prefix = match[1] + '/';
    rest = text.slice(match[1].length);
    isWindows = true;
  } else if (text.startsWith('/')) {
    prefix = '/';
    rest = text.slice(1);
  } else {
    return null;
  }

  const segments = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!segments.length) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return { prefix, segments, isWindows };
}

export function toProjectRelativeDir(projectRoot, selectedPath) {
  const root = parseAbsPath(projectRoot);
  const target = parseAbsPath(selectedPath);
  if (!root || !target || root.isWindows !== target.isWindows) return null;
  const samePart = (a, b) => (root.isWindows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!samePart(root.prefix, target.prefix)) return null;
  if (target.segments.length < root.segments.length) return null;
  for (let i = 0; i < root.segments.length; i++) {
    if (!samePart(root.segments[i], target.segments[i])) return null;
  }
  const rel = target.segments.slice(root.segments.length);
  return rel.length ? rel.join('/') : '.';
}

/**
 * Parent directory of an absolute path in the same forward-slash form
 * `joinAbsPath` produces; a single-segment path resolves to its mount root
 * (`D:`/`/`). Null when the input is not an absolute path.
 */
export function parentAbsDirectory(absPath) {
  const parsed = parseAbsPath(absPath);
  if (!parsed) return null;
  if (!parsed.segments.length) return null;
  const parent = parsed.prefix + parsed.segments.slice(0, -1).join('/');
  return parent.endsWith('/') ? parent.slice(0, -1) : parent;
}

function matchesResolvedDir(relLower, dir) {
  const clean = normalizeRelPath(dir).replace(/\/+$/, '').toLowerCase();
  if (!clean || clean === '.') return false;
  return relLower.startsWith(clean + '/');
}

export function inferDocKind(relPath, explicitKind = '', resolvedDirs = null) {
  const explicit = String(explicitKind ?? '').trim().toLowerCase();
  if (explicit === 'spec' || explicit === 'map' || explicit === 'issue' || explicit === 'bug' || explicit === 'inbox' || explicit === 'doc') {
    return explicit;
  }
  const rel = normalizeRelPath(relPath).toLowerCase();
  if (!rel) return 'doc';
  if (rel === 'spec.md' || rel.endsWith('/spec.md')) return 'spec';
  if (rel === 'map.md' || rel.endsWith('/map.md')) return 'map';
  if (rel.startsWith('issues/') || rel.includes('/issues/')) return 'issue';
  if (resolvedDirs && typeof resolvedDirs === 'object') {
    if (matchesResolvedDir(rel, resolvedDirs.bugs)) return 'bug';
    if (matchesResolvedDir(rel, resolvedDirs.inbox)) return 'inbox';
  }
  if (
    rel.startsWith('.agentic-dev/bugs/') ||
    rel.includes('/.agentic-dev/bugs/') ||
    rel.startsWith('bugs/') ||
    rel.startsWith('docs/bugs/')
  ) return 'bug';
  if (
    rel.startsWith('.agentic-dev/inbox/') ||
    rel.includes('/.agentic-dev/inbox/') ||
    rel.startsWith('inbox/') ||
    rel.startsWith('docs/inbox/')
  ) return 'inbox';
  return 'doc';
}

export function buildSkillCommand(kind, { relPath, issueKind = '', mapPath = '' } = {}) {
  const rel = normalizeRelPath(relPath);
  if (!rel) return [];

  if (kind === 'spec') {
    return [
      { id: 'cmd-to-tickets', label: t('contextMenu.cmdToTickets'), icon: 'terminal', value: '/to-tickets ' + rel },
      { id: 'cmd-implement-spec', label: t('contextMenu.cmdImplementSpec'), icon: 'terminal', value: '/implement-spec ' + rel },
      { id: 'cmd-code-review', label: t('contextMenu.cmdCodeReview'), icon: 'terminal', value: '/code-review main ' + rel },
    ];
  }

  if (kind === 'issue') {
    if (issueKind === 'exploration') {
      const cleanMap = normalizeRelPath(mapPath);
      return [
        {
          id: 'cmd-wayfinder',
          label: t('contextMenu.cmdWayfinder'),
          icon: 'terminal',
          value: cleanMap ? '/wayfinder ' + cleanMap + ' ' + rel : '/wayfinder ' + rel,
        },
      ];
    }
    return [{ id: 'cmd-implement', label: t('contextMenu.cmdImplement'), icon: 'terminal', value: '/implement ' + rel }];
  }

  if (kind === 'map') {
    return [{ id: 'cmd-wayfinder', label: t('contextMenu.cmdContinueMap'), icon: 'terminal', value: '/wayfinder ' + rel }];
  }

  if (kind === 'bug' || kind === 'inbox') {
    return [{ id: 'cmd-triage', label: t('contextMenu.cmdTriage'), icon: 'terminal', value: '/triage ' + rel }];
  }

  return [];
}

export function buildProjectMenuItems(project, { isDesktop = false, index = 0, total = 1 } = {}) {
  if (!project) return [];
  const items = [];
  if (isDesktop) {
    items.push(
      { id: 'open-folder', label: t('contextMenu.openFolder'), icon: 'folder', action: 'open-folder', payload: project.root },
      { id: 'open-terminal', label: t('contextMenu.openTerminal'), icon: 'terminal', action: 'open-terminal', payload: project.root },
    );
  }
  items.push(
    { id: 'copy-root', label: t('contextMenu.copyProjectPath'), icon: 'copy', action: 'copy', payload: project.root },
  );
  const canReorder = Number.isInteger(index) && Number.isInteger(total) && total > 1 && index >= 0 && index < total;
  if (canReorder) {
    items.push(
      { type: 'separator' },
      { id: 'move-project-top', label: t('contextMenu.moveProjectTop'), icon: 'arrow-up-to-line', action: 'move-project-top', payload: project.id },
    );
    if (index > 0) {
      items.push({ id: 'move-project-up', label: t('contextMenu.moveProjectUp'), icon: 'arrow-up', action: 'move-project-up', payload: project.id });
    }
    if (index < total - 1) {
      items.push({ id: 'move-project-down', label: t('contextMenu.moveProjectDown'), icon: 'arrow-down', action: 'move-project-down', payload: project.id });
    }
    items.push(
      { id: 'sort-projects-name', label: t('contextMenu.sortProjectsByName'), icon: 'sort-alpha', action: 'sort-projects-name' },
    );
  }
  items.push(
    { type: 'separator' },
    { id: 'refresh', label: t('contextMenu.refreshProject'), icon: 'refresh', action: 'refresh' },
    { id: 'project-settings', label: t('form.projectSettingsTitle'), icon: 'settings', action: 'project-settings', payload: project.id },
    { id: 'manage-project', label: t('common.manageRegistration'), icon: 'pencil', action: 'manage-project', payload: project.id },
    { id: 'remove-project', label: t('common.removeRegistration'), icon: 'trash', action: 'remove-project', payload: project.id, danger: true },
  );
  return items;
}

function matchesInteractiveAutoClear(issue, autoClearWhen) {
  if (!issue || !Array.isArray(autoClearWhen) || !autoClearWhen.length) return false;
  if (autoClearWhen.includes('complete') && Boolean(issue.complete)) return true;
  if (autoClearWhen.includes('cancelled') && Boolean(issue.cancelled)) return true;
  if (autoClearWhen.includes('awaiting-human-acceptance') && Boolean(issue.acceptance)) return true;
  return false;
}

/**
 * Build interactive overlay menu sections for one ticket in project preference
 * order. Disabled layers and read-only-only layers are omitted. Browser mode
 * keeps enabled layers visible for inspection with all actions disabled.
 * Toggling or switching options preserves any existing note; clearing removes
 * the note along with the selection.
 */
export function buildIssueOverlayMenuItems({
  project,
  issue,
  overlayLayers = [],
  overlayPrefs = {},
  canWriteOverlay = false,
} = {}) {
  if (!project || !issue || !Array.isArray(overlayLayers) || !overlayLayers.length) return [];
  const items = [];
  for (const layer of overlayLayers) {
    if (!layer?.id || !layer.interactive) continue;
    if (!isOverlayLayerEnabled(layer.id, overlayPrefs, overlayLayers)) continue;
    const schema = layer.interactive;
    const options = Array.isArray(schema.options) ? schema.options : [];
    if (!options.length) continue;

    const state = issue.overlays?.[layer.id]?.interactive ?? null;
    const selected = Array.isArray(state?.selected) ? state.selected : [];
    const selectedSet = new Set(selected);
    const declaredIds = new Set(options.map(opt => opt.id));
    const existingNote = typeof state?.note === 'string' ? state.note : '';
    const recordVersion = typeof state?.recordVersion === 'string' && state.recordVersion ? state.recordVersion : null;
    const stateCorrupted = Boolean(layer.stateError);
    const autoClearBlocked = matchesInteractiveAutoClear(issue, schema.autoClearWhen);
    const writable = Boolean(canWriteOverlay) && !stateCorrupted;
    const modeLabel = schema.selection === 'single'
      ? t('overlays.interactive.singleLabel')
      : t('overlays.interactive.multipleLabel');

    if (items.length) items.push({ type: 'separator' });
    items.push({
      type: 'heading',
      label: layer.label,
      meta: modeLabel,
    });

    if (stateCorrupted) {
      items.push({ type: 'hint', label: t('overlays.interactive.stateCorruptedHint'), tone: 'danger' });
    } else if (!canWriteOverlay) {
      items.push({ type: 'hint', label: t('overlays.interactive.readOnlyHint'), tone: 'neutral' });
    } else if (autoClearBlocked) {
      items.push({ type: 'hint', label: t('overlays.interactive.autoClearHint'), tone: 'warn' });
    }

    if (writable && !layer.stateFileExists && layer.stateRelPath) {
      items.push({ type: 'hint', label: t('overlays.interactive.firstWriteHint', { path: layer.stateRelPath }), tone: 'neutral' });
    }
    for (const opt of options) {
      const active = selectedSet.has(opt.id);
      const disabled = !writable || (autoClearBlocked && !active);
      let nextSelected;
      if (schema.selection === 'single') {
        nextSelected = selected.length === 1 && selected[0] === opt.id ? [] : [opt.id];
      } else {
        const nextSet = new Set(selected.filter(id => declaredIds.has(id)));
        if (active) nextSet.delete(opt.id);
        else nextSet.add(opt.id);
        nextSelected = options.map(o => o.id).filter(id => nextSet.has(id))
          .concat(selected.filter(id => !declaredIds.has(id)));
      }
      const nextNote = nextSelected.length ? existingNote : '';
      items.push({
        id: 'overlay-' + layer.id + '-' + opt.id,
        type: 'overlay-option',
        role: schema.selection === 'single' ? 'menuitemradio' : 'menuitemcheckbox',
        label: opt.label,
        tone: opt.tone,
        checked: active,
        disabled,
        action: 'overlay-mark',
        payload: {
          projectId: project.id,
          layerId: layer.id,
          ticketPath: issue.path,
          seenRecordVersion: recordVersion,
          selected: nextSelected,
          note: nextNote,
        },
      });
    }

    if (selected.length && writable) {
      items.push({
        id: 'overlay-' + layer.id + '-clear',
        type: 'overlay-clear',
        label: t('overlays.interactive.clearLayer', { label: layer.label }),
        icon: 'circle-slash',
        disabled: false,
        action: 'overlay-mark',
        payload: {
          projectId: project.id,
          layerId: layer.id,
          ticketPath: issue.path,
          seenRecordVersion: recordVersion,
          selected: [],
          note: '',
        },
      });
    }
  }
  return items;
}

export function buildDocMenuItems({
  project,
  relPath,
  kind = '',
  issueKind = '',
  mapPath = '',
  hasCheckPrompt = false,
  isDesktop = false,
  issue = null,
  overlayLayers = [],
  overlayPrefs = {},
  canWriteOverlay = false,
} = {}) {
  const rel = normalizeRelPath(relPath);
  if (!project || !rel) return [];
  const abs = joinAbsPath(project.root, rel);
  const resolvedKind = inferDocKind(rel, kind, project.resolvedDirs);
  const commands = buildSkillCommand(resolvedKind, { relPath: rel, issueKind, mapPath });

  const items = [
    // Path header row: the menu states the document's path up front, so the
    // copy actions below never hide the only place the path is visible.
    { type: 'path', label: rel, abs, icon: 'path-relative' },
    { id: 'copy-rel', label: t('common.copyRelativePath'), icon: 'path-relative', action: 'copy', payload: rel },
    { id: 'copy-abs', label: t('common.copyAbsolutePath'), icon: 'path-absolute', action: 'copy', payload: abs },
  ];

  if (resolvedKind === 'issue' && issue && Array.isArray(overlayLayers) && overlayLayers.length) {
    const overlayItems = buildIssueOverlayMenuItems({
      project,
      issue,
      overlayLayers,
      overlayPrefs,
      canWriteOverlay,
    });
    if (overlayItems.length) {
      items.push({ type: 'separator' }, ...overlayItems);
    }
  }

  if (commands.length || hasCheckPrompt) {
    items.push({ type: 'separator' });
    for (const cmd of commands) {
      items.push({ id: cmd.id, label: cmd.label, icon: cmd.icon, action: 'copy', payload: cmd.value });
    }
    if (hasCheckPrompt) {
      items.push({
        id: 'copy-check',
        label: t('common.copyCheckPrompt'),
        icon: 'clipboard-check',
        action: 'check',
        payload: { projectId: project.id, path: rel },
      });
    }
  }

  if (isDesktop) {
    items.push(
      { type: 'separator' },
      { id: 'open-folder', label: t('contextMenu.openFolder'), icon: 'folder', action: 'open-folder', payload: parentAbsDirectory(abs) || abs },
      { id: 'reveal-file', label: t('contextMenu.revealFile'), icon: 'file', action: 'reveal-file', payload: abs },
      { id: 'open-file', label: t('contextMenu.openWithDefault'), icon: 'external-link', action: 'open-file', payload: abs },
    );
  }

  return items;
}

export function clampMenuPosition(
  x,
  y,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
  margin = 8,
) {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  return {
    left: Math.min(Math.max(margin, x), maxLeft),
    top: Math.min(Math.max(margin, y), maxTop),
  };
}
