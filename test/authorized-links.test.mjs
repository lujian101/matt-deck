import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildConfigCheck,
  dirInside,
  discoverFeatureWatchDirs,
  fileInside,
  isPathAllowedByRoots,
  listProjectDocuments,
  projectCatalog,
  resolveAuthorizedRoots,
} from '../catalog.mjs';
import { upsertProject } from '../routes.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
beforeEach(() => { setLocale('zh-CN'); });
afterEach(() => { setLocale(previousLocale); });

// Boundary of the `allowedLinks` registration: which paths a project may read
// through directory links that leave its real root. Every rejection below sits
// next to an acceptance through the authorized mount, so no case passes simply
// because everything is refused. File names are project-relative logical paths
// throughout; the real path never becomes an identity.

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

// Creating a file symbolic link needs a privilege Windows may not grant.
async function tryLink(target, link, type) {
  try {
    await fs.symlink(target, link, type);
    return true;
  } catch {
    return false;
  }
}

/**
 * One project whose `docs` and `.scratch` are directory links to directories
 * outside the project, with a sibling link to the same target, an unrelated
 * code link and an internal link. The caller removes `base` when done.
 */
async function makeLinkedProject() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-links-'));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  const writeOutside = async (relative, content) => {
    await fs.mkdir(path.dirname(path.join(outside, relative)), { recursive: true });
    await fs.writeFile(path.join(outside, relative), content, 'utf8');
  };
  await fs.mkdir(path.join(root, 'real'), { recursive: true });
  await fs.writeFile(path.join(root, 'README.md'), '# 项目说明\n', 'utf8');
  await fs.writeFile(path.join(root, 'real', 'a.md'), '# 项目内文档\n', 'utf8');

  await writeOutside('docs/x.md', '# 挂载内文档\n');
  await writeOutside('docs/x.txt', 'plain text\n');
  await writeOutside('docs/.env', 'TOKEN=1\n');
  await writeOutside('docs/agents/issue-tracker.md', '# 项目任务跟踪配置\n\n- 规格：`.scratch/<feature>/spec.md`。\n');
  await writeOutside('docs/agents/triage-labels.md', TRIAGE_TABLE);
  await writeOutside('docs/agents/domain.md', '# 领域文档配置\n');
  await writeOutside('docs/big.md', '# big\n' + 'x'.repeat(2 * 1024 * 1024));
  await writeOutside('docs/exact.md', '# exact\n' + 'x'.repeat(2 * 1024 * 1024 - 8));
  await writeOutside('scratch/feat/spec.md', '# 挂载内特性\n');
  await writeOutside('scratch/feat/issues/01-a.md', '# 任务甲\n\n**Status:** ready\n');
  await writeOutside('secret/leak.md', '# 不应读取\n');
  await writeOutside('code/Engine.cs', 'class Engine {}\n');

  await fs.symlink(path.join(outside, 'docs'), path.join(root, 'docs'), dirLink);
  await fs.symlink(path.join(outside, 'scratch'), path.join(root, '.scratch'), dirLink);
  await fs.symlink(path.join(outside, 'docs'), path.join(root, 'other'), dirLink);
  // A sibling whose name differs only by a leading space: a different logical
  // link, so it must not borrow the authorization of `docs`.
  await fs.symlink(path.join(outside, 'docs'), path.join(root, ' docs'), dirLink);
  const tabLinkCreated = await tryLink(path.join(outside, 'docs'), path.join(root, '\tdocs'), dirLink);
  const brokenLinkCreated = await tryLink(path.join(base, 'missing-target'), path.join(root, 'broken'), dirLink);
  await fs.symlink(path.join(outside, 'code'), path.join(root, 'CodeRepo'), dirLink);
  await fs.symlink(path.join(root, 'real'), path.join(root, 'alias'), dirLink);
  // Inside the authorized mount: a second-level link to a directory outside it,
  // and a link back into the project's real root.
  await fs.symlink(path.join(outside, 'secret'), path.join(outside, 'docs', 'sub'), dirLink);
  await fs.symlink(path.join(root, 'real'), path.join(outside, 'docs', 'back'), dirLink);
  // A cycle inside the mount: `scratch/loop` points at its own ancestor.
  await fs.symlink(path.join(outside, 'scratch'), path.join(outside, 'scratch', 'loop'), dirLink);
  const fileLinkCreated = await tryLink(path.join(outside, 'secret', 'leak.md'), path.join(outside, 'docs', 'leak.md'), 'file');
  return { base, root, outside, fileLinkCreated, tabLinkCreated, brokenLinkCreated };
}

