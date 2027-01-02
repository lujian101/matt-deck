import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileInside } from '../catalog.mjs';
import { clearReferenceCache, findReferences, headingSlug, renderJsonDocument, renderMarkdown, renderPlainText } from '../markdown-renderer.mjs';

const tempDirs = [];

async function makeProject() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-markdown-'));
  const root = await fs.realpath(dir);
  tempDirs.push(root);
  await fs.mkdir(path.join(root, 'docs', 'adr'), { recursive: true });
  await fs.mkdir(path.join(root, 'docs', 'agents'), { recursive: true });
  await fs.mkdir(path.join(root, 'config'), { recursive: true });
  await fs.mkdir(path.join(root, 'secrets'), { recursive: true });
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'README.md'), '# 项目说明\n', 'utf8');
  await fs.writeFile(path.join(root, 'CHANGELOG.MD'), '# 变更日志\n', 'utf8');
  await fs.writeFile(path.join(root, 'routes.mjs'), 'const routes = 1;\n', 'utf8');
  await fs.writeFile(path.join(root, 'package.json'), '{"name":"demo"}\n', 'utf8');
  await fs.writeFile(path.join(root, 'docs', 'guide.md'), '# 指南\n', 'utf8');
  await fs.writeFile(path.join(root, 'docs', 'agents', 'issue-tracker.md'), '# 跟踪\n', 'utf8');
  await fs.writeFile(path.join(root, 'docs', 'adr', '0001-docked-panel-replaces-document-modal.md'), '# ADR\n', 'utf8');
  await fs.writeFile(path.join(root, 'config', '.env'), 'SECRET=1\n', 'utf8');
  await fs.writeFile(path.join(root, '.env.md'), '# env\n', 'utf8');
  await fs.writeFile(path.join(root, 'id_rsa.md'), '# key\n', 'utf8');
  await fs.writeFile(path.join(root, 'secrets', 'private.key'), 'secret\n', 'utf8');
  await fs.writeFile(path.join(root, 'secrets', 'cert.pem'), 'secret\n', 'utf8');
  await fs.writeFile(path.join(root, 'assets', 'image.png'), 'png', 'utf8');
  return root;
}

const contextFor = root => ({ project: 'demo', file: 'note.md', root });

