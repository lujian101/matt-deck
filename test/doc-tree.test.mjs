import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDocTree,
  collectFolderPaths,
  docTreeBodyMarkup,
  docTreeCountText,
  docTreeMarkup,
  filterProjectDocs,
} from '../public/doc-tree.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

const SAMPLE_FILES = [
  { path: 'README.md', name: '项目说明', ext: '.md', mtime: 100, size: 120 },
  { path: '.agentic-dev/index.md', name: 'Wiki 索引', ext: '.md', mtime: 200, size: 300 },
  { path: '.agentic-dev/tasks/01-init.md', name: '初始化任务', ext: '.md', mtime: 300, size: 400 },
  { path: '.scratch/feat-2/spec.md', name: '第二特性规格', ext: '.md', mtime: 400, size: 500 },
  { path: '.scratch/feat-10/spec.md', name: '第十特性规格', ext: '.md', mtime: 500, size: 600 },
  { path: 'docs/guide.md', name: '使用指南', ext: '.md', mtime: 600, size: 250 },
  { path: 'package.json', name: 'package.json', ext: '.json', mtime: 700, size: 800 },
];

test('filterProjectDocs filters case-insensitively by relative path, filename, or title', () => {
  assert.equal(filterProjectDocs(SAMPLE_FILES, '').length, SAMPLE_FILES.length);
  assert.equal(filterProjectDocs(SAMPLE_FILES, '   ').length, SAMPLE_FILES.length);

  const byTitle = filterProjectDocs(SAMPLE_FILES, 'wiki');
  assert.deepEqual(byTitle.map(item => item.path), ['.agentic-dev/index.md']);

  const byPath = filterProjectDocs(SAMPLE_FILES, '.SCRATCH/FEAT-10');
  assert.deepEqual(byPath.map(item => item.path), ['.scratch/feat-10/spec.md']);

  const byExt = filterProjectDocs(SAMPLE_FILES, '.json');
  assert.deepEqual(byExt.map(item => item.path), ['package.json']);

  assert.deepEqual(filterProjectDocs(SAMPLE_FILES, '不存在的关键字'), []);
});

test('buildDocTree groups directories before files with natural sorting and collectFolderPaths lists all folders', () => {
  const tree = buildDocTree(SAMPLE_FILES);
  assert.deepEqual(
    tree.folders.map(folder => folder.name),
    ['.agentic-dev', '.scratch', 'docs'],
    'top-level folders are sorted naturally',
  );
  assert.deepEqual(
    tree.files.map(file => file.path),
    ['package.json', 'README.md'],
    'root-level files follow folders and sort naturally',
  );

  const scratch = tree.folders.find(folder => folder.name === '.scratch');
  assert.deepEqual(
    scratch.folders.map(folder => folder.name),
    ['feat-2', 'feat-10'],
    'numeric folder segments sort naturally (feat-2 before feat-10)',
  );

  assert.deepEqual(collectFolderPaths(tree), [
    '.agentic-dev',
    '.agentic-dev/tasks',
    '.scratch',
    '.scratch/feat-2',
    '.scratch/feat-10',
    'docs',
  ]);
});