async function withLinkedProject(run) {
  const fixture = await makeLinkedProject();
  try {
    return await run(fixture);
  } finally {
    await fs.rm(fixture.base, { recursive: true, force: true });
  }
}

const outsideError = /超出项目目录/;
const realOf = (root, relative) => fs.realpath(path.join(root, relative));

describe('authorized directory links: path boundary', () => {
  it('reads a mount only after it is registered, as a file path below it', async () => withLinkedProject(async ({ root }) => {
    await assert.rejects(() => fileInside(root, 'docs/x.md'), outsideError, 'unregistered: unchanged refusal');
    await assert.rejects(() => dirInside(root, 'docs'), outsideError);

    const expected = await realOf(root, 'docs/x.md');
    assert.equal(await fileInside(root, 'docs/x.md', { allowedLinks: ['docs'] }), expected);
    const boundary = await resolveAuthorizedRoots(root, ['docs']);
    assert.equal(await fileInside(root, 'docs/x.md', { boundary }), expected, 'a resolved context is reused');
    assert.deepEqual(await dirInside(root, 'docs', { allowedLinks: ['docs'] }), { relative: 'docs', canonical: await realOf(root, 'docs') }, 'directory resolution may name the mount itself');
    await assert.rejects(() => fileInside(root, 'docs', { allowedLinks: ['docs'] }), 'the mount itself is no document');
    assert.equal(await fileInside(root, 'README.md', { allowedLinks: ['docs'] }), await realOf(root, 'README.md'), 'the real root needs no registration');
  }));

  it('refuses a sibling link to the same target and paths that leave the mount prefix', async () => withLinkedProject(async ({ root }) => {
    const allowed = { allowedLinks: ['docs'] };
    await assert.rejects(() => fileInside(root, 'other/x.md', allowed), outsideError, 'a sibling link borrows nothing');
    await assert.rejects(() => dirInside(root, 'other', allowed), outsideError);
    await assert.rejects(() => fileInside(root, 'docs/../other/x.md', allowed), outsideError, 'the prefix is matched after normalization');
    await assert.rejects(() => fileInside(root, 'docs/sub/../leak.md', allowed));
    assert.equal(await fileInside(root, './docs/../docs/x.md', allowed), await realOf(root, 'docs/x.md'), 'a path that normalizes back into the mount is read');
  }));

  it('refuses links inside the mount that resolve outside it, and admits one that leads back into the project', async () => withLinkedProject(async ({ root, fileLinkCreated }) => {
    const allowed = { allowedLinks: ['docs'] };
    await assert.rejects(() => dirInside(root, 'docs/sub', allowed), outsideError, 'second-level directory link');
    await assert.rejects(() => fileInside(root, 'docs/sub/leak.md', allowed), outsideError);
    if (fileLinkCreated) {
      await assert.rejects(() => fileInside(root, 'docs/leak.md', allowed), outsideError, 'file symbolic link');
    }
    assert.equal(await fileInside(root, 'docs/back/a.md', allowed), await realOf(root, 'real/a.md'), 'a link back into the real root resolves inside it');
  }));

  it('refuses a sibling link whose name differs only in leading whitespace', async () => withLinkedProject(async ({ root, tabLinkCreated }) => {
    const allowed = { allowedLinks: ['docs'] };
    assert.equal(await fileInside(root, 'docs/x.md', allowed), await realOf(root, 'docs/x.md'));
    await assert.rejects(() => fileInside(root, ' docs/x.md', allowed), outsideError, 'leading space');
    if (tabLinkCreated) {
      await assert.rejects(() => fileInside(root, '\tdocs/x.md', allowed), outsideError, 'leading tab');
    }
  }));

  it('keeps the sensitive-name, extension and size rules inside the mount', async () => withLinkedProject(async ({ root }) => {
    const allowed = { allowedLinks: ['docs'], allowText: true };
    await assert.rejects(() => fileInside(root, 'docs/.env', allowed), /敏感/);
    await assert.rejects(() => fileInside(root, 'docs/big.md', { allowedLinks: ['docs'] }), /2 MB/, 'over the size limit');
    assert.equal(await fileInside(root, 'docs/exact.md', { allowedLinks: ['docs'] }), await realOf(root, 'docs/exact.md'), 'exactly at the size limit');
    await assert.rejects(() => fileInside(root, 'docs/x.txt', { allowedLinks: ['docs'] }), /Markdown/, 'plain text still needs allowText');
    assert.equal(await fileInside(root, 'docs/x.txt', allowed), await realOf(root, 'docs/x.txt'));
  }));

  it('grants nothing from a mount that is missing, broken, a file or not a project-relative path', async () => withLinkedProject(async ({ root, outside, fileLinkCreated, brokenLinkCreated }) => {
    const boundary = await resolveAuthorizedRoots(root, ['missing', 'docs', '.']);
    assert.deepEqual([...boundary.mounts.keys()], ['docs'], 'only a mount that resolves to a directory is registered');
    await assert.rejects(() => fileInside(root, 'missing/x.md', { allowedLinks: ['missing'] }));
    if (brokenLinkCreated) {
      await assert.rejects(() => fileInside(root, 'broken/x.md', { allowedLinks: ['broken'] }), undefined, 'a broken link grants nothing');
    }
    for (const invalid of ['../outside', '/abs', 'C:/abs', '.']) {
      await assert.rejects(() => fileInside(root, 'docs/x.md', { allowedLinks: [invalid] }), outsideError, `registration ${invalid} is ignored`);
    }
    if (fileLinkCreated) {
      const link = path.join(root, 'filemount');
      if (await tryLink(path.join(outside, 'secret', 'leak.md'), link, 'file')) {
        assert.deepEqual([...(await resolveAuthorizedRoots(root, ['filemount'])).mounts], [], 'a mount must be a directory');
      }
    }
  }));

  it('keeps reading links that stay inside the real root without any registration', async () => withLinkedProject(async ({ root }) => {
    assert.equal(await fileInside(root, 'alias/a.md'), await realOf(root, 'real/a.md'), 'an internal link was and stays readable');
  }));

  it('matches the mount prefix with the file system\'s case rules', async () => withLinkedProject(async ({ root }) => {
    const registered = { allowedLinks: ['Docs'] };
    const requested = { allowedLinks: ['docs'] };
    if (process.platform === 'win32') {
      assert.equal(await fileInside(root, 'docs/x.md', registered), await realOf(root, 'docs/x.md'));
      assert.equal(await fileInside(root, 'DOCS/x.md', requested), await realOf(root, 'docs/x.md'));
    } else {
      await assert.rejects(() => fileInside(root, 'docs/x.md', registered), 'a differently cased mount does not resolve');
      await assert.rejects(() => fileInside(root, 'DOCS/x.md', requested));
    }
  }));

  it('decides containment from the logical path and the real path together', async () => withLinkedProject(async ({ root, outside }) => {
    const boundary = await resolveAuthorizedRoots(root, ['docs']);
    const mountReal = await fs.realpath(path.join(outside, 'docs'));
    const leakReal = await fs.realpath(path.join(outside, 'secret', 'leak.md'));
    assert.equal(isPathAllowedByRoots('docs/x.md', leakReal, null), false, 'no boundary authorizes nothing');
    assert.equal(isPathAllowedByRoots('docs/x.md', leakReal, boundary), false, 'the logical path matches but the real path is elsewhere');
    assert.equal(isPathAllowedByRoots('other/x.md', path.join(mountReal, 'x.md'), boundary), false, 'the real path matches but the logical path is elsewhere');
    assert.equal(isPathAllowedByRoots('docs/x.md', path.join(mountReal, 'x.md'), boundary), true);
    assert.equal(isPathAllowedByRoots('docs', mountReal, boundary), false, 'the mount itself is not a file path');
    assert.equal(isPathAllowedByRoots('docs', mountReal, boundary, { allowMountItself: true }), true);
    assert.equal(isPathAllowedByRoots('anything', await realOf(root, 'README.md'), boundary), true, 'inside the real root regardless of the logical path');
  }));
});

