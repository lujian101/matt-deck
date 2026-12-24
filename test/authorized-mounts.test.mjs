import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  discoverFeatureWatchDirs,
  fileInside,
  listProjectDocuments,
  listProjectKnowledge,
  MAX_DOC_BYTES,
  projectCatalog,
} from '../catalog.mjs';
import { readTicketAssessment } from '../ticket-assessment.mjs';
import { upsertProject } from '../routes.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
beforeEach(() => { setLocale('zh-CN'); });
afterEach(() => { setLocale(previousLocale); });

// A project whose three documentation directories are directory links to a
// tree outside it, next to a sibling link to the same target, a code link and a
// second-level link inside a mount. The registration decides what is read.

const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
const CONFIG_FILES = ['docs/agents/domain.md', 'docs/agents/issue-tracker.md', 'docs/agents/triage-labels.md'];
const TRIAGE_TABLE = [
  '# 任务分流状态词', '',
  '| 角色 | 本地字段值 | 含义 |', '|---|---|---|',
  '| 待分流 | open | 尚未决定去向 |',
  '| 待信息 | blocked-info | 缺少验收条件 |',
  '| 可实施 | ready | 可由 Agent 实施 |',
  '| 待人工 | ready-human | 等待负责人处理 |',
  '| 不受理 | wontfix | 写明理由 |', '',
].join('\n');
const MARKER = 'EXTERNAL-TARGET';
const outsideError = /超出项目目录/;

async function makeMountedProject() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-mounts-'));
  const root = path.join(base, 'root');
  const outside = path.join(base, MARKER);
  const write = async (relative, content) => {
    await fs.mkdir(path.dirname(path.join(outside, relative)), { recursive: true });
    await fs.writeFile(path.join(outside, relative), content, 'utf8');
  };
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'README.md'), '# 项目说明\n', 'utf8');

  await write('docs/agents/issue-tracker.md', '# 项目任务跟踪配置\n\n- 规格：`.scratch/<feature>/spec.md`。\n');
  await write('docs/agents/triage-labels.md', TRIAGE_TABLE);
  await write('docs/agents/domain.md', '# 领域文档配置\n\n语言文件 [GLOSSARY.md](../GLOSSARY.md)，决策目录 `docs/adr`。\n');
  await write('docs/adr/0001-one.md', '# 决策一\n\n正文。\n');
  await write('docs/GLOSSARY.md', '# 通用语言表\n\n**挂载点**: 指向外部的目录链接。\n');
  await write('docs/research/r.md', '---\ntitle: 调研甲\ntype: research\n---\n# 调研甲\n');
  await write('scratch/feat/spec.md', '# 挂载内特性\n\n## 用户故事\n\n- 作为维护者。\n');
  await write('scratch/feat/issues/01-a.md', '# 任务甲\n\n**Status:** ready\n');
  await write('agentic/inbox/i.md', '# 收件条目\n');
  await write('agentic/bugs/b.md', '# 缺陷条目\n\n**Status:** open\n');
  await write('agentic/tasks/_taskboard.md', [
    '# 任务面板', '',
    '| 任务 | 状态 | 最后更新 |', '| --- | --- | --- |',
    '| [挂载内特性进度](feat/progress.md) | 🟢 done | 2026-12-23 |', '',
  ].join('\n'));
  await write('agentic/tasks/feat/progress.md', '---\ntitle: 挂载内特性进度\nupdated: 2026-12-20\nstatus: doing\n---\n## 下一步\n\n继续。\n');
  await write('agentic/knowledge/k.md', '---\ntitle: 知识甲\ntags: [mount]\n---\n# 知识甲\n');
  await write('agentic/logs/l.md', '# 日志甲\n');
  await write('secret/escape/spec.md', '# 不应扫描\n');
  await write('code/Engine.cs', 'class Engine {}\n');

  await fs.symlink(path.join(outside, 'docs'), path.join(root, 'docs'), dirLink);
  await fs.symlink(path.join(outside, 'scratch'), path.join(root, '.scratch'), dirLink);
  await fs.symlink(path.join(outside, 'agentic'), path.join(root, '.agentic-dev'), dirLink);
  await fs.symlink(path.join(outside, 'docs'), path.join(root, 'other'), dirLink);
  await fs.symlink(path.join(outside, 'code'), path.join(root, 'CodeRepo'), dirLink);
  // Inside the registered tracker root: a link to a directory outside the mount.
  await fs.symlink(path.join(outside, 'secret', 'escape'), path.join(outside, 'scratch', 'escaped'), dirLink);
  return { base, root, outside };
}

