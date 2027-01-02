import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRouter } from '../routes.mjs';
import {
  TICKET_NOTE_MAX_LENGTH, clearTicketInProgress, findTicket, normalizeTicketPath, parseTicketOverlay,
  pruneTicketOverlay, sanitizeTicketNote, setTicketInProgress, ticketPathKey, ticketRecord, updateTicketOverlay,
} from '../ticket-overlay.mjs';
import { ticketOverlayPathFor } from '../desktop/store.mjs';
import { getLocale, setLocale, t } from '../public/i18n.mjs';
import { createTicketUnread } from '../public/unread.mjs';

const publicRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const tempDirs = [];
const previousLocale = getLocale();

async function makeTempDir(prefix = 'matt-deck-ticket-overlay-') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, ...relative.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf8');
  }
}

const ticketFile = (title, status, extra = []) => ['# ' + title, '', '**Status:** ' + status, ...extra, ''].join('\n');

// Every project holds the same five tickets under the same relative paths, so
// a mark that leaked across projects or specs shows up at once.
const FEATURE_FILES = {
  '.scratch/feat/spec.md': '# 示例规格\n',
  '.scratch/feat/map.md': '# 示例地图\n',
  '.scratch/feat/issues/01-open.md': ticketFile('待实施票', 'ready-for-agent'),
  '.scratch/feat/issues/02-review.md': ticketFile('待人工验收票', 'awaiting-human-acceptance'),
  '.scratch/feat/issues/03-done.md': ticketFile('已完成票', 'resolved'),
  '.scratch/feat/issues/04-cancelled.md': ticketFile('已取消票', 'cancelled'),
  '.scratch/feat/issues/05-research.md': ticketFile('调研票', 'ready-for-agent', ['**Type:** research']),
};

const OPEN = '.scratch/feat/issues/01-open.md';
const REVIEW = '.scratch/feat/issues/02-review.md';
const RESEARCH = '.scratch/feat/issues/05-research.md';

/**
 * A workspace with two registered projects and a separate data directory that
 * stands in for the desktop data directory. `createRoute` builds a fresh router
 * (a "restart") over the same registration and overlay file.
 */
async function makeWorkspace({ projectIds = ['alpha', 'beta'] } = {}) {
  const base = await makeTempDir();
  const dataDir = path.join(base, 'data');
  const overlayPath = ticketOverlayPathFor(dataDir);
  const projects = [];
  for (const id of projectIds) {
    const root = path.join(base, id);
    await writeTree(root, FEATURE_FILES);
    projects.push({ id, name: id, root });
  }
  const configPath = path.join(dataDir, 'deck.json');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(configPath, JSON.stringify({ projects, handoffs: [] }, null, 2), 'utf8');
  const createRoute = (options = {}) => createRouter({
    configPath,
    appRoot: base,
    skillRoot: path.join(base, 'skills'),
    defaultProjectsEnv: '',
    assetRoot: publicRoot,
    handoffDir: path.join(base, 'handoffs'),
    ticketOverlayPath: overlayPath,
    ...options,
  });
  return { base, dataDir, overlayPath, configPath, projects, createRoute };
}

const deckOf = async route => {
  const result = await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' });
  assert.equal(result.status, 200, 'the deck snapshot loads');
  return JSON.parse(result.body);
};

const issueOf = (deck, projectId, file) => deck.projects
  .find(project => project.id === projectId)
  .features.flatMap(feature => feature.issues)
  .find(issue => issue.path === file);

const markedTickets = deck => deck.projects
  .flatMap(project => project.features.flatMap(feature => feature.issues
    .filter(issue => issue.inProgress)
    .map(issue => project.id + ' ' + issue.path + ' ' + JSON.stringify(issue.inProgress))))
  .sort();

const mark = (route, body, acceptLanguage = 'zh-CN') => route({
  method: 'PUT', pathname: '/api/ticket-in-progress', contentType: 'application/json', rawBody: JSON.stringify(body), acceptLanguage,
});

const clear = (route, body, acceptLanguage = 'zh-CN') => route({
  method: 'POST', pathname: '/api/ticket-in-progress/clear', contentType: 'application/json', rawBody: JSON.stringify(body), acceptLanguage,
});