beforeEach(() => clearReferenceCache());
afterEach(async () => {
  clearReferenceCache();
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('markdown renderer highlighting and links', () => {
  it('highlights registered languages with a localized language bar and copy button', async () => {
    const source = '```js\nconst answer = 42;\n```\n';
    const zh = await renderMarkdown(source, {}, 'zh-CN');
    assert.match(zh.html, /<div class="code-block">/);
    assert.match(zh.html, /<span class="code-lang">js<\/span>/);
    assert.match(zh.html, /data-copy-code="true">复制代码<\/button>/);
    assert.match(zh.html, /<pre class="hljs"><code class="language-js">/);
    assert.match(zh.html, /<span class="hljs-keyword">const<\/span>/);
    assert.match(zh.html, /<span class="hljs-number">42<\/span>/);
    assert.equal(/\sstyle=/i.test(zh.html), false, 'no inline styles are emitted');

    const en = await renderMarkdown(source, {}, 'en');
    assert.match(en.html, /data-copy-code="true">Copy code<\/button>/);
  });

  it('falls back to escaped plain code for unknown and missing languages', async () => {
    const unknown = '```unknownlang\nconst injected = "<script>alert(1)</script>";\n```\n';
    const unknownHtml = (await renderMarkdown(unknown, {}, 'en')).html;
    assert.match(unknownHtml, /<span class="code-lang">unknownlang<\/span>/);
    assert.match(unknownHtml, /<code class="language-unknownlang">/);
    assert.ok(unknownHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(unknownHtml.includes('<script>alert(1)</script>'), false);
    assert.equal(unknownHtml.includes('hljs-keyword'), false);

    const plain = '```\ncode <tag>\n```\n';
    const en = await renderMarkdown(plain, {}, 'en');
    assert.match(en.html, /<span class="code-lang">Code<\/span>/);
    assert.ok(en.html.includes('code &lt;tag&gt;'));
    const zh = await renderMarkdown(plain, {}, 'zh-CN');
    assert.match(zh.html, /<span class="code-lang">代码<\/span>/);
  });

  it('accepts extra fence info tokens after the language marker', async () => {
    const { html } = await renderMarkdown('```js {1}\nconst x = 1;\n```\n', {}, 'en');
    assert.match(html, /<span class="code-lang">js<\/span>/);
    assert.match(html, /<code class="language-js">/);
    assert.match(html, /<span class="hljs-keyword">const<\/span>/);
  });

  it('linkifies bare URLs and applies external link attributes without swallowing trailing punctuation', async () => {
    const { html } = await renderMarkdown('访问 https://example.com。以及 www.example.com 和 https://example.com/foo.md。后续说明', {}, 'zh-CN');
    assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noreferrer noopener">https:\/\/example\.com<\/a>。/);
    assert.match(html, /<a href="http:\/\/www\.example\.com" target="_blank" rel="noreferrer noopener">www\.example\.com<\/a>/);
    assert.match(html, /<a href="https:\/\/example\.com\/foo\.md" target="_blank" rel="noreferrer noopener">https:\/\/example\.com\/foo\.md<\/a>。后续说明/);
  });

  it('keeps existing markdown link, anchor, image, heading and checkbox behavior', async () => {
    const source = [
      '# 标题 Heading',
      '',
      '[内链](guide.md#section) and [锚点](#anchor) and [外链](https://example.com)',
      '',
      '![图说明](image.png)',
      '',
      '- [ ] todo',
      '- [x] done',
      '',
    ].join('\n');
    const zh = await renderMarkdown(source, { project: 'demo', file: 'docs/note.md' }, 'zh-CN');
    assert.match(zh.html, /<h1 id="标题-heading">标题 Heading<\/h1>/);
    assert.match(zh.html, /<a href="#" data-doc="docs\/guide\.md" data-anchor="section">内链<\/a>/);
    assert.match(zh.html, /<a href="#anchor" data-anchor="anchor">锚点<\/a>/);
    assert.match(zh.html, /<a href="https:\/\/example\.com" target="_blank" rel="noreferrer noopener">外链<\/a>/);
    assert.match(zh.html, /图说明/);
    assert.equal(zh.html.includes('<img'), false);
    assert.match(zh.html, /aria-label="未勾选"/);
    assert.match(zh.html, /aria-label="已勾选"/);

    const en = await renderMarkdown(source, { project: 'demo', file: 'docs/note.md' }, 'en');
    assert.match(en.html, /aria-label="Unchecked"/);
    assert.match(en.html, /aria-label="Checked"/);
    assert.deepEqual(en.toc, []);
  });

  it('escapes raw HTML and plain text previews', async () => {
    const { html } = await renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n', {}, 'en');
    assert.equal(html.includes('<script>'), false);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(html.includes('<img'), false);
    assert.equal(renderPlainText('<script>&'), '<pre class="plain-text"><code>&lt;script&gt;&amp;</code></pre>');
  });
});

describe('JSON document rendering', () => {
  const CSP_VIOLATION = /style\s*=|\son[a-z]+\s*=/i;

  it('pretty-prints valid JSON and highlights it inside the shared code-block shell', () => {
    const html = renderJsonDocument('{"name":"demo","n":2,"ok":true,"none":null}', 'zh-CN');
    assert.ok(html.includes('<div class="code-block">'), 'reuses the fenced-code shell');
    assert.ok(html.includes('data-copy-code="true"'), 'keeps the copy button');
    assert.ok(html.includes('<span class="code-lang">JSON</span>'));
    assert.ok(html.includes('<pre class="hljs"><code class="language-json">'));
    // Pretty-printing reflows the compact source into two-space indented lines.
    assert.ok(html.includes('<span class="hljs-attr">&quot;name&quot;</span>'), 'object keys carry the highlight class');
    assert.match(html, /\n {2}<span class="hljs-attr">&quot;n&quot;<\/span><span class="hljs-punctuation">:<\/span> <span class="hljs-number">2<\/span>/);
    assert.ok(html.includes('hljs-string'), 'string values carry the highlight class');
    assert.ok(html.includes('hljs-number'), 'numbers carry the highlight class');
    assert.equal(CSP_VIOLATION.test(html), false, 'no inline styles or handlers');
  });

  it('keeps malformed JSON as the original highlighted text', () => {
    const broken = '{"name": "demo",,}';
    const html = renderJsonDocument(broken, 'en');
    assert.ok(html.includes('<span class="hljs-punctuation">,</span><span class="hljs-punctuation">,</span>'), 'the broken text is shown verbatim, not reformatted');
    assert.ok(html.includes('hljs-string'), 'the raw text is still highlighted');
    const empty = renderJsonDocument('', 'en');
    assert.ok(empty.includes('<code class="language-json"></code>'), 'an empty file renders an empty code body');
  });

  it('escapes hostile JSON content before highlighting', () => {
    const html = renderJsonDocument('{"x":"<script>alert(1)</script>"}', 'en');
    assert.equal(html.includes('<script>alert(1)</script>'), false);
    assert.ok(html.includes('&lt;script&gt;'), 'raw angle brackets are escaped');
  });
});

describe('markdown renderer heading slugs and outline', () => {
  it('headingSlug cleans labels and falls back to a non-empty id', () => {
    assert.equal(headingSlug('标题 Heading'), '标题-heading');
    assert.equal(headingSlug('  Hello World  '), 'hello-world');
    assert.equal(headingSlug('保持_下划线-and-dash'), '保持_下划线-and-dash');
    assert.equal(headingSlug('!!!'), 'section', 'pure symbols fall back to a fixed slug');
    assert.equal(headingSlug(''), 'section');
    assert.equal(headingSlug(undefined), 'section');
  });

  it('deduplicates repeated heading ids per render and keeps toc ids identical to html ids', async () => {
    const source = ['## 重复', '', '### 重复', '', '## 重复', '', '## !!!', '', '## !!!', '', '# 一级', '', '##### 五级', ''].join('\n');
    const { html, toc } = await renderMarkdown(source, {}, 'en');
    assert.deepEqual(toc, [
      { level: 2, text: '重复', id: '重复' },
      { level: 3, text: '重复', id: '重复-1' },
      { level: 2, text: '重复', id: '重复-2' },
      { level: 2, text: '!!!', id: 'section' },
      { level: 2, text: '!!!', id: 'section-1' },
    ]);
    const htmlIds = [...html.matchAll(/id="([^"]*)"/g)].map(match => match[1]);
    assert.deepEqual(new Set(htmlIds).size, htmlIds.length, 'rendered ids are unique');
    for (const entry of toc) {
      assert.ok(htmlIds.includes(entry.id), `toc id ${entry.id} must be the rendered heading id`);
    }
    assert.match(html, /<h1 id="一级">一级<\/h1>/, 'first heading keeps the historical slug');
    assert.equal(toc.some(entry => entry.text === '一级'), false, 'h1 stays out of the outline');
    assert.equal(toc.some(entry => entry.text === '五级'), false, 'h5 stays out of the outline');
  });

  it('isolates the duplicate counter across separate and concurrent renders', async () => {
    const source = '## 同名\n\n## 同名\n';
    const first = await renderMarkdown(source, {}, 'en');
    assert.ok(first.html.includes('<h2 id="同名">'));
    assert.ok(first.html.includes('<h2 id="同名-1">'));

    const second = await renderMarkdown(source, {}, 'en');
    assert.match(second.html, /<h2 id="同名">/, 'no counter carryover into the next render');
    assert.match(second.html, /<h2 id="同名-1">/);

    const [a, b] = await Promise.all([
      renderMarkdown(source, {}, 'en'),
      renderMarkdown('## 并发\n\n## 并发\n', {}, 'en'),
    ]);
    assert.ok(a.html.includes('<h2 id="同名">') && a.html.includes('<h2 id="同名-1">'));
    assert.ok(b.html.includes('<h2 id="并发">') && b.html.includes('<h2 id="并发-1">'));
    for (const result of [a, b]) {
      for (const entry of result.toc) {
        assert.ok(result.html.includes(`id="${entry.id}"`), `concurrent toc id ${entry.id} matches html`);
      }
    }
  });
});

describe('markdown renderer file references', () => {
  it('recognizes paths, bare filenames, Windows separators and line suffixes', async () => {
    const root = await makeProject();    const source = [
      '见 routes.mjs:333、./routes.mjs、package.json、CHANGELOG.MD、docs/guide.md、docs\\adr\\0001-docked-panel-replaces-document-modal.md。',
      '',
      'See routes.mjs. Also routes.mjs:333. And docs/guide.md.',
      '',
    ].join('\n');
    const { html } = await renderMarkdown(source, contextFor(root), 'zh-CN');
    assert.match(html, /<a href="#" data-doc="routes\.mjs" data-project="demo" class="ref-link ref-code" title="routes\.mjs:333">routes\.mjs:333<\/a>/);
    assert.match(html, /<a href="#" data-doc="routes\.mjs" data-project="demo" class="ref-link ref-code" title="routes\.mjs">\.\/routes\.mjs<\/a>/);
    assert.match(html, /<a href="#" data-doc="package\.json" data-project="demo" class="ref-link ref-code" title="package\.json">package\.json<\/a>/);
    assert.match(html, /data-doc="CHANGELOG\.MD" data-project="demo" class="ref-link ref-doc"/);
    assert.match(html, /data-doc="docs\/guide\.md" data-project="demo" class="ref-link ref-doc"/);
    assert.match(html, /<a href="#" data-doc="docs\/adr\/0001-docked-panel-replaces-document-modal\.md" data-project="demo" class="ref-link ref-doc" title="docs\/adr\/0001-docked-panel-replaces-document-modal\.md">docs\\adr\\0001-docked-panel-replaces-document-modal\.md<\/a>/);
    assert.ok(html.includes('See <a href="#" data-doc="routes.mjs" data-project="demo" class="ref-link ref-code" title="routes.mjs">routes.mjs</a>.'));
    assert.ok(html.includes('title="routes.mjs:333">routes.mjs:333</a>.'));
    assert.ok(html.includes('title="docs/guide.md">docs/guide.md</a>.</p>'));
  });

  it('resolves relative paths against the current document directory before the project root', async () => {
    const root = await makeProject();
    const nested = { project: 'demo', file: 'docs/note.md', root };
    const { html } = await renderMarkdown('见 agents/issue-tracker.md 与 docs/guide.md 与 ../README.md', nested, 'zh-CN');
    assert.match(html, /data-doc="docs\/agents\/issue-tracker\.md"/);
    assert.match(html, /data-doc="docs\/guide\.md"/);
    assert.match(html, /data-doc="README\.md"/);
  });

  it('leaves version numbers, framework names and ordinary prose untouched', async () => {
    const root = await makeProject();
    const source = '升级到 1.2.3，Node.js 与 Vue.js 正常运行，普通中文词汇不变，and/or 也不变。';
    const { html } = await renderMarkdown(source, contextFor(root), 'zh-CN');
    assert.equal(html.includes('path-chip'), false);
    assert.equal(html.includes('ref-link'), false);
    assert.equal(findReferences('Node.js 1.2.3 Vue.js').length, 0);
  });

  it('renders missing, escaping, sensitive, unsupported and oversized paths as non-clickable chips', async () => {
    const root = await makeProject();
    await fs.writeFile(path.join(root, 'huge.md'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    const outside = path.join(root, '..', 'outside-leak.md');
    await fs.writeFile(outside, '# leak\n', 'utf8');
    const outsideDir = path.join(root, '..', path.basename(root) + '-outside');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(outsideDir, 'leak.md'), '# leak\n', 'utf8');
    await fs.symlink(outsideDir, path.join(root, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');

    const source = [
      'missing/file.md',
      '../outside-leak.md',
      'config/.env',
      'secrets/private.key',
      'secrets/cert.pem',
      'assets/image.png',
      'huge.md',
      'escape-link/leak.md',
      '.env.md',
      'id_rsa.md',
    ].join(' ');
    const { html } = await renderMarkdown(source, contextFor(root), 'zh-CN');
    for (const chip of ['missing/file.md', '../outside-leak.md', 'config/.env', 'secrets/private.key', 'secrets/cert.pem', 'assets/image.png', 'huge.md', 'escape-link/leak.md', '.env.md', 'id_rsa.md']) {
      assert.ok(html.includes(`<code class="path-chip">${chip}</code>`), `expected path chip for ${chip}`);
    }
    assert.equal(html.includes('data-doc'), false);
    assert.equal(html.includes('href='), false);

    await fs.rm(outside, { force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it('keeps absolute paths as chips without touching the lookup gate', async () => {
    const root = await makeProject();
    const calls = [];
    const lookup = async (projectRoot, rel) => { calls.push(rel); return fileInside(projectRoot, rel, { allowText: true }); };
    const absoluteFile = path.resolve(root, 'routes.mjs').replaceAll('\\', '/');
    const uncSource = `${'\\'.repeat(4)}server\\share\\doc.md`;
    const escapedUncSource = '\\\\server\\share\\doc.md'; // markdown escape collapses the leading pair to one backslash
    const rootRelativeSource = '\\docs\\foo.md';
    const source = `${absoluteFile} C:\\Users\\example\\notes.md ${uncSource} ${escapedUncSource} ${rootRelativeSource} /etc/hosts`;
    const { html } = await renderMarkdown(source, contextFor(root), 'en', { lookup });
    assert.equal(calls.length, 0, 'absolute paths never query the filesystem');
    assert.equal(html.includes('data-doc'), false);
    assert.equal((html.match(/class="path-chip"/g) ?? []).length, 6);
  });

  it('does no filesystem lookup when project or root context is missing', async () => {
    const root = await makeProject();
    const calls = [];
    const lookup = async (projectRoot, rel) => { calls.push(rel); return fileInside(projectRoot, rel, { allowText: true }); };
    const handoff = await renderMarkdown('见 routes.mjs 与 docs/guide.md', { project: null, file: 'handoff.md', root }, 'zh-CN', { lookup });
    assert.equal(calls.length, 0);
    assert.equal(handoff.html.includes('data-doc'), false);
    assert.equal((handoff.html.match(/class="path-chip"/g) ?? []).length, 2);

    const noRoot = await renderMarkdown('见 routes.mjs', { project: 'demo', file: 'note.md' }, 'zh-CN', { lookup });
    assert.equal(calls.length, 0);
    assert.ok(noRoot.html.includes('<code class="path-chip">routes.mjs</code>'));
  });

  it('never rewrites code spans, fenced code, existing links or headings', async () => {
    const root = await makeProject();
    const source = [
      '# routes.mjs',
      '',
      '`routes.mjs`',
      '',
      '```js',
      'const target = "routes.mjs";',
      '```',
      '',
      '[routes.mjs](guide.md)',
      '',
    ].join('\n');
    const { html } = await renderMarkdown(source, contextFor(root), 'en');
    assert.match(html, /<h1 id="routesmjs">routes\.mjs<\/h1>/);
    assert.ok(html.includes('<code>routes.mjs</code>'), 'inline code stays untouched');
    assert.ok(html.includes('target = <span class="hljs-string">&quot;routes.mjs&quot;</span>;'));
    assert.ok(html.includes('<a href="#" data-doc="guide.md">routes.mjs</a>'), 'existing link text is not nested');
    assert.equal(html.includes('ref-link'), false);
    assert.equal(html.includes('path-chip'), false);
    assert.equal(html.includes('<a href="#" data-doc="routes.mjs"'), false);
  });

  it('deduplicates repeated candidates and caches results for fifteen seconds', async () => {
    const root = await makeProject();
    const calls = [];
    const lookup = async (projectRoot, rel, opts) => { calls.push(rel); return fileInside(projectRoot, rel, opts); };
    const source = 'routes.mjs routes.mjs routes.mjs';
    const first = await renderMarkdown(source, contextFor(root), 'en', { lookup, now: () => 1000 });
    assert.equal(calls.length, 1, 'the same candidate is queried once per document');
    assert.equal((first.html.match(/data-doc="routes\.mjs"/g) ?? []).length, 3);

    const second = await renderMarkdown(source, contextFor(root), 'en', { lookup, now: () => 2000 });
    assert.equal(calls.length, 1, 'a cache hit skips the filesystem');
    assert.equal((second.html.match(/data-doc="routes\.mjs"/g) ?? []).length, 3);

    const expired = await renderMarkdown(source, contextFor(root), 'en', { lookup, now: () => 17000 });
    assert.equal(calls.length, 2, 'entries expire after the 15 second TTL');
    assert.equal((expired.html.match(/data-doc="routes\.mjs"/g) ?? []).length, 3);

    clearReferenceCache();
    const beforeVariants = calls.length;
    const variants = await renderMarkdown('routes.mjs:12 routes.mjs:13 ./routes.mjs', contextFor(root), 'en', { lookup, now: () => 20000 });
    assert.equal(calls.length - beforeVariants, 1, 'line suffixes and ./ variants share one lookup');
    assert.equal((variants.html.match(/data-doc="routes\.mjs"/g) ?? []).length, 3);
  });

  it('caps distinct filesystem lookups at forty candidates per document', async () => {
    const root = await makeProject();
    const calls = [];
    const lookup = async (projectRoot, rel, opts) => { calls.push(rel); return fileInside(projectRoot, rel, opts); };
    const names = Array.from({ length: 45 }, (_, index) => `file${String(index + 1).padStart(2, '0')}.md`);
    for (const name of names) await fs.writeFile(path.join(root, name), '# file\n', 'utf8');
    const source = names.join(' ');
    const { html } = await renderMarkdown(source, contextFor(root), 'en', { lookup });
    assert.equal(calls.length, 40);
    assert.equal((html.match(/data-doc="/g) ?? []).length, 40);
    assert.equal((html.match(/class="path-chip"/g) ?? []).length, 5);
    for (const name of names.slice(40)) {
      assert.ok(html.includes(`<code class="path-chip">${name}</code>`));
    }
  });

  it('honors authorized directory links when resolving project references', async () => {
    const root = await makeProject();
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-mount-'));
    const mountReal = await fs.realpath(outside);
    tempDirs.push(mountReal);
    await fs.writeFile(path.join(mountReal, 'mounted.md'), '# Mounted\n', 'utf8');
    await fs.symlink(mountReal, path.join(root, 'mounted'), process.platform === 'win32' ? 'junction' : 'dir');
    const context = { project: 'demo', file: 'note.md', root, allowedLinks: ['mounted'] };
    const { html } = await renderMarkdown('见 mounted/mounted.md', context, 'en');
    assert.match(html, /<a href="#" data-doc="mounted\/mounted\.md" data-project="demo" class="ref-link ref-doc"/);
  });

  it('combines fences, bare URLs, path references, missing paths, line suffixes and duplicate headings without cross-talk', async () => {
    const root = await makeProject();
    const source = [
      '# 组合样例',
      '',
      '## 路径小节',
      '',
      '正文同时引用 routes.mjs:333、docs/guide.md、missing/nope.js、config/.env、https://example.com/routes.mjs。与 <script>alert(1)</script> 以及 `docs/guide.md`。',
      '',
      '```js',
      'import x from "routes.mjs";',
      '// see https://example.com/routes.mjs and docs/guide.md',
      'const html = "<script>alert(1)</script>";',
      '```',
      '',
      '## routes.mjs 路径小节',
      '',
      '### routes.mjs 路径小节',
      '',
    ].join('\n');
    const { html, toc } = await renderMarkdown(source, contextFor(root), 'zh-CN');

    // Prose references resolve to panel links or non-clickable chips without touching bare URLs.
    assert.match(html, /<a href="#" data-doc="routes\.mjs" data-project="demo" class="ref-link ref-code" title="routes\.mjs:333">routes\.mjs:333<\/a>/);
    assert.match(html, /<a href="#" data-doc="docs\/guide\.md" data-project="demo" class="ref-link ref-doc" title="docs\/guide\.md">docs\/guide\.md<\/a>/);
    assert.ok(html.includes('<code class="path-chip">missing/nope.js</code>'));
    assert.ok(html.includes('<code class="path-chip">config/.env</code>'));
    assert.match(html, /<a href="https:\/\/example\.com\/routes\.mjs" target="_blank" rel="noreferrer noopener">https:\/\/example\.com\/routes\.mjs<\/a>。/);
    assert.ok(html.includes('<code>docs/guide.md</code>'), 'inline code stays plain code');

    // Fenced code keeps highlight spans and escaped script text, never reference links or chips.
    const fenceMatch = html.match(/<div class="code-block">[\s\S]*?<\/pre><\/div>/);
    assert.ok(fenceMatch, 'fenced block renders inside code-block wrapper');
    const fenceHtml = fenceMatch[0];
    assert.match(fenceHtml, /<span class="code-lang">js<\/span>/);
    assert.match(fenceHtml, /data-copy-code="true">复制代码<\/button>/);
    assert.match(fenceHtml, /<span class="hljs-keyword">import<\/span>/);
    assert.ok(fenceHtml.includes('&quot;routes.mjs&quot;'));
    assert.ok(fenceHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(fenceHtml.includes('<script>'), false);
    assert.equal(fenceHtml.includes('ref-link'), false);
    assert.equal(fenceHtml.includes('path-chip'), false);
    assert.equal(fenceHtml.includes('data-doc'), false);

    // Duplicate headings get clean unique ids (no path chips inside headings) and toc matches 1:1.
    assert.deepEqual(toc, [
      { level: 2, text: '路径小节', id: '路径小节' },
      { level: 2, text: 'routes.mjs 路径小节', id: 'routesmjs-路径小节' },
      { level: 3, text: 'routes.mjs 路径小节', id: 'routesmjs-路径小节-1' },
    ]);
    for (const entry of toc) {
      assert.ok(html.includes(`<h${entry.level} id="${entry.id}">${entry.text}</h${entry.level}>`), `heading ${entry.id} renders cleanly`);
    }
    assert.equal(html.includes('<script>'), false);
    let anchorDepth = 0;
    let maxAnchorDepth = 0;
    for (const match of html.matchAll(/<(\/?)a\b[^>]*>/g)) {
      anchorDepth = match[1] ? Math.max(0, anchorDepth - 1) : anchorDepth + 1;
      maxAnchorDepth = Math.max(maxAnchorDepth, anchorDepth);
    }
    assert.equal(maxAnchorDepth, 1, 'no nested anchors anywhere in the rendered HTML');
    assert.equal(/\sstyle=/i.test(html), false, 'no inline styles');
    assert.equal(html.includes('[object Promise]'), false);
  });
});
