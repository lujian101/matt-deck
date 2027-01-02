import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { helpText, registryCandidates, resolveCliLocale, runQuery, resolveRegistryPath, resolveByName, resolvePackagedDataDir } from '../query.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../query.mjs', import.meta.url));

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

const tempDirs = [];
const FIXED_NOW = '2026-12-09T12:00:00.000Z';

async function makeTempDir(prefix = 'matt-deck-query-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

function ticket({ id, title, status, blockedBy = '无', extra = '' }) {
  return `# ${id} — ${title}

**What to build:** ${title}。

**Blocked by:** ${blockedBy}

**Status:** ${status}
${extra}`;
}

// One spec with a representative spread: actionable, waiting on a known
// prerequisite, waiting on a missing one, ready-for-human, claimed, done.
const featureFiles = {
  '.scratch/feat/spec.md': `# 样例规格

**Status:** accepted
`,
  '.scratch/feat/issues/01-ready.md': ticket({ id: '1', title: '可开工的第一票', status: 'ready-for-agent' }),
  '.scratch/feat/issues/02-follow-up.md': ticket({ id: '2', title: '跟随第一票', status: 'ready-for-agent', blockedBy: '可开工的第一票（01）' }),
  '.scratch/feat/issues/03-missing-dep.md': ticket({ id: '3', title: '前置缺失的票', status: 'ready-for-agent', blockedBy: '未记录的旧票（99）' }),
  '.scratch/feat/issues/04-human.md': ticket({ id: '4', title: '待人工的票', status: 'ready-for-human' }),
  '.scratch/feat/issues/05-claimed.md': ticket({ id: '5', title: '已领取的票', status: 'in-progress' }),
  '.scratch/feat/issues/06-done.md': ticket({ id: '6', title: '已完成的票', status: 'resolved' }),
};

async function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf8');
  }
}

async function makeRegistry({ projects } = {}) {
  const root = await makeTempDir();
  const project = path.join(root, 'sample');
  await writeTree(project, featureFiles);
  const registryProjects = projects ?? [{ id: 'lib', name: '借阅系统', root: project }];
  await fs.writeFile(path.join(root, 'deck.local.json'), JSON.stringify({ projects: registryProjects, handoffs: [] }, null, 2), 'utf8');
  const env = { LANG: 'zh_CN.UTF-8' };
  return { root, project, env, run: argv => runQuery(argv, { repoRoot: root, env, now: () => FIXED_NOW }) };
}

test.afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('resolveRegistryPath honours override, dev data dir and browser fallback in order', async () => {
  const root = await makeTempDir();
  const env = {};
  // Nothing anywhere: read failure, not a silent default.
  await assert.rejects(() => resolveRegistryPath({ repoRoot: root, env }), /未找到项目登记/);
  // Browser-mode fallback at the repo root.
  const local = path.join(root, 'deck.local.json');
  await fs.writeFile(local, '{"projects":[]}', 'utf8');
  assert.equal(await resolveRegistryPath({ repoRoot: root, env }), local);
  // Dev desktop data dir wins over the browser file.
  await fs.mkdir(path.join(root, '.desktop-data'), { recursive: true });
  const devDeck = path.join(root, '.desktop-data', 'deck.json');
  await fs.writeFile(devDeck, '{"projects":[]}', 'utf8');
  assert.equal(await resolveRegistryPath({ repoRoot: root, env }), devDeck);
  // Explicit override wins over everything; a missing override is a read failure.
  const overrideDir = await makeTempDir();
  env.MATT_DECK_DATA_DIR = overrideDir;
  await assert.rejects(() => resolveRegistryPath({ repoRoot: root, env }), /登记目录不存在/);
  const overrideDeck = path.join(overrideDir, 'deck.json');
  await fs.writeFile(overrideDeck, '{"projects":[]}', 'utf8');
  assert.equal(await resolveRegistryPath({ repoRoot: root, env }), overrideDeck);
});