const errorOf = result => JSON.parse(result.body).error;

const readOverlay = async filePath => JSON.parse(await fs.readFile(filePath, 'utf8'));

async function setTicketStatus(root, file, status) {
  const target = path.join(root, ...file.split('/'));
  const content = await fs.readFile(target, 'utf8');
  await fs.writeFile(target, content.replace(/^\*\*Status:\*\* .*$/m, '**Status:** ' + status), 'utf8');
}

// Content hash and mtime of every file below a directory: proof that nothing
// in the project moved while the overlay was written.
async function snapshotTree(root) {
  const out = {};
  async function walk(dir, relative) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      const key = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await walk(absolute, key);
      else out[key] = [(await fs.stat(absolute)).mtimeMs, createHash('sha256').update(await fs.readFile(absolute)).digest('hex')];
    }
  }
  await walk(root, '');
  return out;
}

beforeEach(() => { setLocale('zh-CN'); });

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('ticket overlay retirement through the router', () => {
  it('never reads, writes or cleans legacy ticket-overlay.json and returns 404 for retired work-state routes', async () => {
    const { configPath, overlayPath, createRoute, projects } = await makeWorkspace();
    const userOverlaysDir = path.join(path.dirname(configPath), 'user-overlays');
    const legacy = JSON.stringify({
      version: 1,
      projects: {
        alpha: { [ticketPathKey(OPEN)]: { state: 'in-progress', note: '保留历史' } },
        removed: { 'gone.md': { state: 'in-progress', note: '不得清理' } },
      },
    });
    await fs.writeFile(overlayPath, legacy, 'utf8');
    const before = await Promise.all(projects.map(project => snapshotTree(project.root)));

    const route = createRoute({ userOverlaysDir });
    const deck = await deckOf(route);
    assert.equal(deck.workStates, undefined);
    assert.deepEqual(issueOf(deck, 'alpha', OPEN).inProgress, undefined);
    assert.deepEqual(issueOf(deck, 'alpha', OPEN).overlays, undefined);
    assert.deepEqual(deck.projects.find(p => p.id === 'alpha').overlayLayers, []);
    assert.equal(await fs.readFile(overlayPath, 'utf8'), legacy, 'legacy overlay file stays byte-identical');
    await assert.rejects(fs.access(userOverlaysDir), 'missing user overlay dir is never created');

    for (const call of [
      () => mark(route, { projectId: 'alpha', path: OPEN }),
      () => clear(route, { projectId: 'alpha', path: OPEN }),
      () => route({ method: 'PUT', pathname: '/api/work-states', contentType: 'application/json', rawBody: JSON.stringify({ workStates: [{ id: 'x', label: 'X' }] }) }),
    ]) {
      const res = await call();
      assert.equal(res.status, 404);
    }

    const after = await Promise.all(projects.map(project => snapshotTree(project.root)));
    assert.deepEqual(after, before, 'project files stay untouched');
  });

  it('keeps browsing unaffected when a legacy overlay file is malformed', async () => {
    const { configPath, overlayPath, createRoute } = await makeWorkspace();
    const userOverlaysDir = path.join(path.dirname(configPath), 'user-overlays');
    for (const damaged of ['{ not json', '[]', '{"version":99,"projects":{"alpha":{}}}']) {
      await fs.writeFile(overlayPath, damaged, 'utf8');
      const deck = await deckOf(createRoute({ userOverlaysDir }));
      assert.equal(deck.projects.length, 2, 'browsing is not blocked');
      assert.equal(await fs.readFile(overlayPath, 'utf8'), damaged, 'damaged legacy file is left untouched');
    }
  });
});