describe('authorized directory links: traversal', () => {
  it('walks a registered mount by logical path and stops at a cycle inside it', async () => withLinkedProject(async ({ root }) => {
    assert.deepEqual(await discoverFeatureWatchDirs(root), [], 'unregistered mounts stay outside the walk');
    assert.deepEqual(await discoverFeatureWatchDirs(root, { allowedLinks: ['.scratch'] }), ['.scratch/feat']);
  }));

  it('stops at a cycle whose link target is written in another case', { skip: process.platform !== 'win32' }, async () => withLinkedProject(async ({ root, outside }) => {
    await fs.symlink(outside.toUpperCase(), path.join(outside, 'scratch', 'cycle'), dirLink);
    assert.deepEqual(await discoverFeatureWatchDirs(root, { allowedLinks: ['.scratch'] }), ['.scratch/feat']);
  }));

  it('lists documents of a registered mount under logical paths only', async () => withLinkedProject(async ({ root }) => {
    const project = { id: 'p1', root };
    const paths = async extra => (await listProjectDocuments({ ...project, ...extra })).files.map(file => file.path);
    const plain = await paths({});
    assert.equal(plain.includes('docs/x.md'), false, 'unregistered mounts are not listed');
    assert.equal(plain.includes('alias/a.md'), true, 'an internal link is listed as before');

    const listed = await paths({ allowedLinks: ['docs'] });
    for (const expected of ['docs/x.md', 'docs/agents/issue-tracker.md']) {
      assert.equal(listed.includes(expected), true, `${expected} is listed`);
    }
    for (const refused of ['other/x.md', 'docs/sub/leak.md', 'docs/leak.md', '.scratch/feat/spec.md', 'CodeRepo/Engine.cs', ' docs/x.md', '\tdocs/x.md', 'broken/x.md']) {
      assert.equal(listed.includes(refused), false, `${refused} is not listed`);
    }
    // The real directory of `real/a.md` is reached through three logical paths;
    // the walk deduplicates by real path, so exactly one of them is listed.
    const sameReal = listed.filter(entry => ['real/a.md', 'alias/a.md', 'docs/back/a.md'].includes(entry));
    assert.equal(sameReal.length, 1, 'one real directory is listed under one logical path');
  }));
});