async function withMountedProject(run) {
  const fixture = await makeMountedProject();
  try {
    return await run(fixture);
  } finally {
    await fs.rm(fixture.base, { recursive: true, force: true });
  }
}

const ALL = ['docs', '.scratch', '.agentic-dev'];
// The catalog without the registration itself, which is the only field that differs.
const withoutRegistration = project => {
  const { allowedLinks: omitted, ...rest } = project;
  return rest;
};

describe('registered directory links: the whole scan', () => {
  it('reads every record through registered mounts and reports project-relative paths only', async () => withMountedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root, allowedLinks: ALL });

    assert.deepEqual([...catalog.configCheck.configFiles].sort(), CONFIG_FILES);
    assert.deepEqual(catalog.configCheck.groups.map(group => group.id), ['tracker', 'triage', 'domain', 'override']);
    assert.deepEqual(catalog.features.map(feature => feature.id), ['.scratch/feat']);
    assert.equal(catalog.features[0].spec.path, '.scratch/feat/spec.md');
    assert.equal(catalog.features[0].spec.sections[0].id, 'stories');
    assert.deepEqual(catalog.features[0].issues.map(issue => issue.path), ['.scratch/feat/issues/01-a.md']);
    assert.equal(catalog.features[0].issues[0].status, 'ready', 'the local status word stays as written');
    assert.equal(catalog.features[0].issues[0].canonicalStatus, 'ready-for-agent', 'the status table was read through the mount');
    assert.deepEqual(catalog.adrs.map(adr => adr.path), ['docs/adr/0001-one.md']);
    assert.deepEqual(catalog.glossaryFiles.map(file => file.path), ['docs/GLOSSARY.md']);
    assert.equal(catalog.glossaryFiles[0].terms[0].term, '挂载点');
    assert.ok(catalog.other.some(doc => doc.path === 'README.md'), 'a real document of the root is still listed');
    assert.deepEqual(catalog.inbox.map(item => item.path), ['.agentic-dev/inbox/i.md']);
    assert.deepEqual(catalog.bugs.map(item => [item.path, item.status]), [['.agentic-dev/bugs/b.md', 'open']]);
    assert.deepEqual(catalog.resolvedDirs, {
      inbox: '.agentic-dev/inbox',
      bugs: '.agentic-dev/bugs',
      tasks: '.agentic-dev/tasks',
      taskBoard: '.agentic-dev/tasks/_taskboard.md',
      knowledge: ['.agentic-dev/knowledge', '.agentic-dev/logs', 'docs/research'],
    });
    assert.equal(catalog.taskBoard.path, '.agentic-dev/tasks/_taskboard.md');
    assert.equal(catalog.taskBoard.rows[0].progress.title, '挂载内特性进度', 'the progress file is read through the mount');
    assert.deepEqual(catalog.progressFiles.map(file => [file.path, file.title]), [['.agentic-dev/tasks/feat/progress.md', '挂载内特性进度']]);
    assert.deepEqual(catalog.knowledge, { tickets: [], knowledgeCount: 2, logCount: 1 });
    assert.equal(JSON.stringify(withoutRegistration(catalog)).includes(MARKER), false, 'no real path outside the project is reported');
  }));

  it('reads a second-level link inside a registered mount nowhere', async () => withMountedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root, allowedLinks: ALL });
    assert.equal(catalog.features.some(feature => feature.id === '.scratch/escaped'), false, 'a link to a directory outside the mount is not scanned');
    await assert.rejects(() => fileInside(root, 'other/agents/issue-tracker.md', { allowedLinks: ALL }), outsideError, 'a sibling link to a registered target borrows nothing');
    await assert.rejects(() => fileInside(root, '.scratch/escaped/spec.md', { allowedLinks: ALL }), outsideError);
    await assert.rejects(() => fileInside(root, 'CodeRepo/Engine.cs', { allowedLinks: ALL }), /Markdown/);
  }));

  it('lists knowledge metadata and documents through registered mounts', async () => withMountedProject(async ({ root }) => {
    const knowledge = await listProjectKnowledge({ id: 'p1', root, allowedLinks: ALL });
    assert.deepEqual(knowledge.dirs, ['.agentic-dev/knowledge', '.agentic-dev/logs', 'docs/research']);
    assert.deepEqual(knowledge.files.map(file => [file.path, file.title, file.source]), [
      ['.agentic-dev/knowledge/k.md', '知识甲', 'knowledge'],
      ['.agentic-dev/logs/l.md', '日志甲', 'logs'],
      ['docs/research/r.md', '调研甲', 'docs/research'],
    ]);
    assert.deepEqual(knowledge.files[0].tags, ['mount']);
    assert.equal(knowledge.truncated, false);

    const documents = await listProjectDocuments({ id: 'p1', root, allowedLinks: ALL }, { includeText: true });
    const paths = documents.files.map(file => file.path);
    for (const expected of ['README.md', 'docs/GLOSSARY.md', 'docs/adr/0001-one.md', 'docs/agents/domain.md', 'docs/research/r.md']) {
      assert.equal(paths.includes(expected), true, `${expected} is listed`);
    }
    for (const refused of ['other/GLOSSARY.md', 'CodeRepo/Engine.cs', '.scratch/escaped/spec.md']) {
      assert.equal(paths.includes(refused), false, `${refused} is not listed`);
    }
  }));

  it('finds feature directories of registered mounts for the desktop listener', async () => withMountedProject(async ({ root }) => {
    assert.deepEqual(await discoverFeatureWatchDirs(root), []);
    assert.deepEqual(await discoverFeatureWatchDirs(root, { allowedLinks: ['.scratch'] }), ['.scratch/feat']);
  }));
});

