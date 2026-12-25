import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRouter, reorderProjects, securityHeaders } from '../routes.mjs';

const tempDirs = [];
const publicRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

async function makeTempDir(prefix = 'matt-deck-routes-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

async function makeRouter() {
  const root = await makeTempDir();
  const project = path.join(root, 'sample-project');
  const skills = path.join(root, 'skills');
  const handoffs = path.join(root, 'handoffs');
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(skills, { recursive: true });
  await fs.mkdir(handoffs, { recursive: true });
  await fs.writeFile(path.join(project, 'note.md'), '# 示例标题\n\n正文内容\n', 'utf8');
  const configPath = path.join(root, 'deck.json');
  await fs.writeFile(configPath, JSON.stringify({
    projects: [{ id: 'sample', name: '样例项目', root: project }],
    handoffs: [],
  }, null, 2), 'utf8');
  const rawRoute = createRouter({ configPath, appRoot: root, skillRoot: skills, defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: handoffs });
  const route = (input = {}) => rawRoute({ acceptLanguage: 'zh-CN', ...input });
  return { root, project, skills, configPath, handoffs, route, rawRoute };
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('transport-agnostic router', () => {
  it('returns the deck catalog with parsed projects and empty handoffs', async () => {
    const { route } = await makeRouter();
    const result = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(result.status, 200);
    assert.match(result.headers['Content-Type'], /application\/json/);
    assert.equal(result.headers['Cache-Control'], 'no-store');
    assert.equal(result.headers['Content-Security-Policy'], securityHeaders['Content-Security-Policy']);
    const payload = JSON.parse(result.body);
    assert.equal(payload.projects.length, 1);
    assert.equal(payload.projects[0].id, 'sample');
    assert.deepEqual(payload.handoffs, []);
    assert.match(payload.version, /^\d+\.\d+\.\d+$/, 'deck payload exposes the package version');
  });

  it('renders spec section bodies to HTML in the deck catalog next to map sections and decisions', async () => {
    const { route, project } = await makeRouter();
    const featureDir = path.join(project, '.scratch', 'feat');
    await fs.mkdir(featureDir, { recursive: true });
    await fs.writeFile(path.join(featureDir, 'spec.md'), [
      '# 示例规格', '',
      '## 用户故事', '',
      '1. 作为读者，需要**发起预约**。', '',
      '## 测试决策', '',
      '只验证外部行为，见[验收清单](issues/01-check.md)。', '',
      '## 实施决策', '',
      '- 队列按发起时间排序。',
    ].join('\n'), 'utf8');
    await fs.writeFile(path.join(featureDir, 'map.md'), '# 示例地图\n\n## 决策索引\n\n- 决策一。\n', 'utf8');

    const result = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(result.status, 200);
    const feature = JSON.parse(result.body).projects[0].features.find(item => item.id === '.scratch/feat');
    assert.deepEqual(feature.spec.sections.map(section => [section.id, section.count]), [['stories', 1], ['testing', 0]]);
    assert.match(feature.spec.sections[0].html, /<ol>\n<li>作为读者，需要<strong>发起预约<\/strong>。<\/li>\n<\/ol>/);
    // Relative document links resolve against the spec file, as for map sections.
    assert.match(feature.spec.sections[1].html, /<a href="#" data-doc="\.scratch\/feat\/issues\/01-check\.md">验收清单<\/a>/);
    assert.equal(feature.spec.sections[0].body, '1. 作为读者，需要**发起预约**。', 'rendering leaves the raw body untouched');
    assert.match(feature.mapSections[0].html, /<ul>\n<li>决策一。<\/li>\n<\/ul>/, 'map sections keep their HTML');
    // Map decisions come first, then spec decisions, as before this change.
    assert.deepEqual(feature.decisions.map(decision => decision.title), ['决策索引', '实施决策']);
    assert.match(feature.decisions[1].html, /<ul>\n<li>队列按发起时间排序。<\/li>\n<\/ul>/, 'decisions keep their HTML');
    assert.ok(feature.spec.sections.every(section => section.id !== 'decisions'), 'implementation decisions stay out');
  });

  it('leaves specs without template sections free of the sections field in the deck catalog', async () => {
    const { route, project } = await makeRouter();
    const featureDir = path.join(project, '.scratch', 'plain');
    await fs.mkdir(featureDir, { recursive: true });
    await fs.writeFile(path.join(featureDir, 'spec.md'), '# 自由结构\n\n没有模板分段的正文。\n', 'utf8');

    const result = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(result.status, 200);
    const feature = JSON.parse(result.body).projects[0].features.find(item => item.id === '.scratch/plain');
    assert.equal('sections' in feature.spec, false);
    assert.equal(feature.spec.summary, '没有模板分段的正文。');
  });

  it('renders a markdown document inside the project boundary', async () => {
    const { route } = await makeRouter();
    const params = new URLSearchParams({ project: 'sample', file: 'note.md' });
    const result = await route({ method: 'GET', pathname: '/api/doc', searchParams: params });
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body);
    assert.equal(payload.title, '示例标题');
    assert.match(payload.html, /<h1/);
    assert.match(payload.html, /正文内容/);
    assert.deepEqual(payload.toc, []);
  });

  it('returns an outline whose ids match the rendered headings, empty for plain text via GET /api/doc', async () => {
    const { route, project } = await makeRouter();
    await fs.writeFile(path.join(project, 'outline.md'), [
      '# 大纲文档',
      '',
      '## 小节',
      '',
      '### 小节',
      '',
      '## 小节',
      '',
      '## !!!',
      '',
    ].join('\n'), 'utf8');
    await fs.writeFile(path.join(project, 'notes.txt'), '纯文本没有大纲\n', 'utf8');
    const res = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file: 'outline.md' }),
    });
    assert.equal(res.status, 200);
    const payload = JSON.parse(res.body);
    assert.deepEqual(payload.toc, [
      { level: 2, text: '小节', id: '小节' },
      { level: 3, text: '小节', id: '小节-1' },
      { level: 2, text: '小节', id: '小节-2' },
      { level: 2, text: '!!!', id: 'section' },
    ]);
    for (const entry of payload.toc) {
      assert.ok(payload.html.includes(`id="${entry.id}"`), `toc id ${entry.id} must equal the rendered heading id`);
    }

    const textRes = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file: 'notes.txt' }),
    });
    assert.equal(textRes.status, 200);
    const textPayload = JSON.parse(textRes.body);
    assert.equal(textPayload.isPlainText, true);
    assert.deepEqual(textPayload.toc, [], 'plain text documents return an empty outline');
  });

  it('highlights fenced code through GET /api/doc and awaits spec section path rendering', async () => {
    const { route, project } = await makeRouter();
    await fs.writeFile(path.join(project, 'code.md'), '# 代码\n\n```js\nconst rendered = true;\n```\n', 'utf8');
    const codeRes = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file: 'code.md' }),
    });
    assert.equal(codeRes.status, 200);
    const codePayload = JSON.parse(codeRes.body);
    assert.match(codePayload.html, /<div class="code-block">/);
    assert.match(codePayload.html, /data-copy-code="true"/);
    assert.match(codePayload.html, /<span class="hljs-keyword">const<\/span>/);

    const featureDir = path.join(project, '.scratch', 'async-render');
    await fs.mkdir(featureDir, { recursive: true });
    await fs.writeFile(path.join(project, 'routes.mjs'), 'export const routes = 1;\n', 'utf8');
    await fs.writeFile(path.join(featureDir, 'spec.md'), [
      '# 异步渲染',
      '',
      '## 用户故事',
      '',
      '见 routes.mjs:12 与 missing/file.md。',
      '',
    ].join('\n'), 'utf8');
    const deckRes = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(deckRes.status, 200);
    const feature = JSON.parse(deckRes.body).projects[0].features.find(item => item.id === '.scratch/async-render');
    assert.match(feature.spec.sections[0].html, /<a href="#" data-doc="routes\.mjs" data-project="sample" class="ref-link ref-code" title="routes\.mjs:12">routes\.mjs:12<\/a>/);
    assert.ok(feature.spec.sections[0].html.includes('<code class="path-chip">missing/file.md</code>'));
  });

  it('links existing project files in documents and renders other paths as safe non-clickable chips via GET /api/doc', async () => {
    const { project, handoffs, route } = await makeRouter();
    await fs.mkdir(path.join(project, 'config'), { recursive: true });
    await fs.mkdir(path.join(project, 'assets'), { recursive: true });
    await fs.mkdir(path.join(project, 'docs'), { recursive: true });
    await fs.writeFile(path.join(project, 'routes.mjs'), 'const routes = 1;\n', 'utf8');
    await fs.writeFile(path.join(project, 'package.json'), '{"name":"sample"}\n', 'utf8');
    await fs.writeFile(path.join(project, 'docs', 'guide.md'), '# 指南\n', 'utf8');
    await fs.writeFile(path.join(project, 'config', '.env'), 'SECRET=1\n', 'utf8');
    await fs.writeFile(path.join(project, 'assets', 'image.png'), 'png', 'utf8');
    await fs.writeFile(path.join(project, 'refs.md'), [
      '# 引用测试',
      '',
      '见 routes.mjs:12、docs/guide.md、package.json、missing/file.md、../deck.json、config/.env、assets/image.png。',
      '',
    ].join('\n'), 'utf8');

    const res = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file: 'refs.md' }),
    });
    assert.equal(res.status, 200);
    const { html } = JSON.parse(res.body);
    assert.match(html, /<a href="#" data-doc="routes\.mjs" data-project="sample" class="ref-link ref-code" title="routes\.mjs:12">routes\.mjs:12<\/a>/);
    assert.match(html, /<a href="#" data-doc="docs\/guide\.md" data-project="sample" class="ref-link ref-doc"/);
    assert.match(html, /<a href="#" data-doc="package\.json" data-project="sample" class="ref-link ref-code"/);
    for (const chip of ['missing/file.md', '../deck.json', 'config/.env', 'assets/image.png']) {
      assert.ok(html.includes(`<code class="path-chip">${chip}</code>`), `expected path chip for ${chip}`);
      assert.equal(html.includes(`data-doc="${chip}"`), false);
      assert.equal(html.includes(`href="${chip}"`), false);
    }

    const handoffName = 'handoff-refs-20261223.md';
    await fs.writeFile(path.join(handoffs, handoffName), '# Handoff: 引用测试\n\n见 routes.mjs。\n', 'utf8');
    const handoffRes = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'handoff', file: 'auto:' + handoffName }),
    });
    assert.equal(handoffRes.status, 200);
    const handoffHtml = JSON.parse(handoffRes.body).html;
    assert.ok(handoffHtml.includes('<code class="path-chip">routes.mjs</code>'));
    assert.equal(handoffHtml.includes('data-doc'), false);
  });

  it('rejects documents outside the registered project root', async () => {
    const { route } = await makeRouter();
    const params = new URLSearchParams({ project: 'sample', file: '../deck.json' });
    const result = await route({ method: 'GET', pathname: '/api/doc', searchParams: params });
    assert.equal(result.status, 400);
    assert.equal(JSON.parse(result.body).error, '文档超出项目目录');
  });

  it('serves the whitelisted static assets and returns 404 for everything else', async () => {
    const { route } = await makeRouter();
    const page = await route({ method: 'GET', pathname: '/' });
    assert.equal(page.status, 200);
    assert.match(page.headers['Content-Type'], /text\/html/);
    assert.match(page.body, /<title>Matt 工作台<\/title>/);
    assert.match(page.body, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/, 'page links the SVG favicon');
    assert.ok(!page.body.includes('href="data:,"'), 'blank data URI favicon is gone');
    const favicon = await route({ method: 'GET', pathname: '/favicon.svg' });
    assert.equal(favicon.status, 200, 'favicon is whitelisted');
    assert.equal(favicon.headers['Content-Type'], 'image/svg+xml; charset=utf-8');
    assert.match(favicon.body, /<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, 'favicon is a valid SVG document');
    const asset = await route({ method: 'GET', pathname: '/app.js' });
    assert.equal(asset.status, 200);
    assert.match(asset.headers['Content-Type'], /text\/javascript/);
    const dock = await route({ method: 'GET', pathname: '/dock.mjs' });
    assert.equal(dock.status, 200, 'dock module is whitelisted');
    assert.match(dock.headers['Content-Type'], /text\/javascript/);
    assert.match(dock.body, /DOCK_STORAGE_KEY/);
    const docTree = await route({ method: 'GET', pathname: '/doc-tree.mjs' });
    assert.equal(docTree.status, 200, 'doc-tree module is whitelisted');
    assert.match(docTree.headers['Content-Type'], /text\/javascript/);
    assert.match(docTree.body, /buildDocTree/);
    for (const pathname of ['/index.html', '/../server.mjs', '/api/nope', '/style.css/extra']) {
      const missing = await route({ method: 'GET', pathname });
      assert.equal(missing.status, 404, pathname);
      assert.equal(JSON.parse(missing.body).error, '找不到这个页面');
    }
  });

  it('returns bilingual 404 and validation errors from Accept-Language or default fallback', async () => {
    const { route, rawRoute } = await makeRouter();
    for (const pathname of ['/index.html', '/../server.mjs', '/api/nope', '/style.css/extra']) {
      const en = await rawRoute({ method: 'GET', pathname, acceptLanguage: 'en-US,en;q=0.9' });
      assert.equal(en.status, 404, pathname);
      assert.equal(JSON.parse(en.body).error, 'Page not found');
    }
    const weighted = await rawRoute({ method: 'GET', pathname: '/api/nope', acceptLanguage: 'fr-FR,zh-CN;q=0.8' });
    assert.equal(JSON.parse(weighted.body).error, '找不到这个页面');

    const outsideEn = await rawRoute({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file: '../deck.json' }),
      acceptLanguage: 'en-US,en;q=0.9',
    });
    assert.equal(outsideEn.status, 400);
    assert.equal(JSON.parse(outsideEn.body).error, 'Document is outside the project directory');

    const plainEn = await rawRoute({ method: 'POST', pathname: '/api/projects', contentType: 'text/plain', rawBody: '{}', acceptLanguage: 'en' });
    assert.equal(JSON.parse(plainEn.body).error, 'JSON body required');
    const hugeEn = await rawRoute({ method: 'POST', pathname: '/api/projects', contentType: 'application/json', rawBody: 'x'.repeat(33000), acceptLanguage: 'en' });
    assert.equal(JSON.parse(hugeEn.body).error, 'Request body too large');
    const badJsonEn = await rawRoute({ method: 'POST', pathname: '/api/projects', contentType: 'application/json', rawBody: '{bad', acceptLanguage: 'en' });
    assert.equal(JSON.parse(badJsonEn.body).error, 'Invalid JSON body');

    const relativeRoot = await rawRoute({
      method: 'POST',
      pathname: '/api/projects',
      contentType: 'application/json',
      rawBody: JSON.stringify({ root: 'relative/path' }),
      acceptLanguage: 'en',
    });
    assert.equal(JSON.parse(relativeRoot.body).error, 'Enter an absolute local directory path');

    const missingProject = await rawRoute({ method: 'GET', pathname: '/api/project-docs', searchParams: new URLSearchParams({ project: 'nope' }), acceptLanguage: 'en' });
    assert.equal(JSON.parse(missingProject.body).error, 'Project registration not found');
    assert.equal((await route({ method: 'GET', pathname: '/api/project-docs', searchParams: new URLSearchParams({ project: 'nope' }) })).status, 404);
  });

  it('localizes rendered checkbox aria-labels per request locale', async () => {
    const { route, rawRoute, project } = await makeRouter();
    await fs.writeFile(path.join(project, 'tasks.md'), '# Tasks\n\n- [ ] pending item\n- [x] done item\n', 'utf8');
    const en = await rawRoute({ method: 'GET', pathname: '/api/doc', searchParams: new URLSearchParams({ project: 'sample', file: 'tasks.md' }), acceptLanguage: 'en' });
    const enHtml = JSON.parse(en.body).html;
    assert.match(enHtml, /aria-label="Unchecked"/);
    assert.match(enHtml, /aria-label="Checked"/);
    const zh = await route({ method: 'GET', pathname: '/api/doc', searchParams: new URLSearchParams({ project: 'sample', file: 'tasks.md' }) });
    const zhHtml = JSON.parse(zh.body).html;
    assert.match(zhHtml, /aria-label="未勾选"/);
    assert.match(zhHtml, /aria-label="已勾选"/);
  });

  it('serves bilingual skill names and upstream rate-limit errors via GET /api/skills', async () => {
    const root = await makeTempDir();
    const skills = path.join(root, 'skills');
    await fs.mkdir(path.join(skills, 'triage'), { recursive: true });
    await fs.writeFile(path.join(skills, 'triage', 'SKILL.md'), '---\nname: triage\ndescription: Triage issues.\n---\n', 'utf8');
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const upstreamClient = async () => ({
      ok: false,
      error: 'GitHub API 限流（HTTP 429）',
      errorInfo: { status: 429, rateLimited: true, reset: null, hasToken: false },
    });
    const route = createRouter({ configPath, appRoot: root, skillRoot: skills, defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: root, upstreamClient });

    const en = JSON.parse((await route({ method: 'GET', pathname: '/api/skills', acceptLanguage: 'en' })).body);
    assert.equal(en.skills.find(s => s.id === 'triage').name, 'triage');
    assert.equal(en.upstream.error, 'GitHub API rate limit exceeded (HTTP 429); set the GITHUB_TOKEN environment variable to increase quota');

    const zh = JSON.parse((await route({ method: 'GET', pathname: '/api/skills', acceptLanguage: 'zh-CN' })).body);
    assert.equal(zh.skills.find(s => s.id === 'triage').name, '分流外部问题');
    assert.equal(zh.upstream.error, 'GitHub API 限流（HTTP 429）；可设置 GITHUB_TOKEN 环境变量提高请求额度');

    const baselineEn = await route({ method: 'POST', pathname: '/api/skills/baseline', acceptLanguage: 'en' });
    assert.equal(baselineEn.status, 502);
    assert.match(JSON.parse(baselineEn.body).error, /rate limit exceeded/);
  });

  it('registers a project through the same config writer used by the HTTP server', async () => {
    const { root, route, configPath } = await makeRouter();
    const second = path.join(root, 'second-project');
    await fs.mkdir(second, { recursive: true });
    const result = await route({
      method: 'POST',
      pathname: '/api/projects',
      contentType: 'application/json',
      rawBody: JSON.stringify({ root: second, name: '第二个项目' }),
    });
    assert.equal(result.status, 201);
    assert.deepEqual(JSON.parse(result.body), { ok: true });
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.projects.length, 2);
    assert.equal(saved.projects[1].name, '第二个项目');
  });

  it('validates, persists, preserves, merges, and clears project dirs via POST /api/projects', async () => {
    const { root, route, configPath } = await makeRouter();
    const proj = path.join(root, 'custom-dirs-project');
    const outside = path.join(root, 'outside-dirs');
    await Promise.all([
      fs.mkdir(path.join(proj, 'in'), { recursive: true }),
      fs.mkdir(path.join(proj, 'err'), { recursive: true }),
      fs.mkdir(path.join(proj, 'work', 'tasks'), { recursive: true }),
      fs.mkdir(path.join(proj, 'docs', 'research'), { recursive: true }),
      fs.mkdir(path.join(proj, 'notes'), { recursive: true }),
      fs.mkdir(outside, { recursive: true }),
    ]);
    await fs.writeFile(path.join(proj, 'plain-file.md'), '# Not a dir\n', 'utf8');
    await fs.symlink(outside, path.join(proj, 'linked-out'), process.platform === 'win32' ? 'junction' : 'dir');

    const post = body => route({
      method: 'POST',
      pathname: '/api/projects',
      contentType: 'application/json',
      rawBody: JSON.stringify(body),
    });

    // 1. Create with newline-delimited knowledge and trailing slashes
    const created = await post({
      root: proj,
      name: '自定义目录项目',
      dirs: {
        inbox: 'in/',
        bugs: '',
        tasks: './work/tasks/',
        knowledge: 'docs/research/\n./docs/research\nnotes\n',
      },
    });
    assert.equal(created.status, 201);
    let saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const record = saved.projects.find(item => item.name === '自定义目录项目');
    assert.deepEqual(record.dirs, {
      inbox: 'in',
      tasks: 'work/tasks',
      knowledge: ['docs/research', 'notes'],
    });
    assert.equal('bugs' in record.dirs, false);

    // 2. Duplicate-add without dirs preserves existing dirs
    const dupOmit = await post({ root: proj, name: '自定义目录项目' });
    assert.equal(dupOmit.status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.projects.find(item => item.id === record.id).dirs, {
      inbox: 'in',
      tasks: 'work/tasks',
      knowledge: ['docs/research', 'notes'],
    });

    // 3. Duplicate-add with partial dirs performs non-destructive merge
    const dupMerge = await post({
      root: proj,
      dirs: { bugs: 'err', inbox: '', knowledge: ['notes', 'docs/research'] },
    });
    assert.equal(dupMerge.status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.projects.find(item => item.id === record.id).dirs, {
      inbox: 'in',
      bugs: 'err',
      tasks: 'work/tasks',
      knowledge: ['docs/research', 'notes'],
    });

    // 4. Edit mode without dirs preserves existing dirs
    const editOmit = await post({ id: record.id, mode: 'edit', root: proj, name: '改名后项目' });
    assert.equal(editOmit.status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.projects.find(item => item.id === record.id).dirs, {
      inbox: 'in',
      bugs: 'err',
      tasks: 'work/tasks',
      knowledge: ['docs/research', 'notes'],
    });

    // 5. Edit mode replaces dirs; all-empty or null removes dirs field completely
    const editReplace = await post({
      id: record.id,
      mode: 'edit',
      root: proj,
      dirs: { inbox: 'in', knowledge: ['notes'] },
    });
    assert.equal(editReplace.status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.projects.find(item => item.id === record.id).dirs, {
      inbox: 'in',
      knowledge: ['notes'],
    });

    const editClear = await post({
      id: record.id,
      mode: 'edit',
      root: proj,
      dirs: { inbox: '', bugs: '', tasks: '', knowledge: '' },
    });
    assert.equal(editClear.status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal('dirs' in saved.projects.find(item => item.id === record.id), false);

    // Set again then clear with dirs: null
    assert.equal((await post({ id: record.id, mode: 'edit', root: proj, dirs: { bugs: 'err' } })).status, 201);
    assert.equal((await post({ id: record.id, mode: 'edit', root: proj, dirs: null })).status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal('dirs' in saved.projects.find(item => item.id === record.id), false);

    // 6. Security & validation rejections
    const invalidCases = [
      [{ inbox: '/abs/path' }, /相对路径/],
      [{ bugs: 'C:/Windows/Temp' }, /相对路径/],
      [{ tasks: '\\root-relative' }, /相对路径/],
      [{ inbox: '../outside-dirs' }, /超出项目目录/],
      [{ knowledge: ['linked-out'] }, /超出项目目录/],
      [{ tasks: 'no-such-dir' }, /不存在/],
      [{ bugs: 'plain-file.md' }, /有效目录/],
      ['not-an-object', /无效/],
      [['in'], /无效/],
    ];
    for (const [badDirs, expectedMsg] of invalidCases) {
      const res = await post({ id: record.id, mode: 'edit', root: proj, dirs: badDirs });
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(badDirs)}`);
      assert.match(JSON.parse(res.body).error, expectedMsg, `unexpected error for ${JSON.stringify(badDirs)}`);
    }

    // 7. trackerRoots rejects Windows drive and leading-slash absolute paths
    for (const badRoot of ['C:/outside', 'C:outside', '\\root-rel', '/abs/root']) {
      const res = await post({ id: record.id, mode: 'edit', root: proj, trackerRoots: [badRoot] });
      assert.equal(res.status, 400, `expected 400 for trackerRoot ${badRoot}`);
      assert.match(JSON.parse(res.body).error, /相对路径/);
    }

    // 8. Duplicate-add non-destructive merge sanitizes malformed prev.knowledge entries
    const dirtyConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const targetEntry = dirtyConfig.projects.find(item => item.id === record.id);
    targetEntry.dirs = { knowledge: ['  notes  ', '', '   ', null, 123, { bad: true }] };
    await fs.writeFile(configPath, JSON.stringify(dirtyConfig, null, 2), 'utf8');

    const cleanedMerge = await post({
      root: proj,
      dirs: { knowledge: ['docs/research', 'notes'] },
    });
    assert.equal(cleanedMerge.status, 201);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.projects.find(item => item.id === record.id).dirs, {
      knowledge: ['notes', 'docs/research'],
    });
  });

  it('rejects non-JSON and oversized request bodies', async () => {
    const { route } = await makeRouter();
    const plain = await route({ method: 'POST', pathname: '/api/projects', contentType: 'text/plain', rawBody: '{}' });
    assert.equal(plain.status, 400);
    assert.equal(JSON.parse(plain.body).error, '需要 JSON 格式');
    const huge = await route({
      method: 'POST',
      pathname: '/api/projects',
      contentType: 'application/json',
      rawBody: JSON.stringify({ pad: 'x'.repeat(33000) }),
    });
    assert.equal(huge.status, 400);
    assert.equal(JSON.parse(huge.body).error, '请求过大');
  });

  it('lists project documents on demand via GET /api/project-docs without modifying /api/deck', async () => {
    const { project, route, configPath } = await makeRouter();
    await fs.mkdir(path.join(project, '.agentic-dev'), { recursive: true });
    await fs.mkdir(path.join(project, '.scratch', 'demo'), { recursive: true });
    await fs.mkdir(path.join(project, 'docs'), { recursive: true });
    await fs.mkdir(path.join(project, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(project, 'release'), { recursive: true });
    await fs.writeFile(path.join(project, '.agentic-dev', 'index.md'), '# Wiki 索引\n', 'utf8');
    await fs.writeFile(path.join(project, '.scratch', 'demo', 'spec.md'), '# 规格\n', 'utf8');
    await fs.writeFile(path.join(project, 'docs', 'guide.md'), '# 指南\n', 'utf8');
    await fs.writeFile(path.join(project, 'node_modules', 'pkg', 'README.md'), '# Ignored\n', 'utf8');
    await fs.writeFile(path.join(project, 'release', 'notes.md'), '# Ignored\n', 'utf8');
    await fs.writeFile(path.join(project, 'config.json'), '{"name":"demo"}\n', 'utf8');
    await fs.writeFile(path.join(project, '.env'), 'SECRET=1\n', 'utf8');
    await fs.writeFile(path.join(project, 'private.key'), 'KEY\n', 'utf8');

    const mdRes = await route({
      method: 'GET',
      pathname: '/api/project-docs',
      searchParams: new URLSearchParams({ project: 'sample' }),
    });
    assert.equal(mdRes.status, 200);
    const mdPayload = JSON.parse(mdRes.body);
    assert.equal(mdPayload.projectId, 'sample');
    assert.equal(mdPayload.includeText, false);
    assert.deepEqual(
      mdPayload.files.map(f => f.path),
      ['.agentic-dev/index.md', '.scratch/demo/spec.md', 'docs/guide.md', 'note.md'],
    );

    const textRes = await route({
      method: 'GET',
      pathname: '/api/project-docs',
      searchParams: new URLSearchParams({ project: 'sample', includeText: '1' }),
    });
    assert.equal(textRes.status, 200);
    const textPayload = JSON.parse(textRes.body);
    assert.equal(textPayload.includeText, true);
    assert.deepEqual(
      textPayload.files.map(f => f.path),
      ['.agentic-dev/index.md', '.scratch/demo/spec.md', 'config.json', 'docs/guide.md', 'note.md'],
    );

    const trueRes = await route({
      method: 'GET',
      pathname: '/api/project-docs',
      searchParams: new URLSearchParams({ project: 'sample', includeText: 'true' }),
    });
    assert.equal(trueRes.status, 200);
    assert.equal(JSON.parse(trueRes.body).includeText, true);

    const missingProject = await route({
      method: 'GET',
      pathname: '/api/project-docs',
      searchParams: new URLSearchParams({ project: 'unknown' }),
    });
    assert.equal(missingProject.status, 404);

    // /api/deck remains unmodified without full file tree
    const deckRes = await route({ method: 'GET', pathname: '/api/deck' });
    const deckPayload = JSON.parse(deckRes.body);
    assert.equal('files' in deckPayload.projects[0], false);

    // Inaccessible project directory returns 400 JSON
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    saved.projects.push({ id: 'broken', name: '失效项目', root: path.join(project, 'missing-dir') });
    await fs.writeFile(configPath, JSON.stringify(saved, null, 2), 'utf8');
    const brokenRes = await route({
      method: 'GET',
      pathname: '/api/project-docs',
      searchParams: new URLSearchParams({ project: 'broken' }),
    });
    assert.equal(brokenRes.status, 400);
    assert.match(JSON.parse(brokenRes.body).error, /不存在/);
  });

  it('serves the knowledge list on demand via GET /api/project-knowledge', async () => {
    const { project, route } = await makeRouter();
    await fs.mkdir(path.join(project, '.agentic-dev', 'knowledge'), { recursive: true });
    await fs.mkdir(path.join(project, '.agentic-dev', 'logs'), { recursive: true });
    await fs.writeFile(path.join(project, '.agentic-dev', 'knowledge', 'note.md'), [
      '---',
      'title: 闭馆日顺延规则核对要点',
      'type: knowledge',
      'tags: [circulation]',
      'aliases: [闭馆日顺延]',
      'lifecycle: current',
      'created: 2026-11-16',
      'updated: 2026-11-16',
      '---',
      '',
      '# 闭馆日顺延规则核对要点',
      '',
    ].join('\n'), 'utf8');
    await fs.writeFile(path.join(project, '.agentic-dev', 'logs', 'trial.md'), '# 对账脚本试跑记录\n', 'utf8');

    const result = await route({
      method: 'GET',
      pathname: '/api/project-knowledge',
      searchParams: new URLSearchParams({ project: 'sample' }),
    });
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body);
    assert.equal(payload.truncated, false);
    assert.deepEqual(payload.dirs, ['.agentic-dev/knowledge', '.agentic-dev/logs']);
    assert.deepEqual(payload.files, [
      {
        path: '.agentic-dev/knowledge/note.md',
        title: '闭馆日顺延规则核对要点',
        type: 'knowledge',
        tags: ['circulation'],
        aliases: ['闭馆日顺延'],
        module: '',
        tier: '',
        lifecycle: 'current',
        created: '2026-11-16',
        updated: '2026-11-16',
        source: 'knowledge',
      },
      {
        path: '.agentic-dev/logs/trial.md',
        title: '对账脚本试跑记录',
        type: '',
        tags: [],
        aliases: [],
        module: '',
        tier: '',
        lifecycle: '',
        created: '',
        updated: '',
        source: 'logs',
      },
    ]);

    const missingProject = await route({
      method: 'GET',
      pathname: '/api/project-knowledge',
      searchParams: new URLSearchParams({ project: 'unknown' }),
    });
    assert.equal(missingProject.status, 404);
    assert.equal(JSON.parse(missingProject.body).error, '找不到该项目登记');
  });

  it('reads whitelisted plain-text files safely via GET /api/doc and rejects binary, oversized, sensitive, or unsupported files', async () => {
    const { project, route } = await makeRouter();
    await fs.writeFile(path.join(project, 'app.json'), '{"html":"<script>alert(1)</script> & ok"}\n', 'utf8');
    await fs.mkdir(path.join(project, 'src'), { recursive: true });
    await fs.writeFile(path.join(project, 'src', 'app.mjs'), 'const html = "<script>alert(1)</script> & ok";\n', 'utf8');
    await fs.writeFile(path.join(project, 'src', 'index.ts'), 'export const id: string = "ok";\n', 'utf8');
    await fs.writeFile(path.join(project, 'src', 'run.py'), 'print("ok")\n', 'utf8');
    await fs.writeFile(path.join(project, 'src', 'style.css'), 'body { color: #111; }\n', 'utf8');
    await fs.writeFile(path.join(project, 'src', 'index.html'), '<script>alert(1)</script>\n', 'utf8');
    await fs.writeFile(path.join(project, '.env.json'), '{"SECRET":"nope"}\n', 'utf8');
    await fs.writeFile(path.join(project, '.env'), 'SECRET=nope\n', 'utf8');
    await fs.writeFile(path.join(project, '.env.example'), 'SECRET=\n', 'utf8');
    await fs.writeFile(path.join(project, 'secret.key'), 'PRIVATE KEY\n', 'utf8');
    await fs.writeFile(path.join(project, 'id_rsa.txt'), 'PRIVATE KEY\n', 'utf8');
    await fs.writeFile(path.join(project, 'fake.txt'), Buffer.from([0x61, 0x62, 0x00, 0x63]));
    await fs.writeFile(path.join(project, 'fake.md'), Buffer.from('# title\0bin'));
    await fs.writeFile(path.join(project, 'src', 'binary.mjs'), Buffer.from('const x = "\0";'));
    await fs.writeFile(path.join(project, 'huge.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x78));
    await fs.writeFile(path.join(project, 'image.png'), 'png', 'utf8');

    const okRes = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file: 'app.json' }),
    });
    assert.equal(okRes.status, 200);
    const payload = JSON.parse(okRes.body);
    assert.equal(payload.title, 'app.json');
    assert.equal(payload.isPlainText, true);
    assert.match(payload.html, /^<pre class="plain-text"><code>[\s\S]*<\/code><\/pre>$/);
    assert.match(payload.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; ok/);
    assert.equal(/\sstyle=/i.test(payload.html), false);
    assert.equal(/\sonclick=/i.test(payload.html), false);

    for (const sourceFile of ['src/app.mjs', 'src/index.ts', 'src/run.py', 'src/style.css', 'src/index.html']) {
      const sourceRes = await route({
        method: 'GET',
        pathname: '/api/doc',
        searchParams: new URLSearchParams({ project: 'sample', file: sourceFile }),
      });
      assert.equal(sourceRes.status, 200, `expected 200 for ${sourceFile}`);
      const sourcePayload = JSON.parse(sourceRes.body);
      assert.equal(sourcePayload.title, path.basename(sourceFile));
      assert.equal(sourcePayload.isPlainText, true);
      assert.match(sourcePayload.html, /^<pre class="plain-text"><code>[\s\S]*<\/code><\/pre>$/);
      assert.equal(sourcePayload.html.includes('<script>alert(1)</script>'), false, `${sourceFile} must be escaped`);
    }

    for (const badFile of ['.env', '.env.json', '.env.example', 'secret.key', 'id_rsa.txt', 'fake.txt', 'fake.md', 'src/binary.mjs', 'huge.txt', 'image.png']) {
      const badRes = await route({
        method: 'GET',
        pathname: '/api/doc',
        searchParams: new URLSearchParams({ project: 'sample', file: badFile }),
      });
      assert.equal(badRes.status, 400, `expected 400 for ${badFile}`);
      assert.ok(JSON.parse(badRes.body).error, `expected error message for ${badFile}`);
    }
  });

  it('lists automatically discovered temporary handoffs, deduplicates manual registrations, and groups by project', async () => {
    const { root, project, configPath, handoffs, route } = await makeRouter();
    const tempFile = path.join(handoffs, 'handoff-demo-20261208.md');
    await fs.writeFile(tempFile, [
      '# Handoff: 演示交接',
      '',
      '- **日期**：2026-12-08',
      '- **项目目录**：' + project,
    ].join('\n'), 'utf8');
    await fs.writeFile(path.join(handoffs, '2026-12-07-legacy-handoff.md'), '# 旧交接\n\n- **日期**：2026-12-07\n', 'utf8');
    const outside = path.join(root, 'outside-handoff.md');
    await fs.writeFile(outside, '# 手动登记交接\n', 'utf8');
    await fs.writeFile(configPath, JSON.stringify({
      projects: [{ id: 'sample', name: '样例项目', root: project }],
      handoffs: [
        { id: 'manual-temp', file: tempFile, registered: '2026-12-08T00:00:00.000Z' },
        { id: 'manual-outside', file: outside, registered: '2026-12-07T00:00:00.000Z' },
      ],
    }, null, 2), 'utf8');

    const result = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body);
    const tempEntry = payload.handoffs.find(item => item.file === tempFile);
    assert.equal(tempEntry.source, 'auto');
    assert.equal(tempEntry.registeredId, 'manual-temp');
    assert.equal(tempEntry.title, '演示交接');
    assert.equal(tempEntry.date, '2026-12-08');
    assert.equal(tempEntry.project, '样例项目');
    assert.match(tempEntry.id, /^auto:/);
    assert.equal(payload.handoffs.filter(item => item.file === tempFile).length, 1);
    const outsideEntry = payload.handoffs.find(item => item.file === outside);
    assert.equal(outsideEntry.source, 'manual');
    assert.equal(outsideEntry.exists, true);
    assert.equal(payload.handoffs[0].project, '样例项目');
    assert.equal(payload.handoffs.at(-1).project, null);
  });

  it('opens automatically discovered handoffs by auto id and rejects forged or non-handoff temp paths', async () => {
    const { handoffs, route } = await makeRouter();
    const name = '2026-12-21-桌面界面通道交接.md';
    await fs.writeFile(path.join(handoffs, name), '# 桌面界面通信通道交接文档\n\n正文内容\n', 'utf8');
    await fs.writeFile(path.join(handoffs, 'notes.md'), '# 普通笔记\n\n正文提到 handoff 和交接。\n', 'utf8');
    const okRes = await route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'handoff', file: 'auto:' + name }),
    });
    assert.equal(okRes.status, 200);
    const payload = JSON.parse(okRes.body);
    assert.equal(payload.title, '桌面界面通信通道交接文档');
    assert.match(payload.html, /正文内容/);

    for (const bad of ['auto:../deck.json', 'auto:notes.md', 'auto:' + path.basename(path.join(handoffs, '..', 'deck.json'))]) {
      const badRes = await route({
        method: 'GET',
        pathname: '/api/doc',
        searchParams: new URLSearchParams({ project: 'handoff', file: bad }),
      });
      assert.equal(badRes.status, 404, `expected 404 for ${bad}`);
    }
  });

  it('orders handoffs newest first by file modification time within a group', async () => {
    const { handoffs, route } = await makeRouter();
    const older = path.join(handoffs, 'handoff-older-20261208.md');
    const newer = path.join(handoffs, 'handoff-newer-20261208.md');
    await fs.writeFile(older, '# Handoff: 较早交接\n\n- **日期**：2026-12-08\n', 'utf8');
    await fs.writeFile(newer, '# Handoff: 较新交接\n\n- **日期**：2026-12-08\n', 'utf8');
    await fs.utimes(older, new Date('2026-12-08T09:00:00'), new Date('2026-12-08T09:00:00'));
    await fs.utimes(newer, new Date('2026-12-08T18:30:00'), new Date('2026-12-08T18:30:00'));

    const result = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body);
    assert.deepEqual(payload.handoffs.map(item => item.title), ['较新交接', '较早交接']);
    assert.ok(payload.handoffs[0].mtimeMs > payload.handoffs[1].mtimeMs, 'mtimeMs exposed for display');
  });

  it('deletes temporary handoff files at the root and one directory deep, and treats missing targets as success', async () => {
    const { root, project, handoffs, route } = await makeRouter();
    const tempFile = path.join(handoffs, 'handoff-delete-20261208.md');
    await fs.writeFile(tempFile, '# Handoff: 待删除\n', 'utf8');
    const deleteBody = JSON.stringify({ id: 'auto:handoff-delete-20261208.md' });
    const okRes = await route({ method: 'POST', pathname: '/api/handoffs/delete', contentType: 'application/json', rawBody: deleteBody });
    assert.equal(okRes.status, 200);
    await assert.rejects(fs.stat(tempFile), { code: 'ENOENT' });
    const again = await route({ method: 'POST', pathname: '/api/handoffs/delete', contentType: 'application/json', rawBody: deleteBody });
    assert.equal(again.status, 200);

    const nested = path.join(handoffs, 'nested', 'handoff-nested.md');
    await fs.mkdir(path.dirname(nested), { recursive: true });
    await fs.writeFile(nested, '# Handoff: 嵌套\n', 'utf8');
    const nestedDelete = await route({
      method: 'POST',
      pathname: '/api/handoffs/delete',
      contentType: 'application/json',
      rawBody: JSON.stringify({ id: 'auto:nested/handoff-nested.md' }),
    });
    assert.equal(nestedDelete.status, 200);
    await assert.rejects(fs.stat(nested), { code: 'ENOENT' });

    const deeper = path.join(handoffs, 'nested', 'deeper', 'handoff-deep.md');
    await fs.mkdir(path.dirname(deeper), { recursive: true });
    await fs.writeFile(deeper, '# Handoff: 更深\n', 'utf8');
    const outside = path.join(root, 'outside-delete.md');
    await fs.writeFile(outside, '# 外部文件\n', 'utf8');
    const shiftNotes = path.join(handoffs, '交接班.md');
    await fs.writeFile(shiftNotes, '# 交接班记录\n', 'utf8');
    for (const file of [path.join(project, 'note.md'), deeper, outside, shiftNotes]) {
      const badRes = await route({
        method: 'POST',
        pathname: '/api/handoffs/delete',
        contentType: 'application/json',
        rawBody: JSON.stringify({ file }),
      });
      assert.equal(badRes.status, 400, `expected 400 for ${file}`);
      assert.ok(JSON.parse(badRes.body).error);
      assert.ok(await fs.stat(file), `expected ${file} to survive`);
    }
  });
});

describe('skills maintenance API', () => {
  async function makeSkillsRouter({ fetchImpl } = {}) {
    const root = await makeTempDir();
    const skills = path.join(root, 'skills');
    await fs.mkdir(path.join(skills, 'triage'), { recursive: true });
    await fs.writeFile(path.join(skills, 'triage', 'SKILL.md'), '---\nname: triage\ndescription: Triage issues.\n---\n', 'utf8');
    await fs.mkdir(path.join(skills, 'leftover'), { recursive: true });
    await fs.writeFile(path.join(skills, 'leftover', 'SKILL.md'), '---\nname: leftover\ndescription: Residue.\n---\n', 'utf8');
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const { gitBlobSha } = await import('../skills-upstream.mjs');
    const localSha = gitBlobSha('---\nname: triage\ndescription: Triage issues.\n---\n');
    const state = { triageSha: localSha, commit: 'abc123def456' };
    const upstreamClient = async () => ({
      ok: true,
      commit: state.commit,
      committedAt: '2026-12-01T00:00:00Z',
      fetchedAt: '2026-12-10T00:00:00Z',
      skills: [
        { id: 'triage', skillPath: 'engineering/triage', sha: state.triageSha },
        { id: 'wizard', skillPath: 'engineering/wizard', sha: 'upstream-wizard-sha' },
      ],
    });
    const rawRoute = createRouter({ configPath, appRoot: root, skillRoot: skills, defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: root, upstreamClient, fetchImpl });
    const route = (input = {}) => rawRoute({ acceptLanguage: 'zh-CN', ...input });
    return { root, route, rawRoute, configPath, state };
  }

  it('fetches upstream frontmatter on demand for a missing skill', async () => {
    const { route } = await makeSkillsRouter({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => '---\nname: Wizard\ndescription: Run the wizard.\ndisable-model-invocation: true\nargument-hint: "Topic of the session"\n---\n# Wizard\n',
      }),
    });
    const ok = await route({ method: 'GET', pathname: '/api/skills/upstream-info', searchParams: new URLSearchParams({ id: 'wizard' }) });
    assert.equal(ok.status, 200);
    const payload = JSON.parse(ok.body);
    assert.equal(payload.id, 'wizard');
    assert.equal(payload.name, 'Wizard');
    assert.equal(payload.description, 'Run the wizard.');
    assert.equal(payload.userInvoked, true);
    assert.equal(payload.argumentHint, 'Topic of the session');

    const missing = await route({ method: 'GET', pathname: '/api/skills/upstream-info', searchParams: new URLSearchParams({ id: 'nope' }) });
    assert.equal(missing.status, 404);
  });

  it('serves the narrowed catalog with upstream states and summary', async () => {
    const { route, state } = await makeSkillsRouter();
    state.triageSha = 'upstream-moved-on';
    const result = await route({ method: 'GET', pathname: '/api/skills' });
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body);
    assert.equal(payload.upstream.reachable, true);
    assert.equal(payload.upstream.commit, 'abc123def456');

    const triage = payload.skills.find(s => s.id === 'triage');
    assert.equal(triage.presence, 'installed');
    assert.equal(triage.state, 'unknown-baseline');
    assert.equal(triage.upstreamPath, 'engineering/triage');

    const wizard = payload.skills.find(s => s.id === 'wizard');
    assert.equal(wizard.presence, 'missing');

    const leftover = payload.skills.find(s => s.id === 'leftover');
    assert.equal(leftover.presence, 'extra');
  });

  it('records the baseline and reports update-available once upstream moves', async () => {
    const { route, configPath, state } = await makeSkillsRouter();
    const baseline = await route({ method: 'POST', pathname: '/api/skills/baseline' });
    assert.equal(baseline.status, 200);
    assert.equal(JSON.parse(baseline.body).ok, true);

    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.skillBaseline.kind, 'local');
    assert.equal(saved.skillBaseline.commit, 'abc123def456');
    assert.equal(typeof saved.skillBaseline.skills.triage, 'string');

    const synced = await route({ method: 'GET', pathname: '/api/skills' });
    const syncedPayload = JSON.parse(synced.body);
    assert.ok(syncedPayload.upstream.baselineAt, 'baseline time surfaces in the summary');
    assert.equal(syncedPayload.skills.find(s => s.id === 'triage').state, 'current');

    state.triageSha = 'upstream-moved-on';
    state.commit = 'def456abc789';
    const moved = await route({ method: 'GET', pathname: '/api/skills' });
    const movedPayload = JSON.parse(moved.body);
    assert.equal(movedPayload.skills.find(s => s.id === 'triage').state, 'update-available');
    assert.equal(movedPayload.upstream.commit, 'def456abc789');
  });

  it('ignores legacy upstream-snapshot baselines instead of misreading them', async () => {
    const { route, configPath, state } = await makeSkillsRouter();
    state.triageSha = 'upstream-moved-on';

    // A baseline recorded by the old semantics (upstream shas) would label
    // this untouched copy as locally modified; it must be ignored so the
    // state falls back to unknown-baseline until re-recorded.
    await fs.writeFile(configPath, JSON.stringify({
      projects: [],
      handoffs: [],
      skillBaseline: { recordedAt: '2026-12-01T00:00:00Z', commit: 'legacy', skills: { triage: 'old-upstream-sha' } },
    }), 'utf8');
    const legacy = await route({ method: 'GET', pathname: '/api/skills' });
    assert.equal(JSON.parse(legacy.body).skills.find(s => s.id === 'triage').state, 'unknown-baseline');

    await route({ method: 'POST', pathname: '/api/skills/baseline' });
    const rerecorded = await route({ method: 'GET', pathname: '/api/skills' });
    assert.equal(JSON.parse(rerecorded.body).skills.find(s => s.id === 'triage').state, 'update-available');
  });

  it('treats the baseline as the local snapshot: untouched stale copies update, real edits flag local-modified', async () => {
    const { route, root } = await makeSkillsRouter();
    const baseline = await route({ method: 'POST', pathname: '/api/skills/baseline' });
    assert.equal(baseline.status, 200);

    // Local copy edited after the baseline: must flag as locally modified
    // even though the upstream snapshot never moved.
    await fs.writeFile(
      path.join(root, 'skills', 'triage', 'SKILL.md'),
      '---\nname: triage\ndescription: Locally edited.\n---\n',
      'utf8',
    );
    const edited = await route({ method: 'GET', pathname: '/api/skills' });
    assert.equal(JSON.parse(edited.body).skills.find(s => s.id === 'triage').state, 'local-modified');

    // Restore the pre-baseline content and move upstream instead: the copy was
    // never touched locally, so this is an update, not a local modification.
    await fs.writeFile(
      path.join(root, 'skills', 'triage', 'SKILL.md'),
      '---\nname: triage\ndescription: Triage issues.\n---\n',
      'utf8',
    );
    const refreshed = await makeSkillsRouter();
    await refreshed.route({ method: 'POST', pathname: '/api/skills/baseline' });
    refreshed.state.triageSha = 'upstream-moved-on';
    const stale = await refreshed.route({ method: 'GET', pathname: '/api/skills' });
    assert.equal(JSON.parse(stale.body).skills.find(s => s.id === 'triage').state, 'update-available');
  });

  it('reports standard root metadata and lockInfo, and merges baseline by ids without clobbering other skills', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const skills = path.join(homeDir, '.agents', 'skills');
    await fs.mkdir(path.join(skills, 'triage'), { recursive: true });
    await fs.mkdir(path.join(skills, 'research'), { recursive: true });
    const triageOriginal = '---\nname: triage\ndescription: Triage original.\n---\n';
    const researchOriginal = '---\nname: research\ndescription: Research original.\n---\n';
    await fs.writeFile(path.join(skills, 'triage', 'SKILL.md'), triageOriginal, 'utf8');
    await fs.writeFile(path.join(skills, 'research', 'SKILL.md'), researchOriginal, 'utf8');
    await fs.writeFile(path.join(homeDir, '.agents', '.skill-lock.json'), JSON.stringify({
      version: 3,
      skills: { triage: { source: 'mattpocock/skills' } },
      lastSelectedAgents: ['codex'],
    }), 'utf8');

    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const { gitBlobSha } = await import('../skills-upstream.mjs');
    const state = {
      triageSha: gitBlobSha(triageOriginal),
      researchSha: gitBlobSha(researchOriginal),
      commit: 'commit-1',
    };
    const upstreamClient = async () => ({
      ok: true,
      commit: state.commit,
      committedAt: '2026-12-25T00:00:00Z',
      fetchedAt: '2026-12-25T00:00:00Z',
      skills: [
        { id: 'triage', skillPath: 'engineering/triage', sha: state.triageSha },
        { id: 'research', skillPath: 'engineering/research', sha: state.researchSha },
      ],
    });
    const route = createRouter({ configPath, appRoot: root, homeDir, envSkillRoot: '', defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: root, upstreamClient });

    const initial = JSON.parse((await route({ method: 'GET', pathname: '/api/skills' })).body);
    assert.equal(initial.isStandardGlobalRoot, true);
    assert.equal(initial.standardGlobalRoot, skills);
    assert.deepEqual(initial.lockInfo, { exists: true, hasSelectedAgents: true, selectedAgentCount: 1 });
    assert.equal(initial.skills.find(s => s.id === 'triage').managedBy, 'skills-cli');
    assert.equal(initial.skills.find(s => s.id === 'research').managedBy, 'untracked');

    // Full baseline records both installed skills.
    await route({ method: 'POST', pathname: '/api/skills/baseline' });
    const savedFull = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const originalResearchBaseline = savedFull.skillBaseline.skills.research;

    // Modify research locally and simulate updating only triage.
    await fs.writeFile(path.join(skills, 'research', 'SKILL.md'), '---\nname: research\ndescription: Local edit.\n---\n', 'utf8');
    const triageUpdated = '---\nname: triage\ndescription: Triage updated.\n---\n';
    await fs.writeFile(path.join(skills, 'triage', 'SKILL.md'), triageUpdated, 'utf8');
    state.triageSha = gitBlobSha(triageUpdated);
    state.commit = 'commit-2';

    const scoped = await route({
      method: 'POST',
      pathname: '/api/skills/baseline',
      contentType: 'application/json',
      rawBody: JSON.stringify({ ids: ['triage'] }),
    });
    assert.equal(scoped.status, 200);
    const savedScoped = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(savedScoped.skillBaseline.skills.triage, gitBlobSha(triageUpdated));
    assert.equal(savedScoped.skillBaseline.skills.research, originalResearchBaseline);
    assert.equal(savedScoped.skillBaseline.commit, 'commit-2');

    const after = JSON.parse((await route({ method: 'GET', pathname: '/api/skills' })).body);
    assert.equal(after.skills.find(s => s.id === 'triage').state, 'current');
    assert.equal(after.skills.find(s => s.id === 'research').state, 'local-modified');
  });
});

describe('skill root resolution and settings API', () => {
  const toSlash = value => String(value).replaceAll('\\', '/');

  async function makeRootRouter({ config = {}, envSkillRoot = '', homeDir, existsSyncImpl } = {}) {
    const root = await makeTempDir();
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [], ...config }, null, 2), 'utf8');
    const rawRoute = createRouter({
      configPath,
      appRoot: root,
      envSkillRoot,
      homeDir: homeDir ?? root,
      existsSyncImpl: existsSyncImpl ?? (() => false),
      defaultProjectsEnv: '',
      assetRoot: publicRoot,
      handoffDir: root,
      upstreamClient: async () => ({ ok: false, error: '离线测试' }),
    });
    const route = (input = {}) => rawRoute({ acceptLanguage: 'zh-CN', ...input });
    return { root, route, rawRoute, configPath };
  }

  async function writeSkill(root, id) {
    await fs.mkdir(path.join(root, id), { recursive: true });
    await fs.writeFile(path.join(root, id, 'SKILL.md'), '---\nname: ' + id + '\ndescription: ' + id + '.\n---\n', 'utf8');
  }

  it('prefers the environment override and reports the effective root and source', async () => {
    const root = await makeTempDir();
    const envRoot = path.join(root, 'env-skills');
    const configuredRoot = path.join(root, 'configured-skills');
    await writeSkill(envRoot, 'env-skill');
    await writeSkill(configuredRoot, 'configured-skill');
    const { route } = await makeRootRouter({
      config: { skillRoot: configuredRoot },
      envSkillRoot: envRoot,
    });

    const result = await route({ method: 'GET', pathname: '/api/skills' });
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body);
    assert.equal(payload.skillRoot, envRoot);
    assert.equal(payload.skillRootSource, 'env');
    assert.ok(payload.skills.some(skill => skill.id === 'env-skill'));
    assert.ok(!payload.skills.some(skill => skill.id === 'configured-skill'));
  });

  it('uses the configured root and auto-detects common directories when unset', async () => {
    const root = await makeTempDir();
    const configuredRoot = path.join(root, 'configured-skills');
    await writeSkill(configuredRoot, 'configured-skill');
    const configured = await makeRootRouter({ config: { skillRoot: configuredRoot } });
    const configuredResult = JSON.parse((await configured.route({ method: 'GET', pathname: '/api/skills' })).body);
    assert.equal(configuredResult.skillRoot, configuredRoot);
    assert.equal(configuredResult.skillRootSource, 'configured');
    assert.ok(configuredResult.skills.some(skill => skill.id === 'configured-skill'));

    const homeDir = path.join(root, 'home');
    const claudeRoot = path.join(homeDir, '.claude', 'skills');
    const auto = await makeRootRouter({
      homeDir,
      existsSyncImpl: candidate => candidate === claudeRoot,
    });
    const autoResult = JSON.parse((await auto.route({ method: 'GET', pathname: '/api/skills' })).body);
    assert.equal(autoResult.skillRoot, claudeRoot);
    assert.equal(autoResult.skillRootSource, 'auto');

    const fallback = await makeRootRouter({ homeDir, existsSyncImpl: () => false });
    const fallbackResult = JSON.parse((await fallback.route({ method: 'GET', pathname: '/api/skills' })).body);
    assert.equal(fallbackResult.skillRoot, path.join(homeDir, '.agents', 'skills'));
    assert.equal(fallbackResult.skillRootSource, 'default');
  });

  it('persists a validated custom skill root and lets an empty value clear it', async () => {
    const { root, route, configPath } = await makeRootRouter({
      homeDir: path.join(os.tmpdir(), 'matt-deck-route-home-' + Date.now()),
      existsSyncImpl: () => false,
    });
    const skillDir = path.join(root, 'custom-skills');
    await writeSkill(skillDir, 'custom-skill');
    const canonical = toSlash(await fs.realpath(skillDir));

    const saved = await route({
      method: 'PUT',
      pathname: '/api/settings/skill-root',
      contentType: 'application/json',
      rawBody: JSON.stringify({ skillRoot: skillDir }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(JSON.parse(saved.body), {
      ok: true,
      skillRoot: canonical,
      skillRootSource: 'configured',
    });
    const stored = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(stored.skillRoot, canonical);

    const listed = JSON.parse((await route({ method: 'GET', pathname: '/api/skills' })).body);
    assert.equal(listed.skillRoot, canonical);
    assert.equal(listed.skillRootSource, 'configured');
    assert.ok(listed.skills.some(skill => skill.id === 'custom-skill'));

    const cleared = await route({
      method: 'PUT',
      pathname: '/api/settings/skill-root',
      contentType: 'application/json',
      rawBody: JSON.stringify({ skillRoot: '   ' }),
    });
    assert.equal(cleared.status, 200);
    const clearedPayload = JSON.parse(cleared.body);
    assert.equal(clearedPayload.ok, true);
    assert.equal(clearedPayload.skillRootSource, 'default');
    const storedAfterClear = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal('skillRoot' in storedAfterClear, false);
  });

  it('rejects missing, relative, nonexistent and non-directory skill roots', async () => {
    const { root, route } = await makeRootRouter();
    const filePath = path.join(root, 'not-a-dir.txt');
    await fs.writeFile(filePath, 'plain', 'utf8');

    async function submit(body) {
      return route({
        method: 'PUT',
        pathname: '/api/settings/skill-root',
        contentType: 'application/json',
        rawBody: JSON.stringify(body),
      });
    }

    const missing = await submit({});
    assert.equal(missing.status, 400);
    assert.match(JSON.parse(missing.body).error, /技能目录/);

    const relative = await submit({ skillRoot: '.agents/skills' });
    assert.equal(relative.status, 400);
    assert.match(JSON.parse(relative.body).error, /绝对路径/);

    const nonexistent = await submit({ skillRoot: path.join(root, 'no-such-dir') });
    assert.equal(nonexistent.status, 400);
    assert.match(JSON.parse(nonexistent.body).error, /不存在/);

    const notDirectory = await submit({ skillRoot: filePath });
    assert.equal(notDirectory.status, 400);
    assert.match(JSON.parse(notDirectory.body).error, /目录|文件夹/);
  });

  it('returns English skill-root validation errors for English requests', async () => {
    const { root, route } = await makeRootRouter();
    const filePath = path.join(root, 'plain.txt');
    await fs.writeFile(filePath, 'plain', 'utf8');
    const submit = body => route({
      method: 'PUT',
      pathname: '/api/settings/skill-root',
      contentType: 'application/json',
      rawBody: JSON.stringify(body),
      acceptLanguage: 'en',
    });

    assert.equal(JSON.parse((await submit({})).body).error, 'Skills folder path is required');
    assert.equal(JSON.parse((await submit({ skillRoot: '.agents/skills' })).body).error, 'Enter an absolute skills folder path');
    assert.equal(JSON.parse((await submit({ skillRoot: path.join(root, 'missing') })).body).error, 'Skills folder does not exist');
    assert.equal(JSON.parse((await submit({ skillRoot: filePath })).body).error, 'Skills folder must be a directory');
  });
});

describe('authorized directory links through the router', () => {
  it('reads documents inside a registered directory link via GET /api/doc and keeps refusing what the registration does not cover', async () => {
    const { root, project, route, configPath } = await makeRouter();
    const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
    const outside = path.join(root, 'outside-docs');
    const secret = path.join(root, 'outside-secret');
    await Promise.all([
      fs.mkdir(path.join(outside, 'docs'), { recursive: true }),
      fs.mkdir(secret, { recursive: true }),
    ]);
    await Promise.all([
      fs.writeFile(path.join(outside, 'docs', 'x.md'), '# 挂载内文档\n\n正文内容。\n', 'utf8'),
      fs.writeFile(path.join(outside, 'docs', 'x.txt'), 'plain text\n', 'utf8'),
      fs.writeFile(path.join(outside, 'docs', '.env'), 'TOKEN=1\n', 'utf8'),
      fs.writeFile(path.join(outside, 'docs', 'id_rsa.txt'), 'PRIVATE KEY\n', 'utf8'),
      fs.writeFile(path.join(secret, 'leak.md'), '# 不应读取\n', 'utf8'),
    ]);
    await fs.symlink(path.join(outside, 'docs'), path.join(project, 'docs'), dirLink);
    await fs.symlink(path.join(outside, 'docs'), path.join(project, 'other'), dirLink);
    // Inside the mount: a second-level link to a directory outside it, and a file link outside it.
    await fs.symlink(secret, path.join(outside, 'docs', 'sub'), dirLink);
    const fileLinkCreated = await fs.symlink(path.join(secret, 'leak.md'), path.join(outside, 'docs', 'leak.md'), 'file').then(() => true, () => false);

    const read = (file, raw) => raw({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file }),
    });
    // Unregistered: the unchanged refusal.
    for (const file of ['docs/x.md', 'docs/x.txt']) {
      const result = await read(file, route);
      assert.equal(result.status, 400, file);
      assert.equal(JSON.parse(result.body).error, '文档超出项目目录');
    }

    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    saved.projects[0].allowedLinks = ['docs'];
    await fs.writeFile(configPath, JSON.stringify(saved, null, 2), 'utf8');

    const markdown = await read('docs/x.md', route);
    assert.equal(markdown.status, 200);
    const markdownPayload = JSON.parse(markdown.body);
    assert.equal(markdownPayload.title, '挂载内文档');
    assert.match(markdownPayload.html, /正文内容/);
    assert.equal(markdownPayload.file, await fs.realpath(path.join(outside, 'docs', 'x.md')), 'the real path is what the open-original action receives');

    const text = await read('docs/x.txt', route);
    assert.equal(text.status, 200);
    const textPayload = JSON.parse(text.body);
    assert.equal(textPayload.isPlainText, true);
    assert.match(textPayload.html, /plain text/);

    // The sensitive-name, sibling, prefix and second-level rules all hold inside the mount.
    const refused = [
      ['docs/.env', '不允许读取敏感凭据文件'],
      ['docs/id_rsa.txt', '不允许读取敏感凭据文件'],
      ['other/x.md', '文档超出项目目录'],
      ['docs/../other/x.md', '文档超出项目目录'],
      ['DOCS/../other/x.md', '文档超出项目目录'],
      ['docs/sub/leak.md', '文档超出项目目录'],
    ];
    if (fileLinkCreated) refused.push(['docs/leak.md', '文档超出项目目录']);
    for (const [file, error] of refused) {
      const result = await read(file, route);
      assert.equal(result.status, 400, file);
      assert.equal(JSON.parse(result.body).error, error, file);
    }
  });

  it('registers directory links through POST /api/projects and refuses unusable entries in both languages', async () => {
    const { root, route, rawRoute, configPath } = await makeRouter();
    const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
    const second = path.join(root, 'linked-project');
    const outside = path.join(root, 'linked-outside');
    await Promise.all([
      fs.mkdir(second, { recursive: true }),
      fs.mkdir(path.join(outside, 'docs'), { recursive: true }),
    ]);
    await fs.writeFile(path.join(second, 'README.md'), '# 说明\n', 'utf8');
    await fs.writeFile(path.join(outside, 'docs', 'x.md'), '# X\n', 'utf8');
    await fs.symlink(path.join(outside, 'docs'), path.join(second, 'docs'), dirLink);

    const post = (body, raw = route) => raw({
      method: 'POST',
      pathname: '/api/projects',
      contentType: 'application/json',
      rawBody: JSON.stringify(body),
    });
    const secondRoot = second.replaceAll('\\', '/');
    const registered = async () => JSON.parse(await fs.readFile(configPath, 'utf8')).projects.find(item => item.root === secondRoot);

    // Text with a trailing slash and a Windows-style path registers one link; the same request may name it for its documents.
    const created = await post({ root: second, name: '挂载项目', allowedLinks: 'Docs/\n.\\docs\n', documents: ['docs/x.md'] });
    assert.equal(created.status, 201, created.body);
    const record = await registered();
    assert.deepEqual(record.allowedLinks, process.platform === 'win32' ? ['Docs'] : ['Docs', 'docs']);
    assert.deepEqual(record.documents, ['docs/x.md']);

    // The field is removed when the registration is cleared, and kept when an edit omits it.
    assert.equal((await post({ id: record.id, edit: true, root: second, name: '挂载项目', allowedLinks: [] })).status, 201);
    assert.equal('allowedLinks' in (await registered()), false);
    await post({ id: record.id, edit: true, root: second, name: '挂载项目', allowedLinks: ['docs'] });
    await post({ id: record.id, edit: true, root: second, name: '改名' });
    const kept = await registered();
    assert.deepEqual(kept.allowedLinks, ['docs']);
    assert.equal(kept.name, '改名');

    const zh = [
      [{ allowedLinks: 'C:/abs' }, /^允许的目录链接必须是项目内相对路径：C:\/abs$/],
      [{ allowedLinks: ['\\\\server\\share'] }, /^允许的目录链接必须是项目内相对路径：\/\/server\/share$/],
      [{ allowedLinks: '..' }, /^允许的目录链接不能是项目根目录或指向项目之外：\.\.$/],
      [{ allowedLinks: ['./'] }, /^允许的目录链接不能是项目根目录或指向项目之外：\.\/$/],
      [{ allowedLinks: 42 }, /^允许的目录链接必须为相对路径数组或每行一个路径的文本$/],
      [{ allowedLinks: ['docs', 42] }, /^允许的目录链接必须为相对路径数组或每行一个路径的文本$/],
      [{ allowedLinks: ['docs', null] }, /^允许的目录链接必须为相对路径数组或每行一个路径的文本$/],
    ];
    for (const [extra, expected] of zh) {
      const result = await post({ id: record.id, edit: true, root: second, ...extra });
      assert.equal(result.status, 400, JSON.stringify(extra));
      assert.match(JSON.parse(result.body).error, expected);
    }
    // A refused request changes nothing.
    assert.deepEqual((await registered()).allowedLinks, ['docs']);

    const en = [
      [{ allowedLinks: '/abs' }, 'Allowed directory links must be relative to the project directory: /abs'],
      [{ allowedLinks: ['../outside'] }, 'An allowed directory link cannot be the project root or lead outside it: ../outside'],
      [{ allowedLinks: '.' }, 'An allowed directory link cannot be the project root or lead outside it: .'],
      [{ allowedLinks: {} }, 'Allowed directory links must be an array of relative paths or text with one path per line'],
      [{ allowedLinks: ['docs', null] }, 'Allowed directory links must be an array of relative paths or text with one path per line'],
    ];
    for (const [extra, error] of en) {
      const result = await post({ id: record.id, edit: true, root: second, ...extra }, input => rawRoute({ ...input, acceptLanguage: 'en' }));
      assert.equal(result.status, 400, JSON.stringify(extra));
      assert.equal(JSON.parse(result.body).error, error);
    }
  });

  it('refuses a whitespace-prefixed sibling link, binary text and oversize documents via GET /api/doc', async () => {
    const { project, route, configPath } = await makeRouter();
    const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
    const outside = path.join(path.dirname(configPath), 'outside-bin');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'x.md'), '# 挂载内文档\n\n正文内容。\n', 'utf8');
    await fs.writeFile(path.join(outside, 'bin.txt'), 'plain \0 text\n', 'utf8');
    await fs.writeFile(path.join(outside, 'big.md'), '# big\n' + 'x'.repeat(2 * 1024 * 1024), 'utf8');
    await fs.symlink(outside, path.join(project, 'docs'), dirLink);
    // A sibling whose name differs only by leading whitespace borrows nothing.
    await fs.symlink(outside, path.join(project, ' docs'), dirLink);
    const tabLinkCreated = await fs.symlink(outside, path.join(project, '\tdocs'), dirLink).then(() => true, () => false);

    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    saved.projects[0].allowedLinks = ['docs'];
    await fs.writeFile(configPath, JSON.stringify(saved, null, 2), 'utf8');

    const read = file => route({
      method: 'GET',
      pathname: '/api/doc',
      searchParams: new URLSearchParams({ project: 'sample', file }),
    });
    assert.equal((await read('docs/x.md')).status, 200, 'the registered mount itself stays readable');
    const refused = [
      [' docs/x.md', '文档超出项目目录'],
      ['docs/bin.txt', '不支持读取包含二进制内容的文档'],
      ['docs/big.md', '文档超过 2 MB'],
    ];
    if (tabLinkCreated) refused.push(['\tdocs/x.md', '文档超出项目目录']);
    for (const [file, error] of refused) {
      const result = await read(file);
      assert.equal(result.status, 400, file);
      assert.equal(JSON.parse(result.body).error, error, file);
    }
  });
});

describe('project reorder API', () => {
  async function makeReorderFixture() {
    const root = await makeTempDir();
    const projects = [];
    for (const id of ['a', 'b', 'c']) {
      const dir = path.join(root, 'proj-' + id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'README.md'), '# ' + id + '\n', 'utf8');
      projects.push({ id, name: '项目' + id, root: dir });
    }
    const configPath = path.join(root, 'deck.json');
    const initialConfig = {
      projects,
      handoffs: [{ id: 'h1', file: path.join(root, 'handoff.md') }],
      skillRoot: path.join(root, 'custom-skills'),
    };
    await fs.writeFile(configPath, JSON.stringify(initialConfig, null, 2), 'utf8');
    const rawRoute = createRouter({ configPath, appRoot: root, defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: root });
    const postOrder = (ids, extra = {}) => rawRoute({
      method: 'POST',
      pathname: '/api/projects/reorder',
      contentType: 'application/json',
      rawBody: typeof ids === 'string' ? ids : JSON.stringify(ids),
      acceptLanguage: 'zh-CN',
      ...extra,
    });
    const readIdsOnDisk = async () => JSON.parse(await fs.readFile(configPath, 'utf8')).projects.map(item => item.id);
    return { root, configPath, initialConfig, route: rawRoute, postOrder, readIdsOnDisk };
  }

  it('reorderProjects permutes without mutating and reconciles stale, unknown or duplicate ids', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const snapshot = items.map(item => ({ ...item }));
    assert.deepEqual(reorderProjects(items, ['c', 'a', 'b']).map(i => i.id), ['c', 'a', 'b']);
    assert.deepEqual(reorderProjects(items, ['b', 'missing', 'b']).map(i => i.id), ['b', 'a', 'c']);
    assert.deepEqual(reorderProjects(items, []).map(i => i.id), ['a', 'b', 'c']);
    assert.deepEqual(reorderProjects(items, ['c']).map(i => i.id), ['c', 'a', 'b']);
    assert.deepEqual(items, snapshot, 'input items array is not mutated');
    assert.deepEqual(reorderProjects(null, ['a']), []);
    assert.deepEqual(reorderProjects(items, null).map(i => i.id), ['a', 'b', 'c']);
  });

  it('persists a new project order to deck.json and serves it from /api/deck without touching other config', async () => {
    const { initialConfig, postOrder, readIdsOnDisk, route, configPath } = await makeReorderFixture();
    assert.deepEqual(await readIdsOnDisk(), ['a', 'b', 'c']);

    const res = await postOrder({ ids: ['c', 'a', 'b'] });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true });
    assert.deepEqual(await readIdsOnDisk(), ['c', 'a', 'b']);

    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.handoffs, initialConfig.handoffs, 'handoffs registration stays untouched');
    assert.equal(saved.skillRoot, initialConfig.skillRoot, 'unrelated top-level settings stay untouched');

    const deck = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(deck.status, 200);
    assert.deepEqual(JSON.parse(deck.body).projects.map(p => p.id), ['c', 'a', 'b']);
  });

  it('reconciles stale id lists instead of dropping concurrently added or unlisted projects', async () => {
    const { postOrder, readIdsOnDisk } = await makeReorderFixture();
    assert.equal((await postOrder({ ids: ['c', 'missing-id', 'c'] })).status, 200);
    assert.deepEqual(await readIdsOnDisk(), ['c', 'a', 'b']);
    assert.equal((await postOrder({ ids: ['b'] })).status, 200);
    assert.deepEqual(await readIdsOnDisk(), ['b', 'c', 'a']);
  });

  it('rejects malformed reorder payloads with 400 and leaves the saved order unchanged', async () => {
    const { postOrder, readIdsOnDisk } = await makeReorderFixture();
    const badBodies = [
      {},
      { ids: 'a' },
      { ids: [123] },
      { ids: ['  '] },
      { ids: [null] },
      [],
      null,
      '{broken json',
    ];
    for (const body of badBodies) {
      const res = await postOrder(body);
      assert.equal(res.status, 400, 'expected 400 for ' + JSON.stringify(body));
      assert.deepEqual(await readIdsOnDisk(), ['a', 'b', 'c']);
    }
    const wrongType = await postOrder({ ids: ['b', 'a', 'c'] }, { contentType: 'text/plain' });
    assert.equal(wrongType.status, 400);
    assert.deepEqual(await readIdsOnDisk(), ['a', 'b', 'c']);
  });
});
