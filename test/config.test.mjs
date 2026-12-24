import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { slash } from '../catalog.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';
import { createDeckServer, parseDefaultProjects, readConfig, upsertProject } from '../server.mjs';

const tempDirs = [];
const previousLocale = getLocale();

beforeEach(() => {
  setLocale('zh-CN');
});

async function makeTempDir(prefix = 'matt-deck-test-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('default project configuration', () => {
  it('removes hardcoded personal drive paths from server.mjs', async () => {
    const serverFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
    const source = await fs.readFile(serverFile, 'utf8');
    assert.equal(source.includes('OneDrive'), false);
    assert.equal(source.includes('magictwo'), false);
  });

  it('defaults to appRoot only when deck.local.json is missing and env is unset', async () => {
    const root = await makeTempDir();
    const appDir = path.join(root, 'workbench');
    await fs.mkdir(appDir, { recursive: true });
    const configPath = path.join(root, 'deck.local.json');

    const config = await readConfig({ configPath, appRoot: appDir, defaultProjectsEnv: '' });
    assert.deepEqual(config, {
      projects: [{ id: 'deck', name: '开发工作台', root: slash(appDir) }],
      handoffs: [],
    });
  });

  it('parses MATT_DECK_DEFAULT_PROJECTS from delimited paths and skips nonexistent or file paths', async () => {
    const root = await makeTempDir();
    const appDir = path.join(root, 'workbench');
    const projA = path.join(root, 'proj-a');
    const projB = path.join(root, 'proj-b');
    const notADir = path.join(root, 'note.md');
    const missing = path.join(root, 'missing');
    await Promise.all([
      fs.mkdir(appDir, { recursive: true }),
      fs.mkdir(projA, { recursive: true }),
      fs.mkdir(projB, { recursive: true }),
      fs.writeFile(notADir, '# file\n', 'utf8'),
    ]);

    const envValue = [projA, missing, notADir, projB, projA].join(path.delimiter);
    const config = await readConfig({
      configPath: path.join(root, 'deck.local.json'),
      appRoot: appDir,
      defaultProjectsEnv: envValue,
    });

    assert.equal(config.projects.length, 2);
    assert.deepEqual(
      config.projects.map(item => item.root),
      [slash(projA), slash(projB)],
    );
    assert.deepEqual(
      config.projects.map(item => item.name),
      ['proj-a', 'proj-b'],
    );
  });

  it('parses MATT_DECK_DEFAULT_PROJECTS as comma/semicolon list or JSON array', async () => {
    const root = await makeTempDir();
    const appDir = path.join(root, 'workbench');
    const projA = path.join(root, 'proj-a');
    const projB = path.join(root, 'proj-b');
    await Promise.all([
      fs.mkdir(appDir, { recursive: true }),
      fs.mkdir(projA, { recursive: true }),
      fs.mkdir(projB, { recursive: true }),
    ]);

    const commaConfig = await readConfig({
      configPath: path.join(root, 'deck.local.json'),
      appRoot: appDir,
      defaultProjectsEnv: `${projA},${projB};${path.join(root, 'nope')}`,
    });
    assert.deepEqual(commaConfig.projects.map(item => item.root), [slash(projA), slash(projB)]);

    const jsonConfig = await readConfig({
      configPath: path.join(root, 'deck.local.json'),
      appRoot: appDir,
      defaultProjectsEnv: JSON.stringify([
        projA,
        { id: 'custom-b', name: 'Project B', root: projB },
        path.join(root, 'missing'),
      ]),
    });
    assert.equal(jsonConfig.projects.length, 2);
    assert.equal(jsonConfig.projects[0].root, slash(projA));
    assert.deepEqual(jsonConfig.projects[1], {
      id: 'custom-b',
      name: 'Project B',
      root: slash(projB),
    });
  });

  it('ignores malformed JSON array cleanly in parseDefaultProjects', () => {
    assert.deepEqual(parseDefaultProjects('[invalid json'), []);
  });

  it('reads existing deck.local.json verbatim without applying defaults', async () => {
    const root = await makeTempDir();
    const configPath = path.join(root, 'deck.local.json');
    const saved = {
      projects: [{ id: 'existing-1', name: 'Saved', root: slash(root), documents: ['a.md'], trackerRoots: ['docs/plan'] }],
      handoffs: [],
    };
    await fs.writeFile(configPath, JSON.stringify(saved), 'utf8');

    const loaded = await readConfig({
      configPath,
      appRoot: root,
      defaultProjectsEnv: root,
    });
    assert.deepEqual(loaded, saved);
  });
});