describe('registered directory links: without a registration', () => {
  it('reads nothing through a link and reports each stopped mount with what it affects', async () => withMountedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root });
    assert.deepEqual([catalog.features, catalog.adrs, catalog.inbox, catalog.bugs], [[], [], [], []]);
    assert.deepEqual(catalog.configCheck.configFiles, []);
    const links = catalog.configCheck.groups.find(group => group.id === 'links');
    assert.deepEqual(links.items.map(item => item.mount), ['.scratch', 'docs'], 'only Matt-contract mounts are reported');
    const docs = links.items.find(item => item.mount === 'docs');
    for (const expected of CONFIG_FILES) assert.ok(docs.files.includes(expected), `${expected} is named as affected`);
    for (const unrelated of ['docs/adr', 'docs/GLOSSARY.md', 'docs/research', '.agentic-dev', 'CodeRepo', 'other']) {
      assert.equal(JSON.stringify(links).includes(unrelated), false, `${unrelated} is not reported`);
    }
    assert.equal(links.items.find(item => item.mount === '.scratch').files.includes('.scratch'), true, 'the default tracker root is named');
    const messages = catalog.configCheck.groups.flatMap(group => group.items.map(item => item.message));
    assert.equal(messages.some(message => /未找到(任务跟踪配置|状态词配置|领域文档配置)/.test(message)), false);

    assert.deepEqual(await listProjectKnowledge({ id: 'p1', root }), { files: [], truncated: false, dirs: [] });
    assert.deepEqual((await listProjectDocuments({ id: 'p1', root })).files.map(file => file.path), ['README.md']);
  }));

  it('an empty registration reads exactly what no registration reads', async () => withMountedProject(async ({ root }) => {
    const project = { id: 'p1', name: '挂载项目', root };
    assert.deepEqual(
      withoutRegistration(await projectCatalog({ ...project, allowedLinks: [] })),
      withoutRegistration(await projectCatalog(project)),
    );
    assert.deepEqual(await listProjectKnowledge({ ...project, allowedLinks: [] }), await listProjectKnowledge(project));
    assert.deepEqual(await listProjectDocuments({ ...project, allowedLinks: [] }), await listProjectDocuments(project));
    assert.deepEqual(await discoverFeatureWatchDirs(root, { allowedLinks: [] }), await discoverFeatureWatchDirs(root));
  }));

  it('a registration that does not resolve grants nothing and reports nothing extra', async () => withMountedProject(async ({ root }) => {
    const project = { id: 'p1', name: '挂载项目', root, allowedLinks: ['not-created-yet', 'README.md'] };
    const catalog = await projectCatalog(project);
    assert.deepEqual(catalog.features, []);
    assert.deepEqual(catalog.configCheck.groups.find(group => group.id === 'links').items.map(item => item.mount), ['.scratch', 'docs']);
    assert.deepEqual(
      withoutRegistration(await projectCatalog({ ...project, allowedLinks: [] })),
      withoutRegistration(catalog),
    );
  }));
});