test('registryCandidates probes the standard per-platform user data dir between the dev dir and the browser file', () => {
  const normalize = value => value.replaceAll('\\', '/');
  const files = options => registryCandidates({ repoRoot: '/repo', ...options }).map(candidate => normalize(candidate.file));
  const dev = '/repo/.desktop-data/deck.json';
  const browser = '/repo/deck.local.json';

  assert.deepEqual(files({ platform: 'win32', env: { APPDATA: 'C:/Users/dev/AppData/Roaming' } }), [
    dev, 'C:/Users/dev/AppData/Roaming/matt-deck/deck.json', browser,
  ]);
  assert.deepEqual(files({ platform: 'darwin', env: { HOME: '/Users/dev' } }), [
    dev, '/Users/dev/Library/Application Support/matt-deck/deck.json', browser,
  ]);
  assert.deepEqual(files({ platform: 'linux', env: { HOME: '/home/dev', XDG_CONFIG_HOME: '/home/dev/.config/xdg' } }), [
    dev, '/home/dev/.config/xdg/matt-deck/deck.json', browser,
  ]);
  assert.deepEqual(files({ platform: 'linux', env: { HOME: '/home/dev' } }), [
    dev, '/home/dev/.config/matt-deck/deck.json', browser,
  ], 'without XDG_CONFIG_HOME the XDG default ~/.config applies');
  assert.deepEqual(files({ platform: 'linux', env: { HOME: '/home/dev', XDG_CONFIG_HOME: 'relative/config' } }), [
    dev, '/home/dev/.config/matt-deck/deck.json', browser,
  ], 'a relative XDG_CONFIG_HOME is ignored as the XDG spec requires');
  assert.deepEqual(files({ platform: 'darwin', env: {} }), [dev, browser], 'a missing HOME skips the user data dir instead of guessing');
  assert.deepEqual(files({ platform: 'win32', env: {} }), [dev, browser]);
  assert.equal(resolvePackagedDataDir({ platform: 'freebsd', env: { HOME: '/home/dev', APPDATA: 'C:/Roaming' } }), '', 'unknown platforms guess nothing');

  const [override, ...rest] = registryCandidates({ repoRoot: '/repo', platform: 'linux', env: { MATT_DECK_DATA_DIR: '/data', HOME: '/home/dev' } });
  assert.equal(override.required, true, 'an explicit override must exist');
  assert.equal(normalize(override.file).endsWith('/data/deck.json'), true);
  assert.equal(rest.every(candidate => candidate.required === false), true);
});

test('resolveRegistryPath finds the packaged registration on each platform through the injected platform and env', async () => {
  const root = await makeTempDir();
  const userDir = await makeTempDir();
  const writeDeck = async dir => {
    await fs.mkdir(path.join(dir, 'matt-deck'), { recursive: true });
    const file = path.join(dir, 'matt-deck', 'deck.json');
    await fs.writeFile(file, '{"projects":[]}', 'utf8');
    return file;
  };
  // No platform env at all: nothing is found anywhere.
  await assert.rejects(() => resolveRegistryPath({ repoRoot: root, platform: 'linux', env: {} }), /未找到项目登记/);

  const roaming = await writeDeck(userDir);
  assert.equal(await resolveRegistryPath({ repoRoot: root, platform: 'win32', env: { APPDATA: userDir } }), roaming);

  const applicationSupport = await writeDeck(path.join(userDir, 'Library', 'Application Support'));
  assert.equal(await resolveRegistryPath({ repoRoot: root, platform: 'darwin', env: { HOME: userDir } }), applicationSupport);

  const xdg = await makeTempDir();
  const xdgDeck = await writeDeck(xdg);
  assert.equal(await resolveRegistryPath({ repoRoot: root, platform: 'linux', env: { HOME: userDir, XDG_CONFIG_HOME: xdg } }), xdgDeck);
  const dotConfig = await writeDeck(path.join(userDir, '.config'));
  assert.equal(await resolveRegistryPath({ repoRoot: root, platform: 'linux', env: { HOME: userDir } }), dotConfig);

  // The repo-local development data dir still outranks the packaged location.
  await fs.mkdir(path.join(root, '.desktop-data'), { recursive: true });
  const devDeck = path.join(root, '.desktop-data', 'deck.json');
  await fs.writeFile(devDeck, '{"projects":[]}', 'utf8');
  assert.equal(await resolveRegistryPath({ repoRoot: root, platform: 'linux', env: { HOME: userDir } }), devDeck);
});

