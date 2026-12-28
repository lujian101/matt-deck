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

describe('ticket in-progress overlay through the router', () => {
  it('marks implementation and exploration tickets with a work note and carries them into every later snapshot', async () => {
    const { overlayPath, createRoute } = await makeWorkspace();
    const route = createRoute();
    const configBefore = await fs.readFile(path.join(path.dirname(overlayPath), 'deck.json'), 'utf8');

    const plain = await mark(route, { projectId: 'alpha', path: OPEN });
    assert.equal(plain.status, 200);
    const recorded = JSON.parse(plain.body).inProgress;
    assert.equal(recorded.state, 'in-progress');
    assert.equal(recorded.source, 'manual');
    assert.equal(recorded.note, '');
    assert.match(recorded.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

    const withNote = await mark(route, { projectId: 'alpha', path: RESEARCH, note: '  ZCode 会话 A\n' });
    assert.equal(withNote.status, 200);
    assert.equal(JSON.parse(withNote.body).inProgress.note, 'ZCode 会话 A', 'a note is one trimmed line');

    const deck = await deckOf(route);
    assert.deepEqual(issueOf(deck, 'alpha', OPEN).inProgress, recorded, 'an implementation ticket carries the recorded state');
    assert.equal(issueOf(deck, 'alpha', RESEARCH).inProgress.note, 'ZCode 会话 A', 'an exploration ticket carries the same kind of state');
    assert.equal(issueOf(deck, 'alpha', RESEARCH).kind, 'exploration');
    assert.equal(issueOf(deck, 'alpha', REVIEW).inProgress, undefined);
    assert.ok(!('inProgress' in issueOf(deck, 'alpha', REVIEW)), 'an unmarked ticket has no state field at all');
    assert.ok(!('inProgress' in issueOf(deck, 'beta', OPEN)), 'the same path in another project stays unmarked');

    const stored = await readOverlay(overlayPath);
    assert.equal(stored.version, 1);
    assert.deepEqual(Object.keys(stored.projects), ['alpha']);
    assert.equal(stored.projects.alpha[ticketPathKey(OPEN)].note, '');
    assert.equal(stored.projects.alpha[ticketPathKey(RESEARCH)].note, 'ZCode 会话 A');
    assert.equal(await fs.readFile(path.join(path.dirname(overlayPath), 'deck.json'), 'utf8'), configBefore, 'the registration config is not touched');
  });

  it('keeps the state across a restart, in the data directory and in the browser-mode file alike', async () => {
    const { configPath, overlayPath, createRoute } = await makeWorkspace();
    await mark(createRoute(), { projectId: 'alpha', path: OPEN, note: '重启后还在' });

    // A new router over the same files is a restart of the desktop app.
    assert.equal(issueOf(await deckOf(createRoute()), 'alpha', OPEN).inProgress.note, '重启后还在');

    // Without an explicit path the overlay sits next to the config file.
    const byDefault = createRoute({ ticketOverlayPath: undefined });
    assert.equal(issueOf(await deckOf(byDefault), 'alpha', OPEN).inProgress.note, '重启后还在');

    // Another overlay file is another store: browser mode and a second data
    // directory never see each other's marks.
    const elsewhere = await deckOf(createRoute({ ticketOverlayPath: path.join(path.dirname(configPath), 'deck.local.ticket-overlay.json') }));
    assert.deepEqual(markedTickets(elsewhere), []);
  });

  it('refuses settled, unknown and unregistered targets and records nothing then', async () => {
    const { overlayPath, createRoute } = await makeWorkspace();
    const route = createRoute();
    const refused = [
      [{ projectId: 'alpha', path: '.scratch/feat/issues/03-done.md' }, '已完成或已取消的票据不能标记为开发中'],
      [{ projectId: 'alpha', path: '.scratch/feat/issues/04-cancelled.md' }, '已完成或已取消的票据不能标记为开发中'],
      [{ projectId: 'alpha', path: '.scratch/feat/issues/09-missing.md' }, '该项目中找不到这张票据'],
      [{ projectId: 'gamma', path: OPEN }, '找不到该项目登记'],
      [{ projectId: 'alpha', path: 'D:/elsewhere/01-open.md' }, '缺少票据所属项目标识或项目内相对路径'],
      [{ projectId: 'alpha', path: '../beta/' + OPEN }, '缺少票据所属项目标识或项目内相对路径'],
      [{ projectId: 'alpha', path: '' }, '缺少票据所属项目标识或项目内相对路径'],
      [{ projectId: 'alpha', path: OPEN, note: 42 }, '开发备注必须是字符串'],
      [[], '无效的请求内容'],
    ];
    for (const [body, message] of refused) {
      const result = await mark(route, body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(errorOf(result), message);
    }
    const english = await mark(route, { projectId: 'alpha', path: '.scratch/feat/issues/03-done.md' }, 'en');
    assert.equal(errorOf(english), 'A completed or cancelled ticket cannot be marked in progress');

    assert.deepEqual(markedTickets(await deckOf(route)), []);
    await assert.rejects(fs.access(overlayPath), 'a refused mark leaves no overlay file behind');
  });

  it('keeps the mark while the ticket waits for human acceptance and clears it once the ticket settles', async () => {
    const { projects, overlayPath, createRoute } = await makeWorkspace();
    const alpha = projects[0].root;
    const route = createRoute();
    await mark(route, { projectId: 'alpha', path: OPEN, note: '仍在闭环中' });
    await mark(route, { projectId: 'alpha', path: RESEARCH, note: '调研进行中' });

    await setTicketStatus(alpha, OPEN, 'awaiting-human-acceptance');
    let deck = await deckOf(route);
    assert.equal(issueOf(deck, 'alpha', OPEN).acceptance, true);
    assert.equal(issueOf(deck, 'alpha', OPEN).inProgress.note, '仍在闭环中', 'a ticket waiting for acceptance keeps its mark');

    // A completed ticket loses its record on the snapshot that sees it settled.
    await setTicketStatus(alpha, OPEN, 'resolved');
    deck = await deckOf(route);
    assert.equal(issueOf(deck, 'alpha', OPEN).complete, true);
    assert.ok(!('inProgress' in issueOf(deck, 'alpha', OPEN)));
    assert.deepEqual(Object.keys((await readOverlay(overlayPath)).projects.alpha), [ticketPathKey(RESEARCH)], 'the completed record is gone for good');

    await setTicketStatus(alpha, RESEARCH, 'cancelled');
    assert.deepEqual(markedTickets(await deckOf(route)), []);
    assert.deepEqual((await readOverlay(overlayPath)).projects, {}, 'no history is kept of cleared records');
  });

  it('never raises or clears the unread dot of a ticket', async () => {
    const { createRoute } = await makeWorkspace();
    const route = createRoute();
    const storage = new Map();
    const unread = createTicketUnread({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
    unread.scan((await deckOf(route)).projects);
    await mark(route, { projectId: 'alpha', path: OPEN, note: '红点不受影响' });
    unread.scan((await deckOf(route)).projects);
    assert.equal(unread.has('alpha', OPEN), false, 'marking a ticket does not make it unread');
    await clear(route, { projectId: 'alpha', path: OPEN });
    unread.scan((await deckOf(route)).projects);
    assert.equal(unread.has('alpha', OPEN), false, 'clearing the mark does not make it unread either');
  });

  it('clears a ticket whose file is gone and the records of a project removed from the registration', async () => {
    const { projects, overlayPath, createRoute } = await makeWorkspace();
    const route = createRoute();
    await mark(route, { projectId: 'alpha', path: OPEN });
    await mark(route, { projectId: 'alpha', path: REVIEW });
    await mark(route, { projectId: 'beta', path: OPEN, note: '另一个项目' });

    await fs.rm(path.join(projects[0].root, ...REVIEW.split('/')));
    const deck = await deckOf(route);
    assert.deepEqual(markedTickets(deck).map(line => line.split(' ').slice(0, 2).join(' ')), ['alpha ' + OPEN, 'beta ' + OPEN].sort(), 'only the deleted ticket lost its record');
    assert.equal(issueOf(deck, 'beta', OPEN).inProgress.note, '另一个项目');

    const removed = await route({ method: 'POST', pathname: '/api/remove', contentType: 'application/json', rawBody: JSON.stringify({ kind: 'project', id: 'beta' }) });
    assert.equal(removed.status, 200);
    const afterRemove = await deckOf(route);
    assert.deepEqual(afterRemove.projects.map(project => project.id), ['alpha']);
    assert.deepEqual(Object.keys((await readOverlay(overlayPath)).projects), ['alpha'], 'the removed project leaves no record behind');
  });

  it('keeps every record of a project that cannot be read right now and re-checks it once it is readable', async () => {
    const { base, projects, overlayPath, createRoute } = await makeWorkspace();
    const alpha = projects[0].root;
    const away = alpha + '-away';
    const route = createRoute();
    await mark(route, { projectId: 'alpha', path: OPEN });
    await mark(route, { projectId: 'alpha', path: REVIEW });
    await mark(route, { projectId: 'beta', path: OPEN });

    await fs.rename(alpha, away);
    let deck = await deckOf(route);
    assert.equal(typeof deck.projects.find(project => project.id === 'alpha').error, 'string');
    assert.equal(Object.keys((await readOverlay(overlayPath)).projects.alpha).length, 2, 'an unreachable project keeps its records');

    // The other project is still reconciled while one is away.
    await setTicketStatus(projects[1].root, OPEN, 'resolved');
    await deckOf(route);
    assert.deepEqual(Object.keys((await readOverlay(overlayPath)).projects), ['alpha']);

    await fs.rename(away, alpha);
    assert.equal(Object.keys((await readOverlay(overlayPath)).projects.alpha).length, 2, 'a project that is back keeps its records until its tickets say otherwise');

    // Once readable, the latest ticket state decides.
    await setTicketStatus(alpha, OPEN, 'resolved');
    await deckOf(route);
    assert.deepEqual(Object.keys((await readOverlay(overlayPath)).projects.alpha), [ticketPathKey(REVIEW)]);

    // Removed from the registration while away: gone all the same.
    await fs.rename(alpha, away);
    await route({ method: 'POST', pathname: '/api/remove', contentType: 'application/json', rawBody: JSON.stringify({ kind: 'project', id: 'alpha' }) });
    await deckOf(route);
    assert.deepEqual((await readOverlay(overlayPath)).projects, {});
    await fs.rename(away, alpha);
  });

  it('keeps records below a registered directory link whose target is detached until it is back', async () => {
    const base = await makeTempDir();
    const dataDir = path.join(base, 'data');
    const overlayPath = ticketOverlayPathFor(dataDir);
    const root = path.join(base, 'alpha');
    const store = path.join(base, 'store');
    await writeTree(store, FEATURE_FILES);
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, 'deck.json'), JSON.stringify({ projects: [{ id: 'alpha', name: 'alpha', root, allowedLinks: ['.scratch'] }], handoffs: [] }), 'utf8');
    // The tracker root is a directory link to a workspace that may detach.
    await fs.symlink(path.join(store, '.scratch'), path.join(root, '.scratch'), process.platform === 'win32' ? 'junction' : 'dir');
    const createRoute = () => createRouter({ configPath: path.join(dataDir, 'deck.json'), appRoot: base, defaultProjectsEnv: '', assetRoot: publicRoot, handoffDir: path.join(base, 'handoffs'), ticketOverlayPath: overlayPath });
    const route = createRoute();

    const marked = await mark(route, { projectId: 'alpha', path: OPEN, note: '挂在移动盘上' });
    assert.equal(marked.status, 200, marked.body);
    assert.equal(issueOf(await deckOf(route), 'alpha', OPEN).inProgress.note, '挂在移动盘上');

    await fs.rename(path.join(store, '.scratch'), path.join(store, 'scratch-away'));
    const detached = await deckOf(route);
    assert.equal(detached.projects[0].error, undefined, 'the project itself still reads');
    assert.equal(issueOf(detached, 'alpha', OPEN), undefined, 'the ticket below the detached link is not discovered');
    assert.equal((await readOverlay(overlayPath)).projects.alpha[ticketPathKey(OPEN)].note, '挂在移动盘上', 'a detached target never clears work in progress');

    await fs.rename(path.join(store, 'scratch-away'), path.join(store, '.scratch'));
    assert.equal(issueOf(await deckOf(route), 'alpha', OPEN).inProgress.note, '挂在移动盘上', 'the mark is back with the target');

    // A ticket really deleted below the link is cleared like any other.
    await fs.rm(path.join(store, ...OPEN.split('/')));
    await deckOf(route);
    assert.deepEqual((await readOverlay(overlayPath)).projects, {});
  });

  it('isolates same-named tickets across projects and across specs', async () => {
    const { projects, createRoute } = await makeWorkspace();
    const alpha = projects[0].root;
    await writeTree(alpha, { '.scratch/other/issues/01-open.md': ticketFile('另一规格的同名票', 'ready-for-agent') });
    const route = createRoute();

    await mark(route, { projectId: 'alpha', path: OPEN, note: '只在 feat' });
    const deck = await deckOf(route);
    assert.equal(issueOf(deck, 'alpha', OPEN).inProgress.note, '只在 feat');
    assert.ok(!('inProgress' in issueOf(deck, 'alpha', '.scratch/other/issues/01-open.md')), 'the same file name in another spec stays unmarked');
    assert.ok(!('inProgress' in issueOf(deck, 'beta', OPEN)), 'the same file in another project stays unmarked');

    await clear(route, { projectId: 'alpha', path: OPEN });
    assert.deepEqual(markedTickets(await deckOf(route)), []);
  });

  it('matches a ticket path whatever its letter case on Windows', { skip: process.platform !== 'win32' }, async () => {
    const { base, overlayPath, createRoute } = await makeWorkspace();
    const route = createRoute();
    const marked = await mark(route, { projectId: 'alpha', path: '.SCRATCH/FEAT/ISSUES/01-OPEN.MD', note: '大小写不同' });
    assert.equal(marked.status, 200, marked.body);
    assert.equal(issueOf(await deckOf(route), 'alpha', OPEN).inProgress.note, '大小写不同');
    // A second mark in the stored spelling updates the same record.
    await mark(route, { projectId: 'alpha', path: OPEN, note: '同一张票' });
    assert.deepEqual(Object.keys((await readOverlay(overlayPath)).projects.alpha), [ticketPathKey(OPEN)]);
    assert.equal(issueOf(await deckOf(route), 'alpha', OPEN).inProgress.note, '同一张票');
    await clear(route, { projectId: 'alpha', path: '.scratch\\FEAT\\issues\\01-open.md' });
    assert.deepEqual(markedTickets(await deckOf(route)), []);
  });

  it('folds a note to one trimmed line of bounded length and keeps the earlier note when an update names none', async () => {
    const { createRoute } = await makeWorkspace();
    const route = createRoute();
    const long = '备'.repeat(TICKET_NOTE_MAX_LENGTH - 1) + '😀' + '注'.repeat(40);
    const marked = await mark(route, { projectId: 'alpha', path: OPEN, note: '\t第一行\r\n第二行\t' + long + '\n' });
    const note = JSON.parse(marked.body).inProgress.note;
    assert.equal(note.split(/\r?\n/).length, 1, 'the note is a single line');
    assert.equal(Array.from(note).length, TICKET_NOTE_MAX_LENGTH, 'the note is capped');
    assert.ok(!note.startsWith(' ') && !note.endsWith(' '), 'the note is trimmed');
    assert.ok(Array.from(note).at(-1) !== '\uFFFD', 'capping does not split a character');

    await mark(route, { projectId: 'alpha', path: OPEN });
    assert.equal(issueOf(await deckOf(route), 'alpha', OPEN).inProgress.note, note, 'an update without a note keeps the recorded one');
    await mark(route, { projectId: 'alpha', path: OPEN, note: '   ' });
    assert.equal(issueOf(await deckOf(route), 'alpha', OPEN).inProgress.note, '', 'a blank note clears the note but keeps the mark');
  });

  it('treats a damaged or unrecognised overlay file as empty and keeps browsing', async () => {
    const { overlayPath, createRoute } = await makeWorkspace();
    for (const damaged of ['{ not json', '[]', '{"version":99,"projects":{"alpha":{}}}']) {
      await fs.writeFile(overlayPath, damaged, 'utf8');
      const deck = await deckOf(createRoute());
      assert.deepEqual(markedTickets(deck), [], damaged);
      assert.equal(deck.projects.length, 2, 'browsing is not blocked');
    }
    // A partly malformed file keeps what is usable and drops the rest.
    await fs.writeFile(overlayPath, JSON.stringify({
      version: 1,
      projects: {
        alpha: {
          [OPEN]: { state: 'in-progress', note: '手改文件里的备注', source: 'external', extra: 'ignored' },
          bogus: 'not a record',
          '../outside.md': { state: 'in-progress' },
        },
        beta: null,
      },
    }), 'utf8');
    const deck = await deckOf(createRoute());
    assert.deepEqual(issueOf(deck, 'alpha', OPEN).inProgress, { state: 'in-progress', note: '手改文件里的备注', updatedAt: '', source: 'external' });
    assert.deepEqual(markedTickets(deck).map(line => line.split(' ')[0] + ' ' + line.split(' ')[1]), ['alpha ' + OPEN]);

    // The next real write stores a clean file.
    const route = createRoute();
    await mark(route, { projectId: 'alpha', path: OPEN, note: '界面写入' });
    const stored = await readOverlay(overlayPath);
    assert.deepEqual(Object.keys(stored.projects.alpha), [ticketPathKey(OPEN)]);
    assert.equal(stored.projects.alpha[ticketPathKey(OPEN)].note, '界面写入');
  });

  it('never writes into the registered project while marking, clearing and pruning', async () => {
    const { projects, createRoute } = await makeWorkspace();
    const route = createRoute();
    const before = await Promise.all(projects.map(project => snapshotTree(project.root)));

    await mark(route, { projectId: 'alpha', path: OPEN, note: '零字节变化' });
    await deckOf(route);
    await setTicketStatus(projects[0].root, OPEN, 'resolved');
    await deckOf(route);
    await mark(route, { projectId: 'beta', path: RESEARCH });
    await clear(route, { projectId: 'beta', path: RESEARCH });
    await fs.rm(path.join(projects[1].root, ...RESEARCH.split('/')));
    await deckOf(route);

    const after = await Promise.all(projects.map(project => snapshotTree(project.root)));
    // Only the two deliberate edits differ: everything else keeps its content
    // hash and its mtime.
    const changed = (index) => [...new Set([...Object.keys(before[index]), ...Object.keys(after[index])])]
      .filter(key => JSON.stringify(after[index][key]) !== JSON.stringify(before[index][key]));
    assert.deepEqual(changed(0), [OPEN]);
    assert.deepEqual(changed(1), [RESEARCH]);
    assert.ok(!(RESEARCH in after[1]), 'the deleted ticket is the only file that left the project');
  });

  it('clears idempotently and refuses a malformed clear target', async () => {
    const { createRoute } = await makeWorkspace();
    const route = createRoute();
    await mark(route, { projectId: 'alpha', path: OPEN, note: '待取消' });
    assert.equal((await clear(route, { projectId: 'alpha', path: OPEN })).status, 200);
    assert.deepEqual(markedTickets(await deckOf(route)), []);
    assert.equal((await clear(route, { projectId: 'alpha', path: OPEN })).status, 200, 'clearing an unmarked ticket is fine');
    assert.equal((await clear(route, { projectId: 'gamma', path: OPEN })).status, 200, 'clearing an unregistered project is a no-op');
    for (const body of [{}, { projectId: 'alpha' }, { projectId: 'alpha', path: '/abs.md' }, 'text']) {
      const result = await clear(route, body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(errorOf(result), '缺少票据所属项目标识或项目内相对路径');
    }
  });

  it('serializes concurrent marks and refreshes so no record is lost', async () => {
    const { createRoute } = await makeWorkspace();
    const route = createRoute();
    const files = [OPEN, REVIEW, RESEARCH];
    const results = await Promise.all([
      ...files.map(file => mark(route, { projectId: 'alpha', path: file, note: '并发 ' + file })),
      ...files.map(file => mark(route, { projectId: 'beta', path: file })),
      deckOf(route),
      deckOf(route),
    ]);
    assert.ok(results.filter(result => result && 'status' in result).every(result => result.status === 200), 'no concurrent request is refused');
    const deck = await deckOf(route);
    assert.deepEqual(markedTickets(deck).map(line => line.split(' ').slice(0, 2).join(' ')),
      files.flatMap(file => ['alpha ' + file, 'beta ' + file]).sort());
    // A refresh that overlaps a clear never resurrects the cleared record.
    await Promise.all([clear(route, { projectId: 'beta', path: OPEN }), deckOf(route), deckOf(route)]);
    assert.deepEqual(markedTickets(await deckOf(route)).map(line => line.split(' ').slice(0, 2).join(' ')),
      [...files.map(file => 'alpha ' + file), 'beta ' + REVIEW, 'beta ' + RESEARCH].sort());
  });

  it('refuses to mark a ticket of a project that cannot be read', async () => {
    const { projects, createRoute } = await makeWorkspace();
    const alpha = projects[0].root;
    const away = alpha + '-away';
    const route = createRoute();
    await fs.rename(alpha, away);
    try {
      const result = await mark(route, { projectId: 'alpha', path: OPEN });
      assert.equal(result.status, 400);
      assert.equal(errorOf(result), '当前设备无法访问该项目目录');
    } finally {
      await fs.rename(away, alpha);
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
  it('places the desktop overlay in the data directory and the browser-mode overlay beside the local config', async () => {
    assert.equal(ticketOverlayPathFor('/data'), path.join('/data', 'ticket-overlay.json'));
    const [main, server, ignore, pkg, builder, exporter] = await Promise.all([
      fs.readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8'),
      fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8'),
      fs.readFile(new URL('../.gitignore', import.meta.url), 'utf8'),
      fs.readFile(new URL('../package.json', import.meta.url), 'utf8'),
      fs.readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'),
      fs.readFile(new URL('../scripts/export-public.mjs', import.meta.url), 'utf8'),
    ]);
    assert.match(main, /ticketOverlayPath: ticketOverlayPathFor\(dataDir\)/, 'the desktop router keeps the overlay in its data directory');
    assert.match(server, /ticketOverlayPath: path\.join\(moduleAppRoot, 'deck\.local\.ticket-overlay\.json'\)/, 'browser mode keeps the overlay beside deck.local.json');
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