describe('registered directory links: a registration below an unregistered link', () => {
  it('reads what the registered path covers and reports only the paths that stay blocked', async () => withMountedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root, allowedLinks: ['docs/agents'] });
    assert.deepEqual([...catalog.configCheck.configFiles].sort(), CONFIG_FILES, 'the three configs sit below the registered path');
    const links = catalog.configCheck.groups.find(group => group.id === 'links');
    assert.deepEqual(links.items.map(item => item.mount), ['.scratch', 'docs']);
    const docs = links.items.find(item => item.mount === 'docs');
    for (const blocked of ['docs/adr', 'docs/GLOSSARY.md']) assert.ok(docs.files.includes(blocked), `${blocked} is named as blocked`);
    assert.equal(docs.files.includes('docs/research'), false, 'workbench-side knowledge defaults are not probed');
    assert.equal(docs.files.some(file => CONFIG_FILES.includes(file)), false, 'a config that was read is not named as blocked');
    const messages = catalog.configCheck.groups.flatMap(group => group.items.map(item => item.message));
    assert.equal(messages.some(message => /提到但不存在的语言文件/.test(message)), false, 'a declared language file behind the link is blocked, not missing');
    assert.equal(messages.some(message => /跟踪目录不存在/.test(message)), false, 'the declared tracker root behind a link is blocked, not missing');
    assert.deepEqual(catalog.features, []);
  }));
});

describe('registered directory links: the registration in effect during a save', () => {
  it('validates the other fields against the links the project already carries when an edit names none', async () => withMountedProject(async ({ root }) => {
    const config = { projects: [] };
    const created = await upsertProject(config, { name: '挂载项目', root, allowedLinks: ['docs'], documents: ['docs/GLOSSARY.md'] });
    assert.deepEqual(created.documents, ['docs/GLOSSARY.md']);
    const edit = extra => upsertProject(config, { id: created.id, edit: true, name: '挂载项目', root, ...extra });
    await assert.rejects(() => edit({ trackerRoots: ['.scratch'] }), outsideError, 'the stored registration does not cover the tracker root');
    assert.deepEqual((await edit({ trackerRoots: ['docs/adr'] })).trackerRoots, ['docs/adr']);
    assert.deepEqual((await edit({ documents: ['docs/research/r.md'] })).documents, ['docs/research/r.md']);
    await assert.rejects(() => edit({ allowedLinks: [], documents: ['docs/GLOSSARY.md'] }), outsideError, 'a cleared registration applies at once');
    await edit({ allowedLinks: ['docs'] });
    await assert.rejects(() => edit({ dirs: { knowledge: ['docs/research', '.agentic-dev/logs'] } }), outsideError, 'a knowledge source outside the registration is refused as a whole');
    assert.deepEqual((await edit({ allowedLinks: ['.agentic-dev', 'docs'], dirs: { knowledge: ['docs/research', '.agentic-dev/logs'] } })).dirs, {
      knowledge: ['docs/research', '.agentic-dev/logs'],
    });
  }));

  it('merges a hand-edited registration leniently and keeps the stored list when a save names none', async () => withMountedProject(async ({ root }) => {
    const storedRoot = (await fs.realpath(root)).replaceAll('\\', '/');
    const config = { projects: [{ id: 'keep', name: '挂载项目', root: storedRoot, allowedLinks: ' Docs \nnot-created-yet\n' }] };
    const merged = await upsertProject(config, { name: '挂载项目', root, allowedLinks: ['.scratch', 'DOCS'] });
    // A stored string reads as lines; on Windows `DOCS` repeats `Docs`, elsewhere both are kept.
    const expected = ['Docs', 'not-created-yet', '.scratch', ...(process.platform === 'win32' ? [] : ['DOCS'])];
    assert.deepEqual(merged.allowedLinks, expected);
    const renamed = await upsertProject(config, { id: 'keep', edit: true, name: '改名', root });
    assert.equal(renamed.name, '改名');
    assert.deepEqual(renamed.allowedLinks, expected, 'an edit that names no link keeps the list');
  }));
});