describe('authorized directory links: project scan and config check', () => {
  it('scans specs, tickets and the three configs through registered mounts', async () => withLinkedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root, allowedLinks: ['docs', '.scratch'] });
    assert.deepEqual([...catalog.configCheck.configFiles].sort(), CONFIG_FILES);
    assert.equal(catalog.features.length, 1);
    assert.equal(catalog.features[0].spec.path, '.scratch/feat/spec.md');
    assert.deepEqual(catalog.features[0].issues.map(issue => issue.path), ['.scratch/feat/issues/01-a.md']);
    assert.equal(catalog.features[0].issues[0].status, 'ready', 'the raw status word is kept');
    assert.equal(catalog.features[0].issues[0].canonicalStatus, 'ready-for-agent', 'the status table is read through the mount');
    assert.deepEqual(catalog.configCheck.groups.map(group => group.id), ['tracker', 'triage', 'domain', 'override']);
    assert.equal(catalog.configCheck.groups.flatMap(group => group.items).some(item => /未找到/.test(item.message)), false);
  }));

  it('reports stopped links per outermost mount instead of calling their files missing', async () => withLinkedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root });
    assert.equal(catalog.features.length, 0, 'nothing is read through an unregistered mount');
    const links = catalog.configCheck.groups.find(group => group.id === 'links');
    assert.ok(links, 'the links group exists when a link was stopped');
    assert.deepEqual(links.items.map(item => item.mount).sort(), ['.scratch', 'docs'], 'one entry per outermost mount');
    for (const item of links.items) {
      assert.equal(item.level, 'error');
      assert.ok(item.message.includes('`' + item.mount + '`'), 'the entry names the mount');
      assert.ok(item.message.includes(await realOf(root, item.mount)), 'the entry names the target resolved on this machine');
      assert.ok(item.files.length > 0);
      assert.ok(item.files.every(file => file === item.mount || file.startsWith(item.mount + '/')), 'affected files stay project-relative');
    }
    assert.deepEqual(links.items.find(item => item.mount === 'docs').files.sort(), CONFIG_FILES);

    const messages = catalog.configCheck.groups.flatMap(group => group.items.map(item => item.message));
    assert.equal(messages.some(message => /未找到(任务跟踪配置|状态词配置|领域文档配置)/.test(message)), false, 'stopped files are not reported missing');
    assert.equal(messages.some(message => message.includes('CodeRepo') || message.includes('other')), false, 'links the workbench never reads are not reported');
    assert.ok(catalog.configCheck.summary.error >= 2, 'the stopped links count as errors');
  }));

  it('reports only the mounts that are still unregistered', async () => withLinkedProject(async ({ root }) => {
    const catalog = await projectCatalog({ id: 'p1', name: '挂载项目', root, allowedLinks: ['docs'] });
    assert.deepEqual([...catalog.configCheck.configFiles].sort(), CONFIG_FILES);
    const links = catalog.configCheck.groups.find(group => group.id === 'links');
    assert.deepEqual(links?.items.map(item => item.mount), ['.scratch']);
  }));

  it('leaves the config check unchanged without stopped links', () => {
    const args = { tracker: null, statusMap: null, domain: null, existing: new Set(['docs/agents/issue-tracker.md']) };
    const plain = buildConfigCheck(args);
    assert.deepEqual(plain.groups.map(group => group.id), ['tracker', 'triage', 'domain', 'override']);
    assert.deepEqual(buildConfigCheck({ ...args, blockedMounts: [] }), plain);
    const files = CONFIG_FILES;
    const stopped = buildConfigCheck({ ...args, blockedMounts: [{ mount: 'docs', target: 'E:\\base\\docs', files }] });
    assert.deepEqual(stopped.groups.map(group => group.id), ['override', 'links'], 'groups left without a result are dropped');
    assert.equal(stopped.summary.error, 1);
    const [entry] = stopped.groups[1].items;
    assert.deepEqual(entry, {
      level: 'error',
      message: '目录链接 `docs` 指向项目外部目录（解析到 `E:\\base\\docs`），已被安全边界拦截且尚未授权；受影响配置/文档无法读取',
      files,
      mount: 'docs',
    });
  });

  it('keeps naming the paths that are really missing next to a stopped one', () => {
    const blockedMounts = [{ mount: 'docs', target: 'T', files: ['docs/feat'] }];
    const mixed = buildConfigCheck({ tracker: { trackerRoots: ['docs/feat', 'missing-dir'] }, blockedMounts });
    const trackerItems = mixed.groups.find(group => group.id === 'tracker').items;
    assert.deepEqual(trackerItems.map(item => item.level), ['ok', 'info']);
    assert.ok(trackerItems[1].message.includes('`missing-dir`'));
    assert.equal(trackerItems[1].message.includes('docs/feat'), false);

    const allStopped = buildConfigCheck({ tracker: { trackerRoots: ['docs/feat'] }, blockedMounts });
    assert.equal(allStopped.groups.find(group => group.id === 'tracker').items[1].level, 'ok');
  });
});

