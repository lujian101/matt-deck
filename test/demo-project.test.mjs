import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listProjectDocuments, listProjectKnowledge, projectCatalog, slash } from '../catalog.mjs';
import { DEMO_PROJECT_NAME, demoProjectDir, demoProjectName, demoProjectFiles, materializeDemoProject } from '../demo-project.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';
import { createRouter } from '../routes.mjs';

const tempDirs = [];
const publicRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const CJK_PATTERN = /[\u4e00-\u9fff]/;
const previousLocale = getLocale();

async function makeTempDir(prefix = 'matt-deck-demo-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

async function listMarkdownFiles(root, relative = '') {
  const out = [];
  for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) out.push(...await listMarkdownFiles(root, child));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(child);
  }
  return out.sort();
}

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function assertCompleteCatalog(catalog, { english = false } = {}) {
  assert.equal(catalog.error, undefined, 'the demo project scans without read errors');
  assert.equal(catalog.configCheck.summary.error, 0, 'the demo config check reports no errors');

  const specFeature = catalog.features.find(item => item.spec);
  assert.ok(specFeature, 'the demo contains one spec feature');
  assert.deepEqual(specFeature.spec.sections.map(section => [section.id, section.count]), [
    ['stories', 3],
    ['testing', 2],
    ['scope', 2],
  ]);
  assert.ok(specFeature.spec.summary, 'spec summary extracted');
  assert.ok(specFeature.decisions.some(part => part.title === (english ? 'Implementation Decisions' : '实施决策')));
  assert.equal(specFeature.issues.length, 3, 'the spec carries three implementation tickets');
  const tickets = Object.fromEntries(specFeature.issues.map(issue => [issue.id, issue]));
  assert.equal(tickets['1'].complete, true, 'ticket 01 is already resolved');
  assert.equal(tickets['2'].actionable, true, 'ticket 02 can start immediately');
  assert.equal(tickets['2'].waiting.length, 0, 'a completed blocker does not hold ticket 02');
  assert.deepEqual(tickets['2'].blockerIds, ['1']);
  assert.equal(tickets['3'].acceptance, true, 'ticket 03 waits for human acceptance');
  assert.equal(tickets['3'].requiresHumanAcceptance, true);
  assert.deepEqual(tickets['3'].criteria, { checked: 3, total: 3 });
  assert.deepEqual(tickets['3'].blockerIds, ['1']);

  const mapFeature = catalog.features.find(item => item.map);
  assert.ok(mapFeature, 'the demo contains one exploration map');
  assert.equal(mapFeature.spec, null);
  assert.ok(mapFeature.mapSections.some(section => section.title === (english ? 'Goal' : '目标')));
  assert.ok(mapFeature.mapSections.some(section => section.title === (english ? 'Current focus' : '当前唯一下一步')));
  assert.ok(mapFeature.current, 'map current focus section is recognised');
  assert.ok(mapFeature.decisions.some(part => part.title === (english ? 'Decisions so far' : '决策索引')));
  assert.equal(mapFeature.issues.length, 4);
  assert.ok(mapFeature.issues.every(issue => issue.kind === 'exploration'));
  const types = mapFeature.issues.map(issue => issue.type);
  for (const type of ['research', 'prototype', 'grilling', 'task']) {
    assert.ok(types.includes(type), 'exploration tickets include the ' + type + ' type badge');
  }
  assert.ok(mapFeature.issues.some(issue => issue.actionable), 'the map offers at least one actionable exploration ticket');
  assert.ok(mapFeature.issues.some(issue => issue.waiting.length === 1), 'exploration dependency chain is parsed');

  assert.equal(catalog.adrs.length, 1, 'one architecture decision record');
  assert.equal(catalog.glossaryFiles.length, 1, 'one language file');
  assert.equal(catalog.glossaryFiles[0].recognized, true);
  assert.equal(catalog.glossaryFiles[0].terms.length, 5);
  assert.deepEqual(catalog.glossaryFiles[0].terms.at(-1).aliases, english ? ['backup', 'archive'] : ['备份', '存档']);
  assert.equal(catalog.inbox.length, 1, 'one inbox record');
  assert.equal(catalog.bugs.length, 1, 'one bug record');
  assert.equal(catalog.bugs[0].status, 'open');
  assert.equal('taskBoard' in catalog, false, 'no task board file is generated or parsed');
  assert.equal('progressFiles' in catalog, false, 'no progress files are generated or tracked');
  assert.equal(catalog.knowledge?.tickets.length, 1, 'research ticket surfaces in knowledge');
  assert.equal(catalog.knowledge?.knowledgeCount, 1, 'knowledge document surfaces in knowledge');
}