describe('overlay helpers', () => {
  it('normalizes ticket paths like the catalog addresses them', () => {
    assert.equal(normalizeTicketPath('.\\scratch\\feat\\issues\\01.md'), 'scratch/feat/issues/01.md');
    assert.equal(normalizeTicketPath('./.scratch/feat/issues/01.md'), '.scratch/feat/issues/01.md');
    assert.equal(normalizeTicketPath('.scratch/feat/../feat/issues/01.md'), '.scratch/feat/issues/01.md');
    assert.equal(normalizeTicketPath('  .scratch/feat/issues/01.md  '), '.scratch/feat/issues/01.md');
    for (const raw of ['', '   ', '/abs.md', 'C:/abs.md', '..', '../x.md', '.scratch/../../x.md', null, undefined]) {
      assert.equal(normalizeTicketPath(raw), null, String(raw));
    }
  });

  it('sanitizes notes to one line', () => {
    assert.equal(sanitizeTicketNote('a\r\nb\tc'), 'a b c');
    assert.equal(sanitizeTicketNote('  x  '), 'x');
    assert.equal(sanitizeTicketNote('n'.repeat(TICKET_NOTE_MAX_LENGTH + 5)).length, TICKET_NOTE_MAX_LENGTH);
    assert.equal(sanitizeTicketNote(7), null);
  });

  it('parses, sets, keeps and clears records without touching other projects', () => {
    assert.deepEqual(parseTicketOverlay('nope'), { version: 1, projects: {} });
    assert.deepEqual(parseTicketOverlay('{"version":1}'), { version: 1, projects: {} });
    let store = parseTicketOverlay('{}');
    store = setTicketInProgress(store, { projectId: 'a', path: OPEN, note: '一', now: () => '2026-12-26T00:00:00.000Z' });
    store = setTicketInProgress(store, { projectId: 'b', path: OPEN, note: '二', now: () => '2026-12-26T00:00:00.000Z' });
    store = setTicketInProgress(store, { projectId: 'a', path: OPEN, now: () => '2026-12-27T00:00:00.000Z' });
    assert.equal(store.projects.a[ticketPathKey(OPEN)].note, '一', 'an update that names no note keeps it');
    assert.equal(store.projects.a[ticketPathKey(OPEN)].updatedAt, '2026-12-27T00:00:00.000Z');
    assert.equal(store.projects.b[ticketPathKey(OPEN)].note, '二');
    store = clearTicketInProgress(store, { projectId: 'a', path: OPEN });
    assert.deepEqual(Object.keys(store.projects), ['b'], 'an emptied project leaves the store');
    assert.equal(clearTicketInProgress(store, { projectId: 'a', path: OPEN }), store, 'clearing an unknown record returns the store unchanged');
    assert.equal(findTicket({ features: [{ issues: [{ path: OPEN }] }] }, './' + OPEN)?.path, OPEN);
    assert.equal(findTicket({ features: [{ issues: [{ path: OPEN }] }] }, '.scratch/feat/issues/02.md'), null);
    assert.equal(findTicket({ features: [{ issues: [{ path: OPEN }] }] }, '/abs.md'), null);
    // A project id or path that spells an inherited member name reads nothing.
    assert.equal(ticketRecord(store, { projectId: 'toString', path: OPEN }), undefined);
    assert.equal(ticketRecord(store, { projectId: 'b', path: '__proto__' }), undefined);
    assert.equal(ticketRecord(store, { projectId: 'b', path: OPEN }), store.projects.b[ticketPathKey(OPEN)]);
    const hostile = parseTicketOverlay('{"version":1,"projects":{"__proto__":{"x":{"state":"in-progress"}},"constructor":{"y":"z"}}}');
    assert.deepEqual(hostile, { version: 1, projects: {} });
    assert.equal(Object.getPrototypeOf(hostile.projects), Object.prototype);
  });

  it('prunes by registration, settled state and presence, and keeps unreadable projects', async () => {
    const open = { path: OPEN, complete: false, cancelled: false };
    const done = { path: REVIEW, complete: true, cancelled: false };
    const registrations = [{ id: 'a', root: '/p/a' }, { id: 'away', root: '/p/away' }];
    const projects = [
      { id: 'a', features: [{ issues: [open, done] }] },
      { id: 'away', features: [], error: '当前设备无法访问该项目目录' },
    ];
    const store = {
      version: 1,
      projects: {
        a: { [ticketPathKey(OPEN)]: { state: 'in-progress', path: OPEN }, [ticketPathKey(REVIEW)]: { state: 'in-progress', path: REVIEW }, [ticketPathKey('.scratch/feat/issues/09-gone.md')]: { state: 'in-progress', path: '.scratch/feat/issues/09-gone.md' } },
        away: { [ticketPathKey(OPEN)]: { state: 'in-progress', path: OPEN } },
        ghost: { [ticketPathKey(OPEN)]: { state: 'in-progress', path: OPEN } },
      },
    };
    const next = await pruneTicketOverlay(store, { registrations, projects });
    assert.deepEqual(Object.keys(next.projects), ['a', 'away']);
    assert.deepEqual(Object.keys(next.projects.a), [ticketPathKey(OPEN)], 'settled and missing tickets are cleared');
    assert.deepEqual(next.projects.away, store.projects.away, 'an unreadable project keeps every record');
    assert.equal(await pruneTicketOverlay(next, { registrations, projects }), next, 'a reconciled store is returned as it is');

    // A ticket this scan could not read although its file is still on disk (a
    // sync client or an editor holding it) keeps its record; a file that is
    // really gone loses it.
    const unreadable = { ...store, projects: { a: { [ticketPathKey('.scratch/feat/issues/06-locked.md')]: { state: 'in-progress', path: '.scratch/feat/issues/06-locked.md' } } } };
    assert.equal(await pruneTicketOverlay(unreadable, { registrations, projects, isPresent: async () => true }), unreadable);
    assert.deepEqual((await pruneTicketOverlay(unreadable, { registrations, projects, isPresent: async () => false })).projects, {});
  });

  it('writes the overlay file atomically through update cycles', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'nested', 'ticket-overlay.json');
    const first = await updateTicketOverlay(filePath, store => setTicketInProgress(store, { projectId: 'a', path: OPEN, note: '写盘' }));
    assert.deepEqual((await readOverlay(filePath)).projects, first.projects);
    const unchanged = await updateTicketOverlay(filePath, store => store);
    assert.equal(unchanged.projects.a[ticketPathKey(OPEN)].note, '写盘');
    assert.deepEqual((await fs.readdir(path.dirname(filePath))), ['ticket-overlay.json'], 'no temp file is left behind');
    await assert.rejects(updateTicketOverlay(filePath, () => { throw new Error('boom'); }), /boom/);
    const after = await updateTicketOverlay(filePath, store => store);
    assert.equal(after.projects.a[ticketPathKey(OPEN)].note, '写盘', 'a failed cycle does not poison the queue');
  });
});

