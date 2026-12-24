/**
 * Pure directory-tree builders and markup renderers for the project document
 * browser. Keeps zero DOM dependencies so Node tests can verify filtering,
 * natural sorting, expansion state, escaping, and strict CSP directly.
 */

import { normalizeRelPath } from './context-menu.mjs';
import { compareStrings, t } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { esc } from './search.mjs';

const compareNatural = (a, b) => compareStrings(a, b);

const pathFilename = relPath => {
  const clean = normalizeRelPath(relPath);
  const slashIdx = clean.lastIndexOf('/');
  return slashIdx === -1 ? clean : clean.slice(slashIdx + 1);
};

const inferExt = (file, filename) => {
  const explicit = String(file?.ext ?? '').trim().toLowerCase();
  if (explicit) return explicit;
  const dotIdx = filename.lastIndexOf('.');
  return dotIdx > 0 ? filename.slice(dotIdx).toLowerCase() : '';
};

/**
 * Filter project documents case-insensitively by relative path, filename, or title.
 */
export function filterProjectDocs(files = [], query = '') {
  const list = Array.isArray(files) ? files.filter(item => item && normalizeRelPath(item.path)) : [];
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return list;
  return list.filter(file => {
    const relPath = normalizeRelPath(file.path).toLowerCase();
    const filename = pathFilename(relPath).toLowerCase();
    const name = String(file.name ?? '').toLowerCase();
    return relPath.includes(needle) || filename.includes(needle) || name.includes(needle);
  });
}

function sortTreeNode(node) {
  node.folders.sort((a, b) => compareNatural(a.name, b.name));
  node.files.sort((a, b) => compareNatural(a.filename, b.filename) || compareNatural(a.path, b.path));
  for (const child of node.folders) sortTreeNode(child);
  return node;
}

/**
 * Convert a flat file list into a sorted directory tree (folders first, files after).
 */
export function buildDocTree(files = []) {
  const root = { name: '', path: '', folders: [], files: [] };
  const folderRegistry = new WeakMap();
  const seenPaths = new Set();

  const ensureChildrenMap = node => {
    let map = folderRegistry.get(node);
    if (!map) {
      map = new Map();
      folderRegistry.set(node, map);
    }
    return map;
  };

  for (const file of Array.isArray(files) ? files : []) {
    const relPath = normalizeRelPath(file?.path);
    if (!relPath || seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);

    const segments = relPath.split('/').filter(Boolean);
    if (!segments.length) continue;

    const filename = segments.at(-1);
    let cursor = root;
    let folderPath = '';

    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      folderPath = folderPath ? folderPath + '/' + seg : seg;
      const map = ensureChildrenMap(cursor);
      let child = map.get(seg);
      if (!child) {
        child = { name: seg, path: folderPath, folders: [], files: [] };
        map.set(seg, child);
        cursor.folders.push(child);
      }
      cursor = child;
    }

    cursor.files.push({
      ...file,
      path: relPath,
      filename,
      ext: inferExt(file, filename),
    });
  }

  return sortTreeNode(root);
}

/**
 * Collect all folder relative paths in pre-order traversal for expand/collapse-all controls.
 */
export function collectFolderPaths(tree) {
  const paths = [];
  const visit = node => {
    for (const folder of node?.folders ?? []) {
      paths.push(folder.path);
      visit(folder);
    }
  };
  visit(tree);
  return paths;
}

function countTreeFiles(node) {
  let total = node?.files?.length ?? 0;
  for (const folder of node?.folders ?? []) {
    total += countTreeFiles(folder);
  }
  return total;
}

/**
 * Format the toolbar summary count label for the document browser.
 */
export function docTreeCountText({
  files = [],
  query = '',
  truncated = false,
  loading = false,
  error = '',
} = {}) {
  if (error) return t('docTree.loadError');
  const list = Array.isArray(files) ? files.filter(item => item && normalizeRelPath(item.path)) : [];
  if (loading && !list.length) return t('docTree.scanning');

  const trimmed = String(query ?? '').trim();
  const base = trimmed
    ? t('docTree.matchedCount', { matched: filterProjectDocs(list, trimmed).length, total: list.length })
    : t('docTree.totalCount', { total: list.length });
  if (loading && list.length) return base + t('docTree.updating');
  return truncated ? base + t('docTree.truncated') : base;
}

function docFileMarkup(file, projectId, selectedPath) {
  const displayName = String(file.name ?? '').trim() || file.filename;
  const showSubPath = file.path !== displayName;
  const isSelected = Boolean(selectedPath) && file.path === selectedPath;
  return '<button type="button" class="doc-tree-file' + (isSelected ? ' is-selected' : '') + '"' +
    ' data-doc="' + esc(file.path) + '"' +
    ' data-project="' + esc(projectId) + '"' +
    ' data-detail-type="doc"' +
    ' data-ctx-doc="' + esc(file.path) + '"' +
    ' data-ctx-project="' + esc(projectId) + '"' +
    ' title="' + esc(file.path) + '">' +
    uiIcon('file', 'doc-tree-icon') +
    '<span class="doc-tree-file-main">' +
    '<span class="doc-tree-file-name">' + esc(displayName) + '</span>' +
    (showSubPath ? '<span class="doc-tree-file-path">' + esc(file.path) + '</span>' : '') +
    '</span>' +
    (file.ext ? '<span class="badge doc-tree-ext">' + esc(file.ext) + '</span>' : '') +
    '</button>';
}