describe('demo project materialization', () => {
  it('writes one lightweight Chinese project tree whose documents the catalog parses into every view', async () => {
    const root = await makeTempDir();
    const demoRoot = path.join(root, 'demo-project');
    const first = await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    assert.equal(first, await fs.realpath(demoRoot));
    const second = await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    assert.equal(second, first, 'materializing again reuses the same directory');

    const catalog = await projectCatalog({ id: 'demo', name: DEMO_PROJECT_NAME, root: first });
    assertCompleteCatalog(catalog, { english: false });
  });

  it('writes an all-English project tree with zero Chinese residue that the catalog parses into every view', async () => {
    const root = await makeTempDir();
    const demoRoot = path.join(root, 'demo-project');
    const canonical = await materializeDemoProject({ root: demoRoot, locale: 'en' });
    assert.equal(demoProjectName('en'), 'Sample Project');

    const markdownFiles = await listMarkdownFiles(canonical);
    assert.deepEqual(markdownFiles, Object.keys(demoProjectFiles('en')).filter(file => file.endsWith('.md')).sort());
    assert.deepEqual(
      Object.keys(demoProjectFiles('en')).sort(),
      Object.keys(demoProjectFiles('zh-CN')).sort(),
      'English and Chinese demo trees expose the exact same relative paths',
    );
    for (const relative of markdownFiles) {
      const content = await fs.readFile(path.join(canonical, relative), 'utf8');
      assert.equal(CJK_PATTERN.test(content), false, `${relative} must not contain Chinese characters`);
    }

    const catalog = await projectCatalog({ id: 'demo', name: 'Sample Project', root: canonical });
    assertCompleteCatalog(catalog, { english: true });
    for (const feature of catalog.features) {
      assert.equal(CJK_PATTERN.test(feature.name), false, 'feature title has no Chinese');
      assert.equal(CJK_PATTERN.test(JSON.stringify(feature.issues)), false, 'parsed tickets have no Chinese');
      for (const part of [...feature.mapSections, ...feature.decisions]) {
        assert.equal(CJK_PATTERN.test(part.title + part.body), false, 'map and decision sections have no Chinese');
      }
    }

    const knowledge = await listProjectKnowledge({ id: 'demo', root: canonical });
    assert.equal(knowledge.files.length, 1);
    assert.equal(knowledge.files[0].title, 'Notes on local book search options');
    const docs = await listProjectDocuments({ id: 'demo', root: canonical });
    assert.ok(docs.total >= markdownFiles.length);
  });

  it('uses an explicit data directory when supplied and otherwise falls back outside the checkout to temp', () => {
    const explicit = path.resolve(os.tmpdir(), 'matt-deck-data', 'demo-project');
    assert.equal(demoProjectDir({ demoRoot: explicit }), explicit);

    const browserDemo = demoProjectDir();
    assert.notEqual(path.dirname(browserDemo), process.cwd(), 'browser mode never writes demo files into the repository');
    assert.equal(path.dirname(browserDemo), os.tmpdir());
  });

  it('reuses existing files and writes only missing ones within the same locale', async () => {
    const root = await makeTempDir();
    const demoRoot = path.join(root, 'demo-project');
    await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    const specFile = path.join(demoRoot, '.scratch', 'reading-list', 'spec.md');
    await fs.writeFile(specFile, '# 本地修改\n', 'utf8');
    await fs.rm(path.join(demoRoot, 'GLOSSARY.md'));

    await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    assert.equal(await fs.readFile(specFile, 'utf8'), '# 本地修改\n', 'existing files are never overwritten in the same locale');
    assert.match(await fs.readFile(path.join(demoRoot, 'GLOSSARY.md'), 'utf8'), /# 通用语言表/, 'missing files are restored');
  });

  it('prunes retired task/progress files recorded by an older manifest without touching user notes', async () => {
    const root = await makeTempDir();
    const demoRoot = path.join(root, 'demo-project');
    await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    const manifestPath = path.join(demoRoot, '.matt-deck-demo.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const retired = [
      '.agentic-dev/tasks/_taskboard.md',
      '.agentic-dev/tasks/reading-list/progress.md',
      '.agentic-dev/tasks/library-search/progress.md',
    ];
    for (const relative of retired) {
      const abs = path.join(demoRoot, relative);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, '# old template file\n', 'utf8');
    }
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, files: [...manifest.files, ...retired] }), 'utf8');
    const specFile = path.join(demoRoot, '.scratch', 'reading-list', 'spec.md');
    await fs.writeFile(specFile, '# 本地修改\n', 'utf8');
    const userNote = path.join(demoRoot, '.agentic-dev', 'notes', 'my-own.md');
    await fs.mkdir(path.dirname(userNote), { recursive: true });
    await fs.writeFile(userNote, '# 用户自己的笔记\n', 'utf8');

    await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    for (const relative of retired) {
      await assert.rejects(() => fs.access(path.join(demoRoot, relative)), 'retired demo task file is removed');
    }
    assert.equal(await fs.readFile(userNote, 'utf8'), '# 用户自己的笔记\n', 'user-created files are never removed');
    assert.equal(await fs.readFile(specFile, 'utf8'), '# 本地修改\n', 'existing user edits stay untouched');
  });

  it('regenerates cleanly when switching locales without leaving old-language residue', async () => {
    const root = await makeTempDir();
    const demoRoot = path.join(root, 'demo-project');
    await materializeDemoProject(demoRoot, { locale: 'en' });
    await materializeDemoProject(demoRoot, { locale: 'zh-CN' });
    const zhCatalog = await projectCatalog({ id: 'demo', name: DEMO_PROJECT_NAME, root: demoRoot });
    assertCompleteCatalog(zhCatalog, { english: false });

    await materializeDemoProject(demoRoot, { locale: 'en' });
    const enCatalog = await projectCatalog({ id: 'demo', name: 'Sample Project', root: demoRoot });
    assertCompleteCatalog(enCatalog, { english: true });
    for (const relative of await listMarkdownFiles(demoRoot)) {
      const content = await fs.readFile(path.join(demoRoot, relative), 'utf8');
      assert.equal(CJK_PATTERN.test(content), false, `${relative} has no leftover Chinese after switching back to English`);
    }

    // Without an explicit locale, the recorded manifest locale wins.
    setLocale('zh-CN');
    await materializeDemoProject(demoRoot);
    const kept = await projectCatalog({ id: 'demo', name: 'Sample Project', root: demoRoot });
    assert.equal(kept.features.find(item => item.spec)?.spec.name, 'Personal reading list', 'manifest locale is reused when no explicit locale is given');
  });
});