describe('registered directory links: spec ticket assessments', () => {
  // Same literal fingerprints as the assessment reader tests: the spec
  // `# Spec\n\nScope\n` and one implementation ticket.
  const SPEC = '# Spec\n\nScope\n';
  const TICKET = '# Ticket\n\n**Status:** ready-for-agent\n\n- [x] Verify\n';
  const ROW = {
    sourceHash: '033eb96ab69ade92ff72c54c620dfc07f4517c3b38efa009be9d1d95dbb05faa',
    difficulty: { dimensions: { scope: 1, logic: 0, uncertainty: 0, compatibility: 0, verification: 0 }, score: 1, stars: 1, rationale: 'Small change' },
    risk: 'critical', riskReason: 'Critical state', visibility: 'scenario', independentDelivery: true,
    checkpoint: 'recommended', capabilities: ['Review'], outcome: 'Visible after action', manualChecks: ['Repeat action'],
  };
  const assessmentDoc = () => ({
    schemaVersion: 1, rubricVersion: 1, spec: 'spec.md', assessedAt: '2026-12-22T10:00:00Z',
    specHash: '57870fea4ede917420eb5f64e32586463ccda7eb0e628bc3b21fc26777ab0511', tickets: { 'issues/01-ticket.md': structuredClone(ROW) },
  });

  async function makeAssessedProject() {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-assess-links-'));
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    const write = async (relative, content) => {
      await fs.mkdir(path.dirname(path.join(outside, relative)), { recursive: true });
      await fs.writeFile(path.join(outside, relative), content, 'utf8');
    };
    await fs.mkdir(root, { recursive: true });
    // A feature with a valid assessment inside the mount.
    await write('scratch/feat/spec.md', SPEC);
    await write('scratch/feat/issues/01-ticket.md', TICKET);
    await write('scratch/feat/assessment.json', JSON.stringify(assessmentDoc()));
    // A feature inside the mount without an assessment file.
    await write('scratch/plain/spec.md', SPEC);
    await write('scratch/plain/issues/01-ticket.md', TICKET);
    // A feature inside the mount whose assessment file is a link.
    await write('scratch/linked/spec.md', SPEC);
    await write('scratch/linked/issues/01-ticket.md', TICKET);
    await fs.symlink(path.join(outside, 'scratch'), path.join(root, '.scratch'), dirLink);
    const linkTarget = path.join(outside, 'assessment-real.json');
    await fs.writeFile(linkTarget, JSON.stringify(assessmentDoc()), 'utf8');
    // Creating a file symbolic link needs a privilege Windows may not grant;
    // a directory junction stands in as the link when it cannot be made.
    const fileLink = await fs.symlink(linkTarget, path.join(outside, 'scratch', 'linked', 'assessment.json'), 'file').then(() => true, () => false);
    if (!fileLink) {
      await fs.mkdir(path.join(outside, 'assessment-dir'), { recursive: true });
      await fs.symlink(path.join(outside, 'assessment-dir'), path.join(outside, 'scratch', 'linked', 'assessment.json'), dirLink);
    }
    return { base, root, outside, linkKind: fileLink ? 'file' : 'directory' };
  }

  async function withAssessedProject(run) {
    const fixture = await makeAssessedProject();
    try {
      return await run(fixture);
    } finally {
      await fs.rm(fixture.base, { recursive: true, force: true });
    }
  }

  const scanner = (root, allowedLinks) => async id => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root, ...(allowedLinks ? { allowedLinks } : {}) });
    return catalog.features.find(feature => feature.id === id);
  };

  it('reads a valid assessment inside a registered mount and refuses the same feature unregistered', async () => withAssessedProject(async ({ root }) => {
    const featureOf = scanner(root, ['.scratch']);
    const assessed = await featureOf('.scratch/feat');
    assert.equal(assessed.assessment.status, 'valid');
    assert.equal(assessed.assessment.assessedAt, '2026-12-22T10:00:00Z');
    assert.equal(assessed.issues[0].assessment.difficulty.stars, 1);
    assert.equal(assessed.issues[0].assessment.risk, 'critical');
    assert.equal(assessed.issues[0].assessment.visibility, 'scenario');
    assert.equal(assessed.issues[0].assessment.sourceHash, undefined);
    // A feature of the mount without an assessment file carries none at all.
    assert.equal((await featureOf('.scratch/plain')).assessment, undefined);
    // The same feature without a registration is refused as an untrusted source.
    assert.deepEqual(await readTicketAssessment(root, '.scratch/feat', [], MAX_DOC_BYTES), { status: 'invalid', reason: 'source' });
    const unregistered = scanner(root);
    assert.equal(await unregistered('.scratch/feat'), undefined, 'nothing is discovered through an unregistered mount');
  }));

  it('keeps refusing a linked assessment file inside a registered mount', async () => withAssessedProject(async ({ root, linkKind }) => {
    const featureOf = scanner(root, ['.scratch']);
    const linked = await featureOf('.scratch/linked');
    assert.ok(linked, 'the feature is discovered');
    assert.deepEqual(linked.assessment, { status: 'invalid', reason: 'source' }, `the assessment file is a ${linkKind} link`);
    assert.equal(linked.issues[0].assessment, undefined);
  }));

  it('keeps the stale and coverage semantics inside a registered mount', async () => withAssessedProject(async ({ root, outside }) => {
    const featureOf = scanner(root, ['.scratch']);
    assert.equal((await featureOf('.scratch/feat')).assessment.status, 'valid');
    const ticketFile = path.join(outside, 'scratch', 'feat', 'issues', '01-ticket.md');
    const specFile = path.join(outside, 'scratch', 'feat', 'spec.md');
    await fs.writeFile(ticketFile, TICKET.replace('Verify', 'Verify new acceptance'));
    let feature = await featureOf('.scratch/feat');
    assert.equal(feature.assessment.status, 'partial');
    assert.equal(feature.issues[0].assessment, undefined);
    assert.equal(feature.issues[0].assessmentStale, true);
    await fs.writeFile(ticketFile, TICKET);
    await fs.rename(ticketFile, path.join(outside, 'scratch', 'feat', 'issues', '02-ticket.md'));
    feature = await featureOf('.scratch/feat');
    assert.deepEqual(feature.assessment, { status: 'stale', reason: 'coverage' });
    await fs.rename(path.join(outside, 'scratch', 'feat', 'issues', '02-ticket.md'), ticketFile);
    await fs.writeFile(specFile, '# Spec\n\nNew scope\n');
    feature = await featureOf('.scratch/feat');
    assert.deepEqual(feature.assessment, { status: 'stale', reason: 'spec' });
    await fs.writeFile(specFile, SPEC);
    assert.equal((await featureOf('.scratch/feat')).assessment.status, 'valid');
  }));

  it('trusts a feature that is the root of a registered mount itself', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-assess-root-'));
    try {
      const root = path.join(base, 'root');
      const src = path.join(base, 'mount-src');
      await fs.mkdir(path.join(src, 'issues'), { recursive: true });
      await fs.writeFile(path.join(src, 'spec.md'), SPEC, 'utf8');
      await fs.writeFile(path.join(src, 'issues', '01-ticket.md'), TICKET, 'utf8');
      await fs.mkdir(root, { recursive: true });
      await fs.symlink(src, path.join(root, '.scratch'), dirLink);
      const project = { id: 'p1', name: '挂载项目', root, allowedLinks: ['.scratch'] };

      let catalog = await projectCatalog(project);
      const discovered = catalog.features.find(feature => feature.id === '.scratch');
      assert.ok(discovered, 'the mount root itself is discovered as a feature');
      assert.equal(discovered.assessment, undefined, 'no assessment file means none, not an untrusted source');

      await fs.writeFile(path.join(src, 'assessment.json'), JSON.stringify(assessmentDoc()), 'utf8');
      catalog = await projectCatalog(project);
      const assessed = catalog.features.find(feature => feature.id === '.scratch');
      assert.equal(assessed.assessment.status, 'valid');
      assert.equal(assessed.issues[0].assessment.risk, 'critical');

      assert.deepEqual(
        await readTicketAssessment(root, '.scratch', [], MAX_DOC_BYTES),
        { status: 'invalid', reason: 'source' },
        'without a registration the same feature stays an untrusted source',
      );
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});