test('resolveByName matches id first, then exact name, then unique partial, and reports ambiguity', () => {
  const entries = [
    { id: 'a', name: '借阅系统' },
    { id: 'b', name: '借阅系统' },
    { id: 'c', name: '预约模块' },
  ];
  assert.deepEqual(resolveByName(entries, 'c', { idOf: e => e.id, nameOf: e => e.name }).item.id, 'c');
  assert.equal(resolveByName(entries, 'C', { idOf: e => e.id, nameOf: e => e.name }).item.id, 'c');
  assert.equal(resolveByName(entries, '预约', { idOf: e => e.id, nameOf: e => e.name }).item.id, 'c');
  const ambiguous = resolveByName(entries, '借阅系统', { idOf: e => e.id, nameOf: e => e.name });
  assert.equal(ambiguous.ambiguous.length, 2);
  assert.equal(resolveByName(entries, '不存在', { idOf: e => e.id, nameOf: e => e.name }).missing, true);
});

test('projects lists registered projects with spec ids and display names', async () => {
  const { run } = await makeRegistry();
  const result = await run(['projects']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.queriedAt, FIXED_NOW);
  assert.equal(result.data.projects.length, 1);
  const project = result.data.projects[0];
  assert.equal(project.id, 'lib');
  assert.equal(project.name, '借阅系统');
  assert.deepEqual(project.specs, [{ id: '.scratch/feat', name: '样例规格', tickets: 6 }]);
});

test('projects reports an unreadable project root alongside readable ones', async () => {
  const root = await makeTempDir();
  const project = path.join(root, 'sample');
  await writeTree(project, featureFiles);
  const missing = path.join(root, 'gone');
  await fs.writeFile(path.join(root, 'deck.local.json'), JSON.stringify({
    projects: [
      { id: 'lib', name: '借阅系统', root: project },
      { id: 'lost', name: '失联项目', root: missing },
    ],
    handoffs: [],
  }, null, 2), 'utf8');
  const result = await runQuery(['projects'], { repoRoot: root, env: {}, locale: 'zh-CN', now: () => FIXED_NOW });
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.projects[0].specs.length, 1);
  assert.match(result.data.projects[1].error, /无法访问|读取/);
});

test('tickets requires --project and rejects unknown flags with a usage error', async () => {
  const { run } = await makeRegistry();
  const missing = await run(['tickets']);
  assert.equal(missing.exitCode, 4);
  assert.equal(missing.error.code, 'usage');
  const badType = await run(['tickets', '--project', 'lib', '--type', 'nonsense']);
  assert.equal(badType.exitCode, 4);
  assert.match(badType.error.message, /无法识别的 --type/);
  const badAction = await run(['tickets', '--project', 'lib', '--action', 'nonsense']);
  assert.equal(badAction.exitCode, 4);
  assert.match(badAction.error.message, /无法识别的 --action/);
  // A flag left without its value is a usage error, not a lookup failure.
  const dangling = await run(['tickets', '--project', 'lib', '--spec']);
  assert.equal(dangling.exitCode, 4);
  assert.equal(dangling.error.code, 'usage');
  assert.match(dangling.error.message, /--spec 缺少值/);
});