describe('POST /api/projects/demo', () => {
  async function makeDemoRouter({ existingProjects = [], handoffs = [] } = {}) {
    const root = await makeTempDir();
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: existingProjects, handoffs }, null, 2), 'utf8');
    const demoRoot = path.join(root, 'demo-project');
    const rawRoute = createRouter({ configPath, appRoot: root, defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: root, demoRoot });
    const route = (input = {}) => rawRoute({ acceptLanguage: 'zh-CN', ...input });
    return { root, configPath, demoRoot, route, rawRoute };
  }

  const demoCall = (route, extra = {}) => route({
    method: 'POST',
    pathname: '/api/projects/demo',
    ...extra,
  });

  it('materializes the Chinese demo in the app data directory, registers it, and returns the project record', async () => {
    const { route, configPath, demoRoot } = await makeDemoRouter();
    const first = await demoCall(route);
    assert.equal(first.status, 200);
    const payload = JSON.parse(first.body);
    assert.equal(payload.ok, true);
    assert.equal(payload.project.name, DEMO_PROJECT_NAME);
    assert.equal(payload.project.root, slash(await fs.realpath(demoRoot)));

    const specFile = path.join(demoRoot, '.scratch', 'reading-list', 'spec.md');
    assert.match(await fs.readFile(specFile, 'utf8'), /^# /);
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.projects.length, 1);
    assert.equal(saved.projects[0].id, payload.project.id);

    const deck = await route({ method: 'GET', pathname: '/api/deck' });
    assert.equal(deck.status, 200);
    const project = JSON.parse(deck.body).projects[0];
    assert.ok(project.features.some(feature => feature.spec), 'the deck payload exposes the demo spec');
    assert.ok(project.features.some(feature => feature.map), 'the deck payload exposes the demo map');
    assert.ok(project.adrs.length > 0, 'the deck payload exposes the demo decisions');
    assert.ok(project.glossaryFiles.length > 0, 'the deck payload exposes the demo glossary');
    assert.equal('taskBoard' in project, false, 'the deck payload has no task board');
    assert.ok(project.knowledge, 'the deck payload exposes the demo knowledge');
  });

  it('honors body locale over Accept-Language, Accept-Language lists, and defaults to English without hints', async () => {
    const { route, rawRoute, demoRoot } = await makeDemoRouter();
    const byBody = JSON.parse((await demoCall(route, {
      contentType: 'application/json',
      rawBody: JSON.stringify({ locale: 'en' }),
    })).body);
    assert.equal(byBody.project.name, 'Sample Project');

    const byHeader = JSON.parse((await demoCall(rawRoute, {
      acceptLanguage: 'fr-FR,zh-CN;q=0.9',
    })).body);
    assert.equal(byHeader.project.name, '示例项目');

    const switched = JSON.parse((await demoCall(rawRoute, {
      acceptLanguage: 'en-US,en;q=0.8',
    })).body);
    assert.equal(switched.project.id, byHeader.project.id, 'switching language reuses the same registration');
    assert.equal(switched.project.name, 'Sample Project');
    assert.match(await fs.readFile(path.join(demoRoot, 'GLOSSARY.md'), 'utf8'), /^# Glossary/);

    const zhAgain = JSON.parse((await demoCall(rawRoute, {
      contentType: 'application/json',
      rawBody: JSON.stringify({ locale: 'zh' }),
    })).body);
    assert.equal(zhAgain.project.name, '示例项目');
    assert.match(await fs.readFile(path.join(demoRoot, 'GLOSSARY.md'), 'utf8'), /^# 通用语言表/);

    const fresh = await makeDemoRouter();
    const enDefault = createRouter({
      configPath: path.join(fresh.root, 'en-deck.json'),
      appRoot: fresh.root,
      defaultProjectsEnv: '',
      assetRoot: publicRoot,
      handoffDir: fresh.root,
      demoRoot: path.join(fresh.root, 'en-demo'),
      getDefaultLocale: 'en',
    });
    const noHints = JSON.parse((await enDefault({ method: 'POST', pathname: '/api/projects/demo' })).body);
    assert.equal(noHints.project.name, 'Sample Project', 'requests without locale or Accept-Language honor getDefaultLocale en');
  });

  it('reuses the existing registration on repeated clicks without duplicating entries', async () => {
    const { route, configPath } = await makeDemoRouter();
    const first = JSON.parse((await demoCall(route)).body);
    const secondResponse = await demoCall(route);
    assert.equal(secondResponse.status, 200);
    const second = JSON.parse(secondResponse.body);
    assert.equal(second.project.id, first.project.id);
    assert.equal(second.project.root, first.project.root);
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.projects.length, 1, 'repeat clicks never add a duplicate registration');
  });

  it('leaves other projects untouched and allows loading again after removal', async () => {
    const userRoot = await makeTempDir('matt-deck-user-project-');
    const userProject = { id: 'user-1', name: '读者自己的项目', root: slash(userRoot), documents: ['README.md'] };
    const { route, configPath } = await makeDemoRouter({ existingProjects: [userProject] });

    const first = JSON.parse((await demoCall(route)).body);
    let saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.projects.length, 2);
    assert.deepEqual(saved.projects.find(item => item.id === 'user-1'), userProject, 'other project registrations stay intact');

    const removed = await route({
      method: 'POST',
      pathname: '/api/remove',
      contentType: 'application/json',
      rawBody: JSON.stringify({ kind: 'project', id: first.project.id }),
    });
    assert.equal(removed.status, 200);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(saved.projects, [userProject]);

    const reloaded = await demoCall(route);
    assert.equal(reloaded.status, 200);
    const second = JSON.parse(reloaded.body);
    assert.equal(second.project.root, first.project.root);
    saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.projects.length, 2);
    assert.equal(saved.projects.filter(item => item.root === first.project.root).length, 1, 'reloading after removal registers the demo once');
  });
});