describe('registered directory links: stopped-link candidates match what the scan reads', () => {
  const TRACKER_WITH_ROOT = [
    '# 项目任务跟踪配置', '',
    '- 规格：`.scratch/<feature>/spec.md`。',
    '- 跟踪目录：`ext/specs/`。',
  ].join('\n');
  const TRACKER_WITH_BOARD = [
    '# 项目任务跟踪配置', '',
    '- 规格：`.scratch/<feature>/spec.md`。',
    '- 任务面板：`ext/boards/_taskboard.md`。',
  ].join('\n');

  // The tracker config is real; `ext` is an unauthorized link under which the
  // declared tracker root and the declared task board exist on disk.
  async function makeCandidateProject(trackerDoc) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-candidates-'));
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    await fs.mkdir(path.join(root, 'docs', 'agents'), { recursive: true });
    await fs.mkdir(path.join(root, 'localplans'), { recursive: true });
    await fs.mkdir(path.join(root, 'real-tasks'), { recursive: true });
    // The spec pattern also declares `.scratch` as a tracker root: keep it a
    // real empty directory so `ext/specs` is the only stopped root here.
    await fs.mkdir(path.join(root, '.scratch'), { recursive: true });
    await fs.writeFile(path.join(root, 'docs', 'agents', 'issue-tracker.md'), trackerDoc, 'utf8');
    await fs.writeFile(path.join(root, 'docs', 'agents', 'triage-labels.md'), TRIAGE_TABLE, 'utf8');
    await fs.writeFile(path.join(root, 'docs', 'agents', 'domain.md'), '# 领域文档配置\n', 'utf8');
    await fs.writeFile(path.join(root, 'localplans', 'spec.md'), '# 本地计划\n', 'utf8');
    await fs.mkdir(path.join(outside, 'ext', 'specs'), { recursive: true });
    await fs.writeFile(path.join(outside, 'ext', 'specs', 'spec.md'), '# 外部规格\n', 'utf8');
    await fs.mkdir(path.join(outside, 'ext', 'boards'), { recursive: true });
    await fs.writeFile(path.join(outside, 'ext', 'boards', '_taskboard.md'), '# 外部面板\n', 'utf8');
    await fs.symlink(path.join(outside, 'ext'), path.join(root, 'ext'), dirLink);
    return { base, root, outside };
  }

  async function withCandidateProject(trackerDoc, run) {
    const fixture = await makeCandidateProject(trackerDoc);
    try {
      return await run(fixture);
    } finally {
      await fs.rm(fixture.base, { recursive: true, force: true });
    }
  }

  it('reports a declared tracker root stopped behind a link even when the registration overrides the roots', async () => withCandidateProject(TRACKER_WITH_ROOT, async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '候选项目', root, trackerRoots: ['localplans'] });
    const links = catalog.configCheck.groups.find(group => group.id === 'links');
    assert.ok(links, 'the stopped declared root surfaces even under an override');
    const ext = links.items.find(item => item.mount === 'ext');
    assert.ok(ext, 'the entry names the ext mount');
    assert.ok(ext.files.includes('ext/specs'), 'the declared root is named as affected');
    const messages = catalog.configCheck.groups.flatMap(group => group.items.map(item => item.message));
    assert.equal(messages.some(message => message.includes('声明的跟踪目录不存在')), false, 'an existing-but-stopped root is not called missing');

    const plain = await projectCatalog({ id: 'p1', name: '候选项目', root });
    const plainExt = plain.configCheck.groups.find(group => group.id === 'links')?.items.find(item => item.mount === 'ext');
    assert.ok(plainExt?.files.includes('ext/specs'), 'without the override the same diagnosis holds');
  }));

  it('leaves non-Matt side-channel candidates such as task boards out of the config check', async () => withCandidateProject(TRACKER_WITH_BOARD, async ({ root }) => {
    for (const project of [
      { id: 'p1', name: '候选项目', root },
      { id: 'p1', name: '候选项目', root, dirs: { tasks: 'real-tasks' } },
    ]) {
      const catalog = await projectCatalog(project);
      assert.equal(catalog.taskBoard ?? null, null, 'the custom task board behind the link stays unread');
      assert.equal(catalog.configCheck.groups.find(group => group.id === 'links'), undefined, 'non-Matt side-channel paths produce no stopped-link entry');
      const messages = catalog.configCheck.groups.flatMap(group => group.items.map(item => item.message));
      assert.equal(messages.some(message => message.includes('ext/boards')), false, 'the custom task board is never named');
    }
  }));
});