describe('authorized directory links: project registration', () => {
  const fresh = () => ({ projects: [] });
  const save = (config, input) => upsertProject(config, input);

  it('refuses registrations that are absolute, the root itself or climb out of the project', async () => withLinkedProject(async ({ root }) => {
    for (const invalid of ['C:/abs', '/abs', '\\\\server\\share', '..', '../outside', '.', './']) {
      await assert.rejects(() => save(fresh(), { name: '挂载项目', root, allowedLinks: [invalid] }), undefined, `registration ${JSON.stringify(invalid)}`);
    }
  }));

  it('normalizes arrays and newline text, drops duplicates and accepts a link not created yet', async () => withLinkedProject(async ({ root }) => {
    const fromArray = await save(fresh(), { name: '挂载项目', root, allowedLinks: ['docs/', '.scratch\\', 'docs'] });
    assert.deepEqual(fromArray.allowedLinks, ['docs', '.scratch']);
    const fromText = await save(fresh(), { name: '挂载项目', root, allowedLinks: '\nnot-yet-created\n\n.scratch/\n' });
    assert.deepEqual(fromText.allowedLinks, ['not-yet-created', '.scratch'], 'a link may be registered before it exists on this machine');
  }));

  it('removes the registration when it is cleared and keeps it when an edit omits it', async () => withLinkedProject(async ({ root }) => {
    const config = fresh();
    const created = await save(config, { name: '挂载项目', root, allowedLinks: ['docs'] });
    const edit = extra => save(config, { id: created.id, edit: true, name: created.name, root, ...extra });
    assert.deepEqual((await edit({})).allowedLinks, ['docs'], 'an edit that omits the field keeps it');
    assert.equal((await edit({ allowedLinks: [] })).allowedLinks, undefined);
    await edit({ allowedLinks: ['docs'] });
    assert.equal((await edit({ allowedLinks: '' })).allowedLinks, undefined, 'an empty text clears it too');
  }));

  it('adds a repeated registration of the same root by merging without duplicates', async () => withLinkedProject(async ({ root }) => {
    const config = fresh();
    await save(config, { name: '挂载项目', root, allowedLinks: ['docs'] });
    assert.deepEqual((await save(config, { name: '挂载项目', root, allowedLinks: ['.scratch', 'docs'] })).allowedLinks, ['docs', '.scratch']);
  }));

  it('deduplicates with the file system\'s case rules', { skip: process.platform !== 'win32' }, async () => withLinkedProject(async ({ root }) => {
    const project = await save(fresh(), { name: '挂载项目', root, allowedLinks: ['Docs', 'docs'] });
    assert.deepEqual(project.allowedLinks, ['Docs'], 'the first spelling is kept');
  }));

  it('validates custom directories and documents against the effective registration', async () => withLinkedProject(async ({ root }) => {
    const base = { name: '挂载项目', root };
    await assert.rejects(() => save(fresh(), { ...base, documents: ['docs/x.md'] }), outsideError, 'unregistered');
    await assert.rejects(() => save(fresh(), { ...base, allowedLinks: ['docs'], documents: ['other/x.md'] }), outsideError, 'a sibling link is not the registered mount');
    assert.deepEqual((await save(fresh(), { ...base, allowedLinks: ['docs'], documents: ['docs/x.md'] })).documents, ['docs/x.md']);

    await assert.rejects(() => save(fresh(), { ...base, trackerRoots: ['.scratch'] }), outsideError);
    await assert.rejects(() => save(fresh(), { ...base, allowedLinks: ['docs'], dirs: { inbox: '.scratch/feat' } }), outsideError);
    const project = await save(fresh(), { ...base, allowedLinks: ['docs', '.scratch'], trackerRoots: ['.scratch'] });
    assert.deepEqual(project.trackerRoots, ['.scratch'], 'the registration named in the same request applies to the other fields');
    assert.equal((await save(fresh(), { ...base, allowedLinks: ['docs'], dirs: { inbox: 'docs/agents' } })).dirs.inbox, 'docs/agents');
  }));

  it('keeps the registered documents when an edit does not mention them', async () => withLinkedProject(async ({ root }) => {
    const config = fresh();
    const created = await save(config, { name: '挂载项目', root, documents: ['README.md'] });
    const edited = await save(config, { id: created.id, edit: true, name: '改名', root });
    assert.deepEqual(edited.documents, ['README.md']);
    assert.equal(edited.name, '改名');
  }));
});
