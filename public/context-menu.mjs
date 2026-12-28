/**
 * Pure context-menu data builders and path helpers shared by the frontend and Node tests.
 */

import { t } from './i18n.mjs';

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
    { id: 'manage-project', label: t('common.manageRegistration'), icon: 'settings', action: 'manage-project', payload: project.id },
    { id: 'remove-project', label: t('common.removeRegistration'), icon: 'trash', action: 'remove-project', payload: project.id, danger: true },
  );
  return items;
}

export function buildDocMenuItems({
  project,
  relPath,
  kind = '',
  issueKind = '',
  mapPath = '',
  issue = null,
  workStates = null,
  hasCheckPrompt = false,
  isDesktop = false,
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

  // Workbench-local "in progress" state of a ticket. `issue` is the catalog
  // record the menu was opened on: an open unmarked ticket can be marked, a
  // marked one can have its note edited or be cleared, and a settled
  // (completed or cancelled) ticket offers none of these, because nothing
  // would survive the next snapshot. Without a record (a ticket the current
  // snapshot no longer knows) nothing is offered.
  const workItems = buildTicketWorkItems({ project, rel, kind: resolvedKind, issue, workStates });
  if (workItems.length) {
    items.push({ type: 'separator' });
    items.push(...workItems);
  }

  if (isDesktop) {
    items.push(
      { type: 'separator' },
      { id: 'reveal-file', label: t('contextMenu.revealFile'), icon: 'file', action: 'reveal-file', payload: abs },
      { id: 'open-file', label: t('contextMenu.openWithDefault'), icon: 'external-link', action: 'open-file', payload: abs },
    );
  }

  return items;
}

/**
 * Menu items for the local work state of one ticket (see `buildDocMenuItems`).
 * The same items serve ticket cards and graph nodes: both carry the ticket's
 * project and relative path. When only the default single "in progress" state
 * is configured, keeps the classic one-click menu wording; when multiple custom
 * states exist, lists flat switch actions without nested submenus.
 */
export function buildTicketWorkItems({ project, rel, kind = 'issue', issue = null, workStates = null } = {}) {
  if (!project || !rel || kind !== 'issue' || !issue) return [];
  const target = { projectId: project.id, path: rel };
  if (issue.complete || issue.cancelled) return [];
  const states = Array.isArray(workStates) && workStates.length ? workStates : null;
  const isDefaultSingle = !states || (states.length === 1 && states[0]?.id === 'in-progress');
  if (isDefaultSingle) {
    if (issue.inProgress) {
      return [
        { id: 'ticket-work-note', label: t('contextMenu.editWorkNote'), icon: 'pencil', action: 'ticket-work-note', payload: target },
        { id: 'ticket-work-clear', label: t('contextMenu.clearInProgress'), icon: 'circle-slash', action: 'ticket-work-clear', payload: target },
      ];
    }
    return [
      { id: 'ticket-work-set', label: t('contextMenu.markInProgress'), icon: 'circle-play', action: 'ticket-work-set', payload: target },
    ];
  }

  const currentId = issue.inProgress?.state || '';
  const items = [];
  for (const state of states) {
    if (!state?.id || !state?.label) continue;
    if (issue.inProgress && state.id === currentId) continue;
    items.push({
      id: 'ticket-work-set-' + state.id,
      label: t('contextMenu.setWorkState', { state: state.label }),
      icon: 'circle-play',
      action: 'ticket-work-set',
      payload: { ...target, state: state.id },
    });
  }
  if (issue.inProgress) {
    items.push(
      { id: 'ticket-work-note', label: t('contextMenu.editWorkNote'), icon: 'pencil', action: 'ticket-work-note', payload: target },
      { id: 'ticket-work-clear', label: t('contextMenu.clearWorkState'), icon: 'circle-slash', action: 'ticket-work-clear', payload: target },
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