describe('project upsert and POST /api/projects editing', () => {
  it('replaces documents when editing by id while preserving extra fields and id', async () => {
    const root = await makeTempDir();
    const proj = path.join(root, 'sample-proj');
    await fs.mkdir(path.join(proj, 'docs'), { recursive: true });
    await fs.writeFile(path.join(proj, 'docs', 'a.md'), '# A\n', 'utf8');
    await fs.writeFile(path.join(proj, 'docs', 'b.md'), '# B\n', 'utf8');

    const config = {
      projects: [
        {
          id: 'proj-fixed-id',
          name: 'Original Name',
          root: slash(proj),
          documents: ['docs/a.md', 'docs/b.md'],
          trackerRoots: ['docs/plan'],
          extraFlag: 42,
        },
      ],
      handoffs: [],
    };

    await upsertProject(config, {
      id: 'proj-fixed-id',
      root: proj,
      name: 'Updated Name',
      documents: 'docs/b.md\n./docs/b.md\n',
    });

    assert.equal(config.projects.length, 1);
    assert.deepEqual(config.projects[0], {
      id: 'proj-fixed-id',
      name: 'Updated Name',
      root: slash(proj),
      documents: ['docs/b.md'],
      trackerRoots: ['docs/plan'],
      extraFlag: 42,
    });

    await upsertProject(config, {
      id: 'proj-fixed-id',
      root: proj,
      name: 'Updated Name',
      documents: '',
    });
    assert.deepEqual(config.projects[0].documents, []);
    assert.equal(config.projects[0].id, 'proj-fixed-id');
    assert.deepEqual(config.projects[0].trackerRoots, ['docs/plan']);
  });

  it('keeps duplicate-add safe by merging documents instead of wiping them', async () => {
    const root = await makeTempDir();
    const proj = path.join(root, 'sample-proj');
    await fs.mkdir(path.join(proj, 'docs'), { recursive: true });
    await fs.writeFile(path.join(proj, 'docs', 'a.md'), '# A\n', 'utf8');
    await fs.writeFile(path.join(proj, 'docs', 'b.md'), '# B\n', 'utf8');

    const config = {
      projects: [
        {
          id: 'proj-1',
          name: 'Existing',
          root: slash(proj),
          documents: ['docs/a.md'],
          trackerRoots: ['issues'],
        },
      ],
      handoffs: [],
    };

    await upsertProject(config, {
      root: proj,
      documents: 'docs/b.md',
    });

    assert.equal(config.projects.length, 1);
    assert.deepEqual(config.projects[0].documents, ['docs/a.md', 'docs/b.md']);
    assert.deepEqual(config.projects[0].trackerRoots, ['issues']);
  });

  it('supports HTTP POST /api/projects edit, clear, and validation on an ephemeral port', async () => {
    const root = await makeTempDir();
    const appDir = path.join(root, 'workbench');
    const proj = path.join(root, 'proj');
    const outside = path.join(root, 'secret.md');
    await Promise.all([
      fs.mkdir(appDir, { recursive: true }),
      fs.mkdir(path.join(proj, 'docs'), { recursive: true }),
    ]);
    await Promise.all([
      fs.writeFile(path.join(proj, 'docs', 'one.md'), '# One\n', 'utf8'),
      fs.writeFile(path.join(proj, 'docs', 'two.md'), '# Two\n', 'utf8'),
      fs.writeFile(path.join(proj, 'notes.txt'), 'plain text', 'utf8'),
      fs.writeFile(outside, '# Secret\n', 'utf8'),
    ]);

    const configPath = path.join(root, 'deck.local.json');
    await fs.writeFile(configPath, JSON.stringify({
      projects: [{
        id: 'p-1',
        name: 'Proj One',
        root: slash(proj),
        documents: ['docs/one.md', 'docs/two.md'],
        trackerRoots: ['docs/plan'],
      }],
      handoffs: [],
    }, null, 2));

    const server = createDeckServer({ configPath, appRoot: appDir });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const post = body => fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const removeOne = await post({
        id: 'p-1',
        mode: 'edit',
        root: proj,
        name: 'Proj Renamed',
        documents: 'docs/two.md',
      });
      assert.equal(removeOne.status, 201);

      let saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.deepEqual(saved.projects[0], {
        id: 'p-1',
        name: 'Proj Renamed',
        root: slash(proj),
        documents: ['docs/two.md'],
        trackerRoots: ['docs/plan'],
      });

      const badTraversal = await post({
        id: 'p-1',
        root: proj,
        documents: '../secret.md',
      });
      assert.equal(badTraversal.status, 400);

      const badExt = await post({
        id: 'p-1',
        root: proj,
        documents: 'notes.txt',
      });
      assert.equal(badExt.status, 400);

      saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.deepEqual(saved.projects[0].documents, ['docs/two.md']);

      const clearAll = await post({
        id: 'p-1',
        mode: 'edit',
        root: proj,
        name: 'Proj Renamed',
        documents: '',
      });
      assert.equal(clearAll.status, 201);

      saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.deepEqual(saved.projects[0].documents, []);
      assert.equal(saved.projects[0].id, 'p-1');
      assert.deepEqual(saved.projects[0].trackerRoots, ['docs/plan']);

      const deckAfterClear = await (await fetch(`${baseUrl}/api/deck`)).json();
      assert.deepEqual(deckAfterClear.projects[0].documents, []);
      assert.deepEqual(deckAfterClear.projects[0].other, []);

      const duplicateAdd = await post({
        root: proj,
        documents: 'docs/one.md',
      });
      assert.equal(duplicateAdd.status, 201);
      const duplicateAddSecond = await post({
        root: proj,
        documents: 'docs/two.md',
      });
      assert.equal(duplicateAddSecond.status, 201);
      saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.deepEqual(saved.projects[0].documents, ['docs/one.md', 'docs/two.md']);

      const editByModeOnly = await post({
        mode: 'edit',
        root: proj,
        documents: 'docs/one.md',
      });
      assert.equal(editByModeOnly.status, 201);
      saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.deepEqual(saved.projects[0].documents, ['docs/one.md']);

      const unknownId = await post({
        id: 'does-not-exist',
        root: proj,
        documents: '',
      });
      assert.equal(unknownId.status, 400);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