describe('overlay file locations and linkage', () => {
  it('retires automatic overlay file wiring from desktop main and browser server while keeping pure module packaged for migration', async () => {
    assert.equal(ticketOverlayPathFor('/data'), path.join('/data', 'ticket-overlay.json'));
    const [main, server, ignore, pkg, builder, exporter] = await Promise.all([
      fs.readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8'),
      fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8'),
      fs.readFile(new URL('../.gitignore', import.meta.url), 'utf8'),
      fs.readFile(new URL('../package.json', import.meta.url), 'utf8'),
      fs.readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'),
      fs.readFile(new URL('../scripts/export-public.mjs', import.meta.url), 'utf8'),
    ]);
    assert.doesNotMatch(main, /ticketOverlayPath:/, 'desktop main no longer reads or writes the legacy overlay file');
    assert.doesNotMatch(server, /ticketOverlayPath:/, 'browser server no longer reads or writes the legacy overlay file');
    assert.match(main, /userOverlaysDir/, 'desktop main passes userOverlaysDir');
    assert.match(ignore, /^deck\.local\.ticket-overlay\.json$/m);
    assert.match(ignore, /^deck\.local\.ticket-overlay\.json\.\*\.tmp$/m);
    assert.match(JSON.parse(pkg).scripts.check, /node --check ticket-overlay\.mjs/);
    assert.match(builder, /^ {2}- ticket-overlay\.mjs$/m);
    assert.match(exporter, /^ {2}'ticket-overlay\.mjs',$/m);
  });

  it('names the refusal reasons in both languages', () => {
    for (const key of ['ticketTargetRequired', 'ticketNoteInvalid', 'ticketNotFound', 'ticketSettled']) {
      assert.notEqual(t('backend.errors.' + key, undefined, 'en'), 'backend.errors.' + key);
      assert.notEqual(t('backend.errors.' + key, undefined, 'zh-CN'), 'backend.errors.' + key);
    }
  });
});