function treeNodeMarkup(node, { projectId, selectedPath, expandedDirs, autoExpand }) {
  const foldersHtml = node.folders.map(folder => {
    const isOpen = autoExpand || (expandedDirs instanceof Set && expandedDirs.has(folder.path));
    const count = countTreeFiles(folder);
    return '<details class="doc-folder" data-doc-folder="' + esc(folder.path) + '"' + (isOpen ? ' open' : '') + '>' +
      '<summary class="doc-folder-summary">' +
      uiIcon('folder', 'doc-tree-icon') +
      '<span class="doc-folder-name">' + esc(folder.name) + '</span>' +
      '<span class="doc-folder-count">' + esc(count) + '</span>' +
      '</summary>' +
      '<div class="doc-folder-children">' +
      treeNodeMarkup(folder, { projectId, selectedPath, expandedDirs, autoExpand }) +
      '</div></details>';
  }).join('');

  const filesHtml = node.files.map(file => docFileMarkup(file, projectId, selectedPath)).join('');
  return foldersHtml + filesHtml;
}

/**
 * Render only the tree body (states + folder/file hierarchy) so input events can
 * refresh the list without recreating the filter input element.
 */
export function docTreeBodyMarkup({
  files = [],
  query = '',
  expandedDirs = null,
  projectId = '',
  selectedPath = '',
  loading = false,
  error = '',
} = {}) {
  if (error) {
    return '<div class="empty doc-tree-state"><p>' + esc(error) + '</p>' +
      '<button type="button" class="button" data-doc-tree-retry="true">' + esc(t('common.retry')) + '</button></div>';
  }
  const list = Array.isArray(files) ? files.filter(item => item && normalizeRelPath(item.path)) : [];
  if (loading && !list.length) {
    return '<div class="empty doc-tree-state">' + esc(t('docTree.scanningProject')) + '</div>';
  }
  if (!list.length) {
    return '<div class="empty doc-tree-state">' + esc(t('docTree.empty')) + '</div>';
  }

  const trimmed = String(query ?? '').trim();
  const matched = filterProjectDocs(list, trimmed);
  if (!matched.length) {
    return '<div class="empty doc-tree-state">' + esc(t('docTree.noMatchPre')) + '<strong>' + esc(trimmed) + '</strong>' + esc(t('docTree.noMatchPost')) + '</div>';
  }

  const tree = buildDocTree(matched);
  const normalizedSelected = normalizeRelPath(selectedPath);
  return '<div class="doc-tree-list">' +
    treeNodeMarkup(tree, {
      projectId,
      selectedPath: normalizedSelected,
      expandedDirs,
      autoExpand: Boolean(trimmed),
    }) +
    '</div>';
}

/**
 * Render the complete project document directory tree browser (toolbar + tree body)
 * without inline styles or event handlers to hold the strict CSP.
 */
export function docTreeMarkup({
  files = [],
  query = '',
  expandedDirs = null,
  projectId = '',
  selectedPath = '',
  includeText = false,
  truncated = false,
  loading = false,
  error = '',
} = {}) {
  const countText = docTreeCountText({ files, query, truncated, loading, error });
  const body = docTreeBodyMarkup({ files, query, expandedDirs, projectId, selectedPath, loading, error });

  return '<section class="panel doc-tree" data-doc-tree="true" data-project="' + esc(projectId) + '">' +
    '<div class="doc-tree-toolbar">' +
    '<label class="doc-tree-search"><span>' + esc(t('docTree.filterLabel')) + '</span>' +
    '<input id="doc-tree-filter" type="search" autocomplete="off" spellcheck="false" placeholder="' + esc(t('docTree.filterPlaceholder')) + '" value="' + esc(query) + '">' +
    '</label>' +
    '<div class="doc-tree-controls">' +
    '<label class="doc-tree-toggle"><input type="checkbox" data-doc-include-text="true"' + (includeText ? ' checked' : '') + '> ' + esc(t('docTree.includeText')) + '</label>' +
    '<div class="doc-tree-actions">' +
    '<button type="button" class="button doc-tree-btn" data-doc-tree-expand="all">' + esc(t('docTree.expandAll')) + '</button>' +
    '<button type="button" class="button doc-tree-btn" data-doc-tree-expand="none">' + esc(t('docTree.collapseAll')) + '</button>' +
    '</div>' +
    '<small id="doc-tree-count" class="doc-tree-count">' + esc(countText) + '</small>' +
    '</div>' +
    '</div>' +
    '<div id="doc-tree-body" class="doc-tree-body">' + body + '</div>' +
    '</section>';
}