test('docTreeMarkup renders toolbar controls, folder tree, selection state, context menu attrs, and strict CSP', () => {
  const expandedDirs = new Set(['.agentic-dev', 'docs']);
  const html = docTreeMarkup({
    files: SAMPLE_FILES,
    query: '',
    expandedDirs,
    projectId: 'proj-1',
    selectedPath: 'docs/guide.md',
    includeText: true,
    truncated: true,
  });

  assert.match(html, /id="doc-tree-filter"/);
  assert.match(html, /placeholder="按路径、文件名或标题过滤"/);
  assert.match(html, /<label[^>]*><input type="checkbox" data-doc-include-text="true" checked>\s*包含纯文本<\/label>/);
  assert.ok(html.includes('data-doc-tree-expand="all"'));
  assert.ok(html.includes('data-doc-tree-expand="none"'));
  assert.ok(html.includes('共 7 份文档'));
  assert.ok(html.includes('已截断至上限'));

  // Expanded folders keep open attribute; collapsed folders do not
  assert.match(html, /<details class="doc-folder" data-doc-folder="\.agentic-dev" open>/);
  assert.match(html, /<details class="doc-folder" data-doc-folder="docs" open>/);
  assert.match(html, /<details class="doc-folder" data-doc-folder="\.scratch">/);

  // Leaf node attributes & selected state
  assert.ok(html.includes('class="doc-tree-file is-selected"'));
  assert.ok(html.includes('data-doc="docs/guide.md"'));
  assert.ok(html.includes('data-project="proj-1"'));
  assert.ok(html.includes('data-ctx-doc="docs/guide.md"'));
  assert.ok(html.includes('data-ctx-project="proj-1"'));
  assert.ok(html.includes('.json'));
  assert.ok(html.includes('.md'));

  // Strict CSP: zero inline style or inline event attributes
  assert.equal(/\sstyle\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('docTreeBodyMarkup auto-expands matching branches when query is non-empty and handles empty/loading/error states', () => {
  const filteredHtml = docTreeBodyMarkup({
    files: SAMPLE_FILES,
    query: '初始化',
    expandedDirs: new Set(),
    projectId: 'proj-1',
  });
  assert.match(filteredHtml, /<details class="doc-folder" data-doc-folder="\.agentic-dev" open>/);
  assert.match(filteredHtml, /<details class="doc-folder" data-doc-folder="\.agentic-dev\/tasks" open>/);
  assert.ok(filteredHtml.includes('初始化任务'));
  assert.ok(!filteredHtml.includes('docs/guide.md'));
  assert.equal(docTreeCountText({ files: SAMPLE_FILES, query: '初始化' }), '匹配 1 / 共 7 份');

  const noMatchHtml = docTreeBodyMarkup({ files: SAMPLE_FILES, query: 'nope', projectId: 'proj-1' });
  assert.match(noMatchHtml, /没有找到/);

  const loadingHtml = docTreeBodyMarkup({ files: [], loading: true, projectId: 'proj-1' });
  assert.match(loadingHtml, /正在扫描/);

  const errorHtml = docTreeBodyMarkup({ files: [], error: '读取失败', projectId: 'proj-1' });
  assert.ok(errorHtml.includes('读取失败'));
  assert.ok(errorHtml.includes('data-doc-tree-retry="true"'));
});

const hasUnsafeTagAttr = html => /<[a-z][^>]*\s(?:style|on[a-z]+)\s*=/i.test(html.replace(/"[^"]*"/g, '""'));

test('docTreeMarkup escapes XSS payloads in filenames, titles, queries, and errors', () => {
  const dirtyFiles = [
    {
      path: 'dir/<img src=x onerror=alert(1)>/note.md',
      name: '<script>alert(2)</script>',
      ext: '.md',
      mtime: 1,
      size: 10,
    },
  ];
  const html = docTreeMarkup({
    files: dirtyFiles,
    query: '',
    projectId: 'proj"1',
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img '));
  assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(hasUnsafeTagAttr(html), false);

  const queryHtml = docTreeMarkup({
    files: dirtyFiles,
    query: '" onmouseover="alert(3)',
    projectId: 'proj"1',
  });
  assert.ok(queryHtml.includes('value="&quot; onmouseover=&quot;alert(3)"'));
  assert.ok(queryHtml.includes('&quot; onmouseover=&quot;alert(3)'));
  assert.equal(hasUnsafeTagAttr(queryHtml), false);

  const errorHtml = docTreeMarkup({
    files: [],
    error: '<svg onload=alert(4)>',
  });
  assert.ok(!errorHtml.includes('<svg '));
  assert.ok(errorHtml.includes('&lt;svg onload=alert(4)&gt;'));
  assert.equal(hasUnsafeTagAttr(errorHtml), false);
});

test('English mode renders document tree counts, toolbar controls, and empty/loading/error states', () => {
  setLocale('en');
  const html = docTreeMarkup({
    files: SAMPLE_FILES,
    query: '',
    expandedDirs: new Set(['docs']),
    projectId: 'proj-1',
    includeText: true,
    truncated: true,
  });
  assert.ok(html.includes('placeholder="Filter by path, filename, or title"'));
  assert.ok(html.includes('Include plain text'));
  assert.ok(html.includes('>Expand all</button>'));
  assert.ok(html.includes('>Collapse all</button>'));
  assert.ok(html.includes('7 documents (truncated at limit)'));
  assert.equal(docTreeCountText({ files: SAMPLE_FILES, query: 'guide' }), '1 of 7 matched');
  assert.equal(docTreeCountText({ files: SAMPLE_FILES, loading: true }), '7 documents (updating full list…)');
  assert.equal(docTreeCountText({ loading: true }), 'Scanning…');
  assert.equal(docTreeCountText({ error: 'boom' }), 'Failed to load document list');

  const noMatch = docTreeBodyMarkup({ files: SAMPLE_FILES, query: 'nope', projectId: 'proj-1' });
  assert.ok(noMatch.includes('No documents match &quot;<strong>nope</strong>&quot;.'));
  assert.ok(docTreeBodyMarkup({ files: [], loading: true }).includes('Scanning project documents…'));
  assert.ok(docTreeBodyMarkup({ files: [] }).includes('No matching documents found in this project.'));
  const errorHtml = docTreeBodyMarkup({ files: [], error: 'Read failed' });
  assert.ok(errorHtml.includes('Read failed'));
  assert.ok(errorHtml.includes('>Retry</button>'));
  assert.equal(/\sstyle\s*=|\son[a-z]+\s*=/i.test(html + noMatch + errorHtml), false);

  setLocale('zh-CN');
  assert.equal(docTreeCountText({ files: SAMPLE_FILES }), '共 7 份文档');
});