test('tickets lists every ticket with unique ref, current action, reason and query time', async () => {
  const { run } = await makeRegistry();
  const result = await run(['tickets', '--project', 'lib']);
  assert.equal(result.exitCode, 0);
  const { data } = result;
  assert.equal(data.project.name, '借阅系统');
  assert.equal(data.count, 6);
  assert.equal(data.queriedAt, FIXED_NOW);
  const byId = Object.fromEntries(data.tickets.map(ticket => [ticket.id, ticket]));
  assert.equal(byId['1'].ref, 'lib:.scratch/feat#1');
  assert.deepEqual(byId['1'].action, { id: 'actionable', label: '可开工' });
  assert.deepEqual(byId['1'].reasons, ['前置均已满足，可直接开工']);
  assert.equal(byId['2'].action.id, 'waiting');
  assert.match(byId['2'].reasons[0], /#1「可开工的第一票」/);
  assert.match(byId['2'].reasons[0], /可开工/);
  assert.equal(byId['3'].action.id, 'checking');
  assert.match(byId['3'].reasons[0], /#99 未找到/);
  assert.equal(byId['4'].action.id, 'awaiting-human');
  assert.equal(byId['5'].action.id, 'claimed');
  assert.equal(byId['6'].action.id, 'done');
  // Every ticket carries its spec and project so同名票 are distinguishable.
  assert.equal(byId['1'].spec.id, '.scratch/feat');
  assert.equal(byId['1'].project.id, 'lib');
  assert.equal(byId['1'].path, '.scratch/feat/issues/01-ready.md');
});

test('claimed, done, human-waiting and dependency-checking tickets never enter the actionable list', async () => {
  const { run } = await makeRegistry();
  const result = await run(['tickets', '--project', 'lib', '--action', 'actionable']);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.data.tickets.map(t => t.id), ['1']);
});

test('recorded open tickets query as awaiting-review and leave the actionable filter', async () => {
  const root = await makeRecordedProject();
  const { run } = await makeRegistry({ projects: [{ id: 'lib', name: '借阅系统', root }] });
  const recorded = await run(['tickets', '--project', 'lib', '--action', 'awaiting-review']);
  assert.equal(recorded.exitCode, 0);
  assert.equal(recorded.data.count, 1);
  assert.deepEqual(recorded.data.tickets[0].action, { id: 'awaiting-review', label: '状态待核对' });
  assert.match(recorded.data.tickets[0].reasons[0], /实施或验收记录/);
  const actionable = await run(['tickets', '--project', 'lib', '--action', 'actionable']);
  assert.equal(actionable.exitCode, 0);
  assert.deepEqual(actionable.data.tickets, []);
});

async function makeRecordedProject() {
  const root = await makeTempDir();
  await writeTree(root, {
    '.scratch/feat/spec.md': '# 样例规格\n\n**Status:** accepted\n',
    '.scratch/feat/issues/01-recorded.md': ticket({
      id: '1',
      title: '已实施待回写',
      status: 'open',
      extra: '\n## 实施与验收记录\n\n2026-12-31 提交 abc123，验证通过。\n',
    }),
  });
  return root;
}

test('filters narrow by spec, type and action; no match is a successful empty result', async () => {
  const { run } = await makeRegistry();
  const bySpec = await run(['tickets', '--project', 'lib', '--spec', '样例规格', '--action', 'actionable']);
  assert.equal(bySpec.exitCode, 0);
  assert.equal(bySpec.data.spec.id, '.scratch/feat');
  assert.deepEqual(bySpec.data.tickets.map(t => t.id), ['1']);

  const byType = await run(['tickets', '--project', 'lib', '--type', 'implementation']);
  assert.equal(byType.data.count, 6);

  const noMatch = await run(['tickets', '--project', 'lib', '--action', 'actionable', '--type', 'research']);
  assert.equal(noMatch.exitCode, 0);
  assert.deepEqual(noMatch.data.tickets, []);
  assert.equal(noMatch.data.count, 0);

  // Waiting and checking read as the same categories the overview entries show.
  const waiting = await run(['tickets', '--project', 'lib', '--action', 'waiting']);
  assert.deepEqual(waiting.data.tickets.map(t => t.id), ['2']);
  assert.match(waiting.data.tickets[0].reasons[0], /#1「可开工的第一票」/);
  const checking = await run(['tickets', '--project', 'lib', '--action', 'checking']);
  assert.deepEqual(checking.data.tickets.map(t => t.id), ['3']);
  assert.match(checking.data.tickets[0].reasons[0], /#99 未找到/);
});

test('missing projects and specs read as distinct not-found errors with a failing exit', async () => {
  const { run } = await makeRegistry();
  const project = await run(['tickets', '--project', '不存在']);
  assert.equal(project.exitCode, 2);
  assert.equal(project.error.code, 'project-not-found');
  const spec = await run(['tickets', '--project', 'lib', '--spec', '不存在']);
  assert.equal(spec.exitCode, 2);
  assert.equal(spec.error.code, 'spec-not-found');
});

test('ambiguous display names return candidates with a dedicated exit status', async () => {
  const { root, project, env } = await makeRegistry();
  const registry = {
    projects: [
      { id: 'lib', name: '借阅系统', root: project },
      { id: 'lib2', name: '借阅系统', root: project },
    ],
    handoffs: [],
  };
  await fs.writeFile(path.join(root, 'deck.local.json'), JSON.stringify(registry, null, 2), 'utf8');
  const result = await runQuery(['tickets', '--project', '借阅系统'], { repoRoot: root, env, now: () => FIXED_NOW });
  assert.equal(result.exitCode, 3);
  assert.equal(result.error.code, 'ambiguous-project');
  assert.deepEqual(result.error.candidates.map(item => item.id).sort(), ['lib', 'lib2']);
  // An id stays unique even when the display name collides.
  const byId = await runQuery(['tickets', '--project', 'lib2', '--action', 'actionable'], { repoRoot: root, env, now: () => FIXED_NOW });
  assert.equal(byId.exitCode, 0);
  assert.equal(byId.data.tickets.length, 1);
});

test('an unreadable project root is a read failure, distinct from not-found', async () => {
  const root = await makeTempDir();
  const missing = path.join(root, 'gone');
  await fs.writeFile(path.join(root, 'deck.local.json'), JSON.stringify({ projects: [{ id: 'lost', name: '失联项目', root: missing }], handoffs: [] }, null, 2), 'utf8');
  const result = await runQuery(['tickets', '--project', 'lost'], { repoRoot: root, env: {}, locale: 'zh-CN', now: () => FIXED_NOW });
  assert.equal(result.exitCode, 1);
  assert.equal(result.error.code, 'read-failed');
});

test('human-action filters and the recorded requirement travel with the ticket', async () => {
  const root = await makeTempDir();
  const project = path.join(root, 'sample');
  await writeTree(project, {
    '.scratch/feat/spec.md': '# 样例规格\n\n**Status:** accepted\n',
    '.scratch/feat/issues/01-decision.md': [
      '# 01 — 等待拍板的票',
      '',
      '**What to build:** 定渠道。',
      '',
      '**Blocked by:** 无',
      '',
      '**Status:** ready-for-agent',
      '',
      '## 待拍板',
      '',
      '由维护者决定首发渠道。',
    ].join('\n'),
    '.scratch/feat/issues/02-human.md': [
      '# 02 — 待人工的票',
      '',
      '**What to build:** 人工执行。',
      '',
      '**Blocked by:** 无',
      '',
      '**Status:** ready-for-human',
    ].join('\n'),
  });
  await fs.writeFile(path.join(root, 'deck.local.json'), JSON.stringify({ projects: [{ id: 'lib', name: '借阅系统', root: project }], handoffs: [] }, null, 2), 'utf8');
  const run = argv => runQuery(argv, { repoRoot: root, env: {}, locale: 'zh-CN', now: () => FIXED_NOW });

  const decision = await run(['tickets', '--project', 'lib', '--action', 'awaiting-decision']);
  assert.deepEqual(decision.data.tickets.map(t => t.id), ['1']);
  assert.equal(decision.data.tickets[0].request, '由维护者决定首发渠道。', 'the recorded decision requirement travels with the ticket');

  const human = await run(['tickets', '--project', 'lib', '--action', 'awaiting-human']);
  assert.deepEqual(human.data.tickets.map(t => t.id), ['2']);
  assert.equal(human.data.tickets[0].request, '', 'a record naming no requirement reads as empty, not missing');

  // Human-waiting tickets stay out of the actionable list while their records say so.
  const actionable = await run(['tickets', '--project', 'lib', '--action', 'actionable']);
  assert.equal(actionable.data.count, 0);
});

test('ticket --ref returns the full handoff context for one ticket', async () => {
  const { run } = await makeRegistry();
  const list = await run(['tickets', '--project', 'lib', '--action', 'waiting']);
  const ref = list.data.tickets[0].ref;
  assert.equal(ref, 'lib:.scratch/feat#2');
  const detail = await run(['ticket', '--ref', ref]);
  assert.equal(detail.exitCode, 0);
  const { ticket } = detail.data;
  assert.equal(detail.data.ref, ref);
  assert.equal(ticket.project.id, 'lib');
  assert.equal(ticket.spec.id, '.scratch/feat');
  assert.equal(ticket.status, 'ready-for-agent');
  assert.deepEqual(ticket.action, { id: 'waiting', label: '等前置' });
  assert.match(ticket.reasons[0], /#1「可开工的第一票」/);
  assert.deepEqual(ticket.blockers.map(b => [b.id, b.name, b.action.label]), [['1', '可开工的第一票', '可开工']]);
  assert.equal(ticket.source.path, '.scratch/feat/issues/02-follow-up.md');
  assert.ok(ticket.source.absolute.endsWith('/.scratch/feat/issues/02-follow-up.md'), 'the source file location is absolute');
  assert.equal(ticket.criteria.missing, true, 'a ticket without acceptance criteria flags the missing basis');
});

test('ticket queries expose planned human acceptance without exposing the source revision', async () => {
  const { project, run } = await makeRegistry();
  const target = path.join(project, '.scratch/feat/issues/01-ready.md');
  await fs.appendFile(target, '\n**需人工验收:** 核对实际界面\n\n## 验收标准\n- [ ] 界面正确\n', 'utf8');
  const list = await run(['tickets', '--project', 'lib', '--action', 'actionable']);
  const item = list.data.tickets.find(ticket => ticket.id === '1');
  assert.equal(item.requiresHumanAcceptance, true);
  assert.equal(item.request, '');
  assert.equal('sourceRevision' in item, false);
  const detail = await run(['ticket', '--ref', item.ref]);
  assert.equal(detail.data.ticket.requiresHumanAcceptance, true);
  assert.equal('sourceRevision' in detail.data.ticket, false);
});

test('ticket --ref distinguishes same-number tickets across specs and reports missing targets', async () => {
  const root = await makeTempDir();
  const project = path.join(root, 'sample');
  await writeTree(project, {
    '.scratch/one/spec.md': '# 规格一\n\n**Status:** accepted\n',
    '.scratch/one/issues/01-same.md': '# 01 — 同名票甲\n\n**What to build:** 甲。\n\n**Blocked by:** 无\n\n**Status:** ready-for-agent\n\n## 验收标准\n\n- [ ] 甲的验收\n',
    '.scratch/two/spec.md': '# 规格二\n\n**Status:** accepted\n',
    '.scratch/two/issues/01-same.md': '# 01 — 同名票乙\n\n**What to build:** 乙。\n\n**Blocked by:** 无\n\n**Status:** ready-for-agent\n',
  });
  await fs.writeFile(path.join(root, 'deck.local.json'), JSON.stringify({ projects: [{ id: 'lib', name: '借阅系统', root: project }], handoffs: [] }, null, 2), 'utf8');
  const run = argv => runQuery(argv, { repoRoot: root, env: {}, locale: 'zh-CN', now: () => FIXED_NOW });

  const first = await run(['ticket', '--ref', 'lib:.scratch/one#1']);
  assert.equal(first.data.ticket.name, '同名票甲');
  assert.deepEqual(first.data.ticket.criteria.items, [{ text: '甲的验收', done: false }]);
  assert.equal(first.data.ticket.criteria.missing, false);

  const second = await run(['ticket', '--ref', 'lib:.scratch/two#1']);
  assert.equal(second.data.ticket.name, '同名票乙', 'the same number under another spec is a different ticket');
  assert.equal(second.data.ticket.criteria.missing, true, 'the criterion-less twin flags its missing basis');

  const badTicket = await run(['ticket', '--ref', 'lib:.scratch/one#9']);
  assert.equal(badTicket.exitCode, 2);
  assert.equal(badTicket.error.code, 'ticket-not-found');
  const badSpec = await run(['ticket', '--ref', 'lib:.scratch/nope#1']);
  assert.equal(badSpec.exitCode, 2);
  assert.equal(badSpec.error.code, 'spec-not-found');
  const badProject = await run(['ticket', '--ref', 'ghost:.scratch/one#1']);
  assert.equal(badProject.exitCode, 2);
  assert.equal(badProject.error.code, 'project-not-found');
  const malformed = await run(['ticket', '--ref', '乱七八糟']);
  assert.equal(malformed.exitCode, 4);
  assert.equal(malformed.error.code, 'usage');
  const missingRef = await run(['ticket']);
  assert.equal(missingRef.exitCode, 4);
  assert.equal(missingRef.error.code, 'usage');
});

test('re-querying after a record change reflects the new judgment and never modifies project files', async () => {
  const { run, project } = await makeRegistry();
  const before = await hashTree(project);
  const first = await run(['tickets', '--project', 'lib', '--action', 'actionable']);
  assert.deepEqual(first.data.tickets.map(t => t.id), ['1']);
  // The blocker finishes: its status turns terminal, unlocking the follower.
  const ticketFile = path.join(project, '.scratch/feat/issues/01-ready.md');
  const content = await fs.readFile(ticketFile, 'utf8');
  await fs.writeFile(ticketFile, content.replace('**Status:** ready-for-agent', '**Status:** resolved'), 'utf8');
  const second = await run(['tickets', '--project', 'lib', '--action', 'actionable']);
  assert.deepEqual(second.data.tickets.map(t => t.id), ['2']);
  // The read-only boundary: only the test itself touched the tree.
  const after = await hashTree(project);
  const changed = [...after.keys()].filter(file => before.get(file) !== after.get(file));
  assert.deepEqual(changed, ['.scratch/feat/issues/01-ready.md']);
});

test('resolveCliLocale honors --lang first, then system locale env, then OS locale (zh* -> zh-CN, else en)', () => {
  assert.equal(resolveCliLocale({ lang: 'en', env: { LANG: 'zh_CN.UTF-8' } }), 'en');
  assert.equal(resolveCliLocale({ lang: 'zh', env: { LANG: 'en_US.UTF-8' } }), 'zh-CN');
  assert.equal(resolveCliLocale({ lang: 'zh-CN', env: {} }), 'zh-CN');
  assert.equal(resolveCliLocale({ env: { LC_ALL: 'zh_TW.UTF-8', LANG: 'en_US.UTF-8' } }), 'zh-CN');
  assert.equal(resolveCliLocale({ env: { LC_MESSAGES: 'zh-HK', LANG: 'en_US.UTF-8' } }), 'zh-CN');
  assert.equal(resolveCliLocale({ env: { LANG: 'en_US.UTF-8' } }), 'en');
  assert.equal(resolveCliLocale({ env: { LANG: 'ja_JP.UTF-8' } }), 'en');
  assert.equal(resolveCliLocale({ env: { LANG: 'C' } }), 'en');
  assert.ok(['en', 'zh-CN'].includes(resolveCliLocale({ env: {} })));
});

test('helpText renders full English and Chinese help with action lists', () => {
  const en = helpText('en');
  assert.match(en, /Matt Deck read-only query/);
  assert.match(en, /Usage:/);
  assert.match(en, /--lang\s+Output language: en or zh/);
  assert.match(en, /actionable, waiting, checking/);
  assert.match(en, /Exit codes: 0 success/);
  assert.doesNotMatch(en, /[\u4e00-\u9fff]/);

  const zh = helpText('zh-CN');
  assert.match(zh, /Matt 工作台只读查询/);
  assert.match(zh, /用法：/);
  assert.match(zh, /actionable、waiting、checking/);
  assert.match(zh, /退出状态：0 成功/);
});

test('--lang en and --lang zh localize help, ticket labels, reasons, and single-ticket blockers without mutating global locale', async () => {
  const { run } = await makeRegistry();
  const enHelp = await run(['--help', '--lang', 'en']);
  assert.equal(enHelp.exitCode, 0);
  assert.equal(enHelp.help, true);
  assert.equal(enHelp.locale, 'en');
  const zhHelp = await run(['--help', '--lang=zh']);
  assert.equal(zhHelp.locale, 'zh-CN');

  const en = await run(['tickets', '--project', 'lib', '--lang', 'en']);
  assert.equal(en.exitCode, 0);
  const byId = Object.fromEntries(en.data.tickets.map(ticket => [ticket.id, ticket]));
  assert.deepEqual(byId['1'].action, { id: 'actionable', label: 'Ready to start' });
  assert.deepEqual(byId['1'].reasons, ['All prerequisites met; ready to start']);
  assert.equal(byId['2'].action.label, 'Waiting on blockers');
  assert.match(byId['2'].reasons[0], /#1 "可开工的第一票"/);
  assert.match(byId['2'].reasons[0], /Ready to start/);
  assert.equal(byId['3'].action.label, 'Check dependencies');
  assert.equal(byId['3'].reasons[0], 'Prerequisite #99 not found');
  assert.equal(byId['4'].action.label, 'Needs human action');
  assert.equal(byId['5'].action.label, 'Claimed');
  assert.equal(byId['6'].action.label, 'Done');
  assert.equal(getLocale(), 'zh-CN', 'explicit --lang never mutates the process-wide locale');

  setLocale('en');
  const zh = await run(['tickets', '--project', 'lib', '--lang=zh']);
  assert.equal(zh.data.tickets[0].action.label, '可开工');
  assert.deepEqual(zh.data.tickets[0].reasons, ['前置均已满足，可直接开工']);
  assert.equal(getLocale(), 'en');

  const detail = await run(['ticket', '--ref', 'lib:.scratch/feat#2', '--lang', 'en']);
  assert.equal(detail.data.ticket.action.label, 'Waiting on blockers');
  assert.deepEqual(detail.data.ticket.blockers.map(b => [b.id, b.name, b.action.label]), [['1', '可开工的第一票', 'Ready to start']]);
});

test('--lang en localizes usage errors, not-found errors, and read failures', async () => {
  const { run, root } = await makeRegistry();
  const cases = [
    [['tickets', '--project', 'lib', '--spec', '--lang', 'en'], 'Option --spec requires a value', 4],
    [['tickets', '--project', 'lib', '--type', 'bad', '--lang', 'en'], /Unrecognized --type: bad \(allowed: implementation, exploration/, 4],
    [['tickets', '--project', 'lib', '--action', 'bad', '--lang', 'en'], /Unrecognized --action: bad \(allowed: actionable, waiting/, 4],
    [['tickets', '--lang', 'en'], 'Missing required option --project', 4],
    [['tickets', '--project', 'nope', '--lang', 'en'], 'Project registration not found: nope', 2],
    [['ticket', '--ref', 'bad-ref', '--lang', 'en'], 'Unrecognized ticket reference: bad-ref (expected projectId:specId#ticketId)', 4],
    [['bogus', '--lang', 'en'], 'Unrecognized subcommand: bogus (available: projects, tickets, ticket)', 4],
    [['--bogus', '--lang', 'en'], 'Unrecognized argument: --bogus', 4],
  ];
  for (const [argv, expected, exitCode] of cases) {
    const result = await run(argv);
    assert.equal(result.exitCode, exitCode, argv.join(' '));
    if (typeof expected === 'string') assert.equal(result.error.message, expected, argv.join(' '));
    else assert.match(result.error.message, expected, argv.join(' '));
    assert.doesNotMatch(result.error.message, /[\u4e00-\u9fff]/);
  }

  const badLangEn = await runQuery(['projects', '--lang', 'fr'], { repoRoot: root, env: { LANG: 'en_US.UTF-8' } });
  assert.equal(badLangEn.exitCode, 4);
  assert.equal(badLangEn.error.message, 'Unsupported --lang value: fr (expected en, zh, or zh-CN)');
  const badLangZh = await runQuery(['projects', '--lang', 'fr'], { repoRoot: root, env: { LANG: 'zh_CN.UTF-8' } });
  assert.equal(badLangZh.exitCode, 4);
  assert.equal(badLangZh.error.message, '无法识别的 --lang：fr（可用：en、zh、zh-CN）');

  const emptyDir = await makeTempDir();
  const missing = await runQuery(['projects', '--lang', 'en'], { repoRoot: emptyDir, env: {} });
  assert.equal(missing.exitCode, 1);
  assert.match(missing.error.message, /^Project registration not found \(deck\.json\)/);

  const lost = await runQuery(['tickets', '--project', 'lost', '--lang', 'en'], {
    repoRoot: root,
    env: { MATT_DECK_DATA_DIR: path.join(root, 'no-such-dir') },
  });
  assert.equal(lost.exitCode, 1);
  assert.match(lost.error.message, /^Registry directory does not exist/);
});

test('query.mjs binary prints English and Chinese help to stdout', async () => {
  const en = await execFileAsync(process.execPath, [cliPath, '--help', '--lang', 'en']);
  assert.match(en.stdout, /Matt Deck read-only query/);
  assert.equal(en.stderr, '');
  const zh = await execFileAsync(process.execPath, [cliPath, '--help', '--lang', 'zh']);
  assert.match(zh.stdout, /Matt 工作台只读查询/);
});

async function hashTree(root) {
  const hashes = new Map();
  async function walk(dir, rel) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await walk(abs, childRel);
      else if (entry.isFile()) {
        const buffer = await fs.readFile(abs);
        hashes.set(childRel, crypto.createHash('sha256').update(buffer).digest('hex'));
      }
    }
  }
  await walk(root, '');
  return hashes;
}
