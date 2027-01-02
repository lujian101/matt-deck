import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { projectCatalog } from '../catalog.mjs';
import { createRouter } from '../routes.mjs';
import { createOverlayStateManager } from '../desktop/overlay-state.mjs';
import { issueAction } from '../public/actions.mjs';
import { dockInteractiveOverlaysMarkup, issueDetailMarkup } from '../public/dock.mjs';
import {
  attachUnifiedTicketOverlays,
  computeOverlayRecordVersion,
  parseCustomOverlayDocument,
  readProjectOverlayStates,
  readUserCustomOverlays,
} from '../ticket-overlay-protocol.mjs';

async function mkTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeJson(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

async function writeTicket(root, relPath, { title = 'Sample ticket', status = 'ready-for-agent', blockedBy = '', humanAcceptance = false } = {}) {
  const full = path.join(root, ...relPath.split('/'));
  await fs.mkdir(path.dirname(full), { recursive: true });
  const lines = [
    `# ${title}`,
    '',
    `**Status:** ${status}`,
    ...(blockedBy ? [`**Blocked by:** ${blockedBy}`] : []),
    ...(humanAcceptance ? ['**需人工验收:** 是'] : []),
    '',
    '## 验收标准',
    '',
    status === 'resolved' || status === 'complete' ? '- [x] Done' : '- [ ] Pending',
    '',
  ];
  await fs.writeFile(full, lines.join('\n'), 'utf8');
  return full;
}

async function createSampleProject(root, { id = 'proj-a', name = 'Project A', tickets = [] } = {}) {
  await fs.mkdir(root, { recursive: true });
  for (const ticket of tickets) {
    await writeTicket(root, ticket.path, ticket);
  }
  return { id, name, root };
}

test('parseCustomOverlayDocument validates interactive definitions, combined layers, and rejects invalid fields', () => {
  const interactiveOnly = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'focus',
    label: '关注维度',
    interactive: {
      selection: 'single',
      options: [
        { id: 'watch', label: '重点跟进', tone: 'accent' },
        { id: 'review', label: '需复查', tone: 'warn' },
      ],
      allowNote: true,
      autoClearWhen: ['complete', 'cancelled'],
    },
  }), { fileName: 'focus.json', scope: 'project' });
  assert.equal(interactiveOnly.ok, true);
  assert.equal(interactiveOnly.layer.id, 'focus');
  assert.deepEqual(interactiveOnly.layer.interactive, {
    selection: 'single',
    options: [
      { id: 'watch', label: '重点跟进', tone: 'accent' },
      { id: 'review', label: '需复查', tone: 'warn' },
    ],
    allowNote: true,
    autoClearWhen: ['complete', 'cancelled'],
  });

  // Combined read-only tickets + interactive declaration in one layer
  const combined = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'hybrid',
    label: '混合层',
    tickets: {
      '.scratch/alpha/issues/01-one.md': {
        badges: [{ label: '只读徽章', tone: 'info' }],
        controls: [{ type: 'button', label: 'injected' }],
      },
    },
    interactive: {
      selection: 'multiple',
      options: [
        { id: 'qa', label: '待测试', tone: 'info' },
        { id: 'risk', label: '高风险', tone: 'danger' },
      ],
    },
  }), { fileName: 'hybrid.json', scope: 'project' });
  assert.equal(combined.ok, true);
  assert.equal(combined.entries.length, 1);
  assert.equal(combined.entries[0].entry.controls, undefined);
  assert.equal(combined.layer.interactive.allowNote, false);
  assert.deepEqual(combined.layer.interactive.autoClearWhen, []);

  // Reject 0 options, 7 options, duplicate option ids, >32 char label, bad tone, bad autoClearWhen
  const zeroOpts = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'bad-zero',
    label: 'Bad',
    interactive: { selection: 'single', options: [] },
  }), { fileName: 'bad-zero.json' });
  assert.equal(zeroOpts.ok, false);
  assert.equal(zeroOpts.diagnostic.code, 'invalidField');

  const sevenOpts = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'bad-seven',
    label: 'Bad',
    interactive: {
      selection: 'multiple',
      options: Array.from({ length: 7 }, (_, i) => ({ id: `opt-${i}`, label: `Opt ${i}`, tone: 'neutral' })),
    },
  }), { fileName: 'bad-seven.json' });
  assert.equal(sevenOpts.ok, false);

  const dupOpts = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'bad-dup',
    label: 'Bad',
    interactive: {
      selection: 'single',
      options: [
        { id: 'same', label: 'A', tone: 'info' },
        { id: 'SAME', label: 'B', tone: 'warn' },
      ],
    },
  }), { fileName: 'bad-dup.json' });
  assert.equal(dupOpts.ok, false);

  const longLabel = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'bad-label',
    label: 'Bad',
    interactive: {
      selection: 'single',
      options: [{ id: 'a', label: 'x'.repeat(33), tone: 'info' }],
    },
  }), { fileName: 'bad-label.json' });
  assert.equal(longLabel.ok, false);

  const badTone = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'bad-tone',
    label: 'Bad',
    interactive: {
      selection: 'single',
      options: [{ id: 'a', label: 'A', tone: 'rainbow' }],
    },
  }), { fileName: 'bad-tone.json' });
  assert.equal(badTone.ok, false);

  const badAutoClear = parseCustomOverlayDocument(JSON.stringify({
    schemaVersion: 1,
    id: 'bad-clear',
    label: 'Bad',
    interactive: {
      selection: 'single',
      options: [{ id: 'a', label: 'A', tone: 'info' }],
      autoClearWhen: ['in-progress'],
    },
  }), { fileName: 'bad-clear.json' });
  assert.equal(badAutoClear.ok, false);
});

test('interactive overlay lifecycle across two isolated projects, global layer isolation, notes, snapshots, and native invariance', async t => {
  const base = await mkTempDir('matt-overlay-life-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  const userOverlaysDir = path.join(base, 'user-home', '.matt-deck', 'overlays');
  const projARoot = path.join(base, 'proj-a');
  const projBRoot = path.join(base, 'proj-b');
  const demoRoot = path.join(base, 'demo-project');

  const ticketA1 = '.scratch/alpha/issues/01-task.md';
  const ticketA2 = '.scratch/beta/issues/01-task.md';
  const ticketB1 = '.scratch/alpha/issues/01-task.md';

  const projA = await createSampleProject(projARoot, {
    id: 'proj-a',
    name: 'Project A',
    tickets: [
      { path: ticketA1, title: 'Alpha task 01', status: 'ready-for-agent' },
      { path: ticketA2, title: 'Beta task 01', status: 'ready-for-agent', blockedBy: '01' },
    ],
  });
  const projB = await createSampleProject(projBRoot, {
    id: 'proj-b',
    name: 'Project B',
    tickets: [
      { path: ticketB1, title: 'Project B task 01', status: 'ready-for-agent' },
    ],
  });

  // User-level interactive layer (single + note)
  const userDefPath = path.join(userOverlaysDir, 'focus.json');
  await writeJson(userDefPath, {
    schemaVersion: 1,
    id: 'focus',
    label: '关注',
    interactive: {
      selection: 'single',
      options: [
        { id: 'watch', label: '重点', tone: 'accent' },
        { id: 'later', label: '稍后', tone: 'neutral' },
      ],
      allowNote: true,
    },
  });

  // Project-A-level multi-select layer + read-only tickets in same layer
  const projADefPath = path.join(projARoot, '.matt-deck', 'overlays', 'tags.json');
  await writeJson(projADefPath, {
    schemaVersion: 1,
    id: 'tags',
    label: '标签',
    tickets: {
      [ticketA1]: { badges: [{ label: '只读P0', tone: 'danger' }] },
    },
    interactive: {
      selection: 'multiple',
      options: [
        { id: 'qa', label: '待验', tone: 'info' },
        { id: 'docs', label: '补文档', tone: 'warn' },
      ],
      allowNote: false,
    },
  });

  const ticketABytesBefore = await fs.readFile(path.join(projARoot, ...ticketA1.split('/')));
  const userDefBytesBefore = await fs.readFile(userDefPath);
  const projADefBytesBefore = await fs.readFile(projADefPath);

  const config = { projects: [projA, projB], handoffs: [] };
  const manager = createOverlayStateManager({
    readConfigImpl: async () => config,
    userOverlaysDir,
    demoRoot,
    now: () => new Date('2026-12-29T10:00:00.000Z'),
  });

  // Before any mark: no .deck-state.json exists in either project
  await assert.rejects(fs.access(path.join(projARoot, '.matt-deck', 'overlays', 'focus.deck-state.json')));
  await assert.rejects(fs.access(path.join(projBRoot, '.matt-deck', 'overlays', 'focus.deck-state.json')));

  // Baseline native judgment before marking
  const beforeCatalog = await projectCatalog(projA);
  const alphaFeatureBefore = beforeCatalog.features.find(f => f.id === 'alpha' || f.id.endsWith('/alpha'));
  const beforeIssueA1 = alphaFeatureBefore.issues[0];
  const beforeJudgment = issueAction(beforeIssueA1, { issues: alphaFeatureBefore.issues });

  // 1. Mark ticketA1 in global 'focus' layer with note
  const r1 = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'focus',
    ticketPath: ticketA1,
    seenRecordVersion: null,
    selected: ['watch'],
    note: '需要\n单行\t规范化',
  });
  assert.equal(r1.ok, true);
  assert.ok(r1.recordVersion);

  // Project B has no state file (global layer isolated per project)
  await assert.rejects(fs.access(path.join(projBRoot, '.matt-deck', 'overlays', 'focus.deck-state.json')));

  // Reject undeclared option, multi-select on single layer, note when allowNote:false, >200 char note
  const badOpt = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'focus',
    ticketPath: ticketA1,
    seenRecordVersion: r1.recordVersion,
    selected: ['undeclared'],
    note: '',
  });
  assert.equal(badOpt.ok, false);
  assert.equal(badOpt.code, 'invalidOption');

  const badMulti = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'focus',
    ticketPath: ticketA1,
    seenRecordVersion: r1.recordVersion,
    selected: ['watch', 'later'],
    note: '',
  });
  assert.equal(badMulti.ok, false);
  assert.equal(badMulti.code, 'singleSelectionOnly');

  const badLongNote = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'focus',
    ticketPath: ticketA1,
    seenRecordVersion: r1.recordVersion,
    selected: ['watch'],
    note: 'a'.repeat(201),
  });
  assert.equal(badLongNote.ok, false);
  assert.equal(badLongNote.code, 'noteTooLong');

  const badNoteDisallowed = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'tags',
    ticketPath: ticketA1,
    seenRecordVersion: null,
    selected: ['qa'],
    note: 'not allowed',
  });
  assert.equal(badNoteDisallowed.ok, false);
  assert.equal(badNoteDisallowed.code, 'noteNotAllowed');

  // 2. Mark ticketA1 in project 'tags' layer (multiple, coexists with 'focus' and read-only badge)
  const r2 = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'tags',
    ticketPath: ticketA1,
    seenRecordVersion: null,
    selected: ['qa', 'docs'],
    note: '',
  });
  assert.equal(r2.ok, true);

  // 3. Restart recovery: re-scan project and verify restored state & native invariance
  const userOverlays = await readUserCustomOverlays(userOverlaysDir);
  const scannedA = await projectCatalog(projA);
  attachUnifiedTicketOverlays([scannedA], { userOverlays });
  const alphaIssues = scannedA.features.find(f => f.id === 'alpha' || f.id.endsWith('/alpha')).issues;
  const issueA1 = alphaIssues[0];
  const betaIssue = scannedA.features.find(f => f.id === 'beta' || f.id.endsWith('/beta')).issues[0];

  assert.equal(issueA1.overlays.focus.interactive.selected[0], 'watch');
  assert.equal(issueA1.overlays.focus.interactive.note, '需要 单行 规范化');
  assert.deepEqual(issueA1.overlays.tags.interactive.selected, ['qa', 'docs']);
  assert.ok(issueA1.overlays.tags.badges.some(b => b.label === '只读P0'));
  assert.equal(betaIssue.overlays, undefined);

  // Native status & action judgment unchanged
  const afterJudgment = issueAction(issueA1, { issues: alphaIssues });
  assert.deepEqual(afterJudgment, beforeJudgment);
  assert.equal(issueA1.status, beforeIssueA1.status);
  assert.equal(issueA1.complete, beforeIssueA1.complete);

  // 4. Removed option keeps neutral historical label; multiple->single does not silently drop
  await writeJson(projADefPath, {
    schemaVersion: 1,
    id: 'tags',
    label: '标签',
    interactive: {
      selection: 'single',
      options: [{ id: 'qa', label: '待验', tone: 'info' }],
      allowNote: false,
    },
  });
  const scannedRemoved = await projectCatalog(projA);
  attachUnifiedTicketOverlays([scannedRemoved], { userOverlays });
  const removedState = scannedRemoved.features.find(f => f.id === 'alpha' || f.id.endsWith('/alpha')).issues[0].overlays.tags.interactive;
  assert.deepEqual(removedState.selected, ['qa', 'docs']);
  assert.equal(removedState.multiOnSingle, true);
  const removedItem = removedState.items.find(i => i.id === 'docs');
  assert.equal(removedItem.label, '补文档');
  assert.equal(removedItem.tone, 'neutral');
  assert.equal(removedItem.removed, true);

  await writeJson(projADefPath, {
    schemaVersion: 1, id: 'tags', label: '标签',
    interactive: { selection: 'multiple', options: [{ id: 'new', label: '新选项' }] },
  });
  const keepHistory = await manager.setOverlayMark({
    projectId: 'proj-a', layerId: 'tags', ticketPath: ticketA1,
    seenRecordVersion: removedState.recordVersion, selected: ['new', 'qa', 'docs'],
  });
  assert.equal(keepHistory.ok, true);
  const history = JSON.parse(await fs.readFile(path.join(path.dirname(projADefPath), 'tags.deck-state.json')));
  assert.equal(history.tickets[ticketA1].optionSnapshots.docs.label, '补文档');

  // 5. Clearing last record removes note and deletes ONLY focus.deck-state.json
  const cleared = await manager.setOverlayMark({
    projectId: 'proj-a',
    layerId: 'focus',
    ticketPath: ticketA1,
    seenRecordVersion: r1.recordVersion,
    selected: [],
    note: '',
  });
  assert.equal(cleared.ok, true);
  await assert.rejects(fs.access(path.join(projARoot, '.matt-deck', 'overlays', 'focus.deck-state.json')));
  // tags.deck-state.json is still intact
  await fs.access(path.join(projARoot, '.matt-deck', 'overlays', 'tags.deck-state.json'));

  // Original ticket and definition bytes untouched
  assert.deepEqual(await fs.readFile(path.join(projARoot, ...ticketA1.split('/'))), ticketABytesBefore);
  assert.deepEqual(await fs.readFile(userDefPath), userDefBytesBefore);
});

test('security boundaries reject demo project, traversal, symlink escape, borrowed mounts, and corrupted state files', async t => {
  const base = await mkTempDir('matt-overlay-sec-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  await writeJson(path.join(userOverlaysDir, 'focus.json'), {
    schemaVersion: 1,
    id: 'focus',
    label: 'Focus',
    interactive: { selection: 'single', options: [{ id: 'a', label: 'A', tone: 'info' }] },
  });

  const demoRoot = path.join(base, 'demo-project');
  const demoProj = await createSampleProject(demoRoot, {
    id: 'demo-id',
    name: 'Demo',
    tickets: [{ path: '.scratch/alpha/issues/01-task.md', title: 'Demo task' }],
  });

  const escapeTarget = path.join(base, 'outside-dir');
  await fs.mkdir(escapeTarget, { recursive: true });
  const linkProjRoot = path.join(base, 'link-proj');
  const linkProj = await createSampleProject(linkProjRoot, {
    id: 'link-proj',
    name: 'Link Proj',
    allowedLinks: ['.matt-deck', '.matt-deck/overlays'],
    tickets: [{ path: '.scratch/alpha/issues/01-task.md', title: 'Link task' }],
  });
  linkProj.allowedLinks = ['.matt-deck', '.matt-deck/overlays'];
  await fs.mkdir(path.join(linkProjRoot, '.matt-deck'), { recursive: true });
  await fs.symlink(escapeTarget, path.join(linkProjRoot, '.matt-deck', 'overlays'), process.platform === 'win32' ? 'junction' : 'dir');

  const corruptProjRoot = path.join(base, 'corrupt-proj');
  const corruptProj = await createSampleProject(corruptProjRoot, {
    id: 'corrupt-proj',
    name: 'Corrupt Proj',
    tickets: [{ path: '.scratch/alpha/issues/01-task.md', title: 'Corrupt task' }],
  });
  const corruptStatePath = path.join(corruptProjRoot, '.matt-deck', 'overlays', 'focus.deck-state.json');
  await fs.mkdir(path.dirname(corruptStatePath), { recursive: true });
  await fs.writeFile(corruptStatePath, '{not-valid-json', 'utf8');

  const manager = createOverlayStateManager({
    readConfigImpl: async () => ({ projects: [demoProj, linkProj, corruptProj], handoffs: [] }),
    userOverlaysDir,
    demoRoot,
  });

  // Demo project rejected
  const demoRes = await manager.setOverlayMark({
    projectId: 'demo-id',
    layerId: 'focus',
    ticketPath: '.scratch/alpha/issues/01-task.md',
    seenRecordVersion: null,
    selected: ['a'],
  });
  assert.equal(demoRes.ok, false);
  assert.equal(demoRes.code, 'demoReadOnly');
  await assert.rejects(fs.access(path.join(demoRoot, '.matt-deck', 'overlays', 'focus.deck-state.json')));

  // Path traversal rejected
  const travRes = await manager.setOverlayMark({
    projectId: 'corrupt-proj',
    layerId: 'focus',
    ticketPath: '../outside.md',
    seenRecordVersion: null,
    selected: ['a'],
  });
  assert.equal(travRes.ok, false);

  // Symlink / borrowed allowedLinks rejected
  const linkRes = await manager.setOverlayMark({
    projectId: 'link-proj',
    layerId: 'focus',
    ticketPath: '.scratch/alpha/issues/01-task.md',
    seenRecordVersion: null,
    selected: ['a'],
  });
  assert.equal(linkRes.ok, false);
  assert.equal(linkRes.code, 'source');
  await assert.rejects(fs.access(path.join(escapeTarget, 'focus.deck-state.json')));

  // Corrupted file never overwritten
  const corruptRes = await manager.setOverlayMark({
    projectId: 'corrupt-proj',
    layerId: 'focus',
    ticketPath: '.scratch/alpha/issues/01-task.md',
    seenRecordVersion: null,
    selected: ['a'],
  });
  assert.equal(corruptRes.ok, false);
  assert.equal(corruptRes.code, 'corrupted');
  assert.equal(await fs.readFile(corruptStatePath, 'utf8'), '{not-valid-json');
  const utf8 = Buffer.from(JSON.stringify({ schemaVersion: 1, layerId: 'focus',
    tickets: { 'other.md': { selected: ['a'], note: '!' } } }));
  utf8[utf8.indexOf(33)] = 0xff;
  await fs.writeFile(corruptStatePath, utf8);
  const damaged = await projectCatalog(corruptProj);
  assert.ok(damaged.overlayStates.errors.has('focus'));

  // A single unreadable record must never disappear when another ticket is saved.
  const partial = JSON.stringify({ schemaVersion: 1, layerId: 'focus', tickets: {
    'other.md': { selected: ['a', null], note: 'keep this note' },
  } });
  await fs.writeFile(corruptStatePath, partial);
  const rejected = await manager.setOverlayMark({
    projectId: 'corrupt-proj', layerId: 'focus',
    ticketPath: '.scratch/alpha/issues/01-task.md', selected: ['a'],
  });
  assert.equal(rejected.code, 'corrupted');
  assert.equal(await fs.readFile(corruptStatePath, 'utf8'), partial);

});

test('optimistic concurrency: merges different tickets, rejects same-ticket conflict, and preserves externally added ticket before clearing last entry', async t => {
  const base = await mkTempDir('matt-overlay-conc-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const projRoot = path.join(base, 'proj');
  const ticket1 = '.scratch/alpha/issues/01-one.md';
  const ticket2 = '.scratch/alpha/issues/02-two.md';

  const proj = await createSampleProject(projRoot, {
    id: 'proj',
    name: 'Proj',
    tickets: [
      { path: ticket1, title: 'One' },
      { path: ticket2, title: 'Two' },
    ],
  });
  await writeJson(path.join(projRoot, '.matt-deck', 'overlays', 'focus.json'), {
    schemaVersion: 1,
    id: 'focus',
    label: 'Focus',
    interactive: {
      selection: 'single',
      options: [
        { id: 'a', label: 'A', tone: 'info' },
        { id: 'b', label: 'B', tone: 'warn' },
      ],
      allowNote: true,
    },
  });

  const statePath = path.join(projRoot, '.matt-deck', 'overlays', 'focus.deck-state.json');
  const manager = createOverlayStateManager({
    readConfigImpl: async () => ({ projects: [proj], handoffs: [] }),
    userOverlaysDir,
    now: () => new Date('2026-12-29T12:00:00.000Z'),
  });

  // Initial mark on ticket1
  const init = await manager.setOverlayMark({
    projectId: 'proj',
    layerId: 'focus',
    ticketPath: ticket1,
    seenRecordVersion: null,
    selected: ['a'],
    note: 'first',
  });
  assert.equal(init.ok, true);

  await fs.writeFile(statePath + '.lock', 'held by another writer');
  const blocked = await manager.setOverlayMark({
    projectId: 'proj', layerId: 'focus', ticketPath: ticket1, selected: [], seenRecordVersion: init.recordVersion,
  });
  assert.equal(blocked.code, 'conflict');
  await fs.unlink(statePath + '.lock');

  // External agent adds ticket2 to the same state file
  const disk1 = JSON.parse(await fs.readFile(statePath, 'utf8'));
  disk1.tickets[ticket2] = {
    selected: ['b'],
    note: 'external',
    updatedAt: '2026-12-29T12:01:00.000Z',
    optionSnapshots: { b: { label: 'B', tone: 'warn' } },
  };
  await fs.writeFile(statePath, JSON.stringify(disk1, null, 2) + '\n', 'utf8');

  // User updates ticket1 using its original seenRecordVersion -> should merge and keep ticket2!
  const merged = await manager.setOverlayMark({
    projectId: 'proj',
    layerId: 'focus',
    ticketPath: ticket1,
    seenRecordVersion: init.recordVersion,
    selected: ['b'],
    note: 'updated',
  });
  assert.equal(merged.ok, true);
  const afterMerge = JSON.parse(await fs.readFile(statePath, 'utf8'));
  assert.deepEqual(afterMerge.tickets[ticket1].selected, ['b']);
  assert.deepEqual(afterMerge.tickets[ticket2].selected, ['b']);
  assert.equal(afterMerge.tickets[ticket2].note, 'external');

  // External agent modifies ticket1 -> user saving with stale version gets conflict!
  afterMerge.tickets[ticket1].note = 'external-edit-on-same-ticket';
  await fs.writeFile(statePath, JSON.stringify(afterMerge, null, 2) + '\n', 'utf8');
  const conflict = await manager.setOverlayMark({
    projectId: 'proj',
    layerId: 'focus',
    ticketPath: ticket1,
    seenRecordVersion: merged.recordVersion,
    selected: ['a'],
    note: 'my-draft',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'conflict');
  const diskStillExternal = JSON.parse(await fs.readFile(statePath, 'utf8'));
  assert.equal(diskStillExternal.tickets[ticket1].note, 'external-edit-on-same-ticket');

  // Now reset to only ticket1 in state file, then clear ticket1 while injecting
  // an external addition of ticket2 right before commit -> MUST NOT delete file!
  await writeJson(statePath, {
    schemaVersion: 1,
    layerId: 'focus',
    tickets: {
      [ticket1]: {
        selected: ['a'],
        note: '',
        updatedAt: '2026-12-29T12:05:00.000Z',
        optionSnapshots: { a: { label: 'A', tone: 'info' } },
      },
    },
  });
  const statesBefore = await readProjectOverlayStates(projRoot);
  const ver1 = computeOverlayRecordVersion(statesBefore.states.get('focus').tickets.get(ticket1.toLowerCase()) ?? statesBefore.states.get('focus').tickets.get(ticket1));

  let injected = false;
  const clearWithRace = await manager.setOverlayMark({
    projectId: 'proj',
    layerId: 'focus',
    ticketPath: ticket1,
    seenRecordVersion: ver1,
    selected: [],
    note: '',
  }, {
    beforeCommit: async ({ action }) => {
      if (injected || action !== 'delete') return;
      injected = true;
      const cur = JSON.parse(await fs.readFile(statePath, 'utf8'));
      cur.tickets[ticket2] = {
        selected: ['b'],
        note: 'arrived-just-before-delete',
        updatedAt: '2026-12-29T12:06:00.000Z',
        optionSnapshots: { b: { label: 'B', tone: 'warn' } },
      };
      await fs.writeFile(statePath, JSON.stringify(cur, null, 2) + '\n', 'utf8');
    },
  });
  assert.equal(clearWithRace.ok, true);
  assert.equal(injected, true);
  const survived = JSON.parse(await fs.readFile(statePath, 'utf8'));
  assert.equal(survived.tickets[ticket1], undefined);
  assert.deepEqual(survived.tickets[ticket2].selected, ['b']);
  assert.equal(survived.tickets[ticket2].note, 'arrived-just-before-delete');
});

test('browser GET is strictly read-only while trusted desktop cleanup honors per-layer autoClearWhen, orphan deletion, and race protection', async t => {
  const base = await mkTempDir('matt-overlay-prune-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  const configPath = path.join(base, 'deck.json');
  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const projRoot = path.join(base, 'proj');
  const doneTicket = '.scratch/alpha/issues/01-done.md';
  const openTicket = '.scratch/alpha/issues/02-open.md';
  const deletedTicket = '.scratch/alpha/issues/03-deleted.md';

  const proj = await createSampleProject(projRoot, {
    id: 'proj',
    name: 'Proj',
    tickets: [
      { path: doneTicket, title: 'Done', status: 'resolved' },
      { path: openTicket, title: 'Open', status: 'ready-for-agent' },
    ],
  });
  await writeJson(configPath, { projects: [proj], handoffs: [] });

  // Layer 1: autoClearWhen: ['complete']
  await writeJson(path.join(projRoot, '.matt-deck', 'overlays', 'active.json'), {
    schemaVersion: 1,
    id: 'active',
    label: 'Active',
    interactive: {
      selection: 'single',
      options: [{ id: 'go', label: 'Go', tone: 'accent' }],
      autoClearWhen: ['complete'],
    },
  });
  // Layer 2: no autoClearWhen (must keep completed ticket!)
  await writeJson(path.join(projRoot, '.matt-deck', 'overlays', 'archive.json'), {
    schemaVersion: 1,
    id: 'archive',
    label: 'Archive',
    interactive: {
      selection: 'single',
      options: [{ id: 'star', label: 'Star', tone: 'info' }],
    },
  });

  const activeStatePath = path.join(projRoot, '.matt-deck', 'overlays', 'active.deck-state.json');
  const archiveStatePath = path.join(projRoot, '.matt-deck', 'overlays', 'archive.deck-state.json');
  const missingDefStatePath = path.join(projRoot, '.matt-deck', 'overlays', 'vanished.deck-state.json');

  await writeJson(activeStatePath, {
    schemaVersion: 1,
    layerId: 'active',
    tickets: {
      [doneTicket]: { selected: ['go'], note: '', updatedAt: '2026-12-29T10:00:00.000Z', optionSnapshots: { go: { label: 'Go', tone: 'accent' } } },
    },
  });
  await writeJson(archiveStatePath, {
    schemaVersion: 1,
    layerId: 'archive',
    tickets: {
      [doneTicket]: { selected: ['star'], note: '', updatedAt: '2026-12-29T10:00:00.000Z', optionSnapshots: { star: { label: 'Star', tone: 'info' } } },
      [deletedTicket]: { selected: ['star'], note: '', updatedAt: '2026-12-29T10:00:00.000Z', optionSnapshots: { star: { label: 'Star', tone: 'info' } } },
    },
  });
  await writeJson(missingDefStatePath, {
    schemaVersion: 1,
    layerId: 'vanished',
    tickets: {
      [doneTicket]: { selected: ['x'], note: '', updatedAt: '2026-12-29T10:00:00.000Z', optionSnapshots: { x: { label: 'X', tone: 'neutral' } } },
    },
  });

  // 1. Browser GET /api/deck MUST NOT modify or delete any state file
  const router = createRouter({ configPath, userOverlaysDir });
  const activeBefore = await fs.readFile(activeStatePath, 'utf8');
  const archiveBefore = await fs.readFile(archiveStatePath, 'utf8');
  const res = await router({ method: 'GET', pathname: '/api/deck' });
  assert.equal(res.status, 200);
  assert.equal(await fs.readFile(activeStatePath, 'utf8'), activeBefore);
  assert.equal(await fs.readFile(archiveStatePath, 'utf8'), archiveBefore);

  // 2. Trusted desktop manager rejects marking a ticket that already hits autoClearWhen
  const manager = createOverlayStateManager({
    readConfigImpl: async () => ({ projects: [proj], handoffs: [] }),
    userOverlaysDir,
  });
  const blockedMark = await manager.setOverlayMark({
    projectId: 'proj',
    layerId: 'active',
    ticketPath: doneTicket,
    seenRecordVersion: computeOverlayRecordVersion(JSON.parse(activeBefore).tickets[doneTicket]),
    selected: ['go'],
  });
  assert.equal(blockedMark.ok, false);
  assert.equal(blockedMark.code, 'autoClearActive');

  const broken = path.join(projRoot, '.matt-deck', 'overlays', 'archive.json');
  const originalDef = await fs.readFile(broken);
  await writeJson(path.join(userOverlaysDir, 'archive.json'), {
    schemaVersion: 1, id: 'archive', label: 'User archive', interactive: {
      selection: 'single', options: [{ id: 'star', label: 'Star' }], autoClearWhen: ['complete'],
    },
  });
  await fs.writeFile(broken, '{');
  const partial = await projectCatalog(proj);
  const isolated = { ...partial, customOverlays: { ...partial.customOverlays,
    definitions: partial.customOverlays.definitions.filter(d => d.layer.id !== 'active') } };
  await manager.pruneProjectOverlayStates({ registrations: [proj], projects: [isolated] });
  assert.equal(await fs.readFile(archiveStatePath, 'utf8'), archiveBefore);
  await fs.writeFile(broken, originalDef);

  // 3. Trusted desktop prune with race injection on active.deck-state.json:
  // before deleting last entry (doneTicket), external process adds openTicket -> must NOT delete file!
  const scanned = await projectCatalog(proj);
  let pruneInjected = false;
  await manager.pruneProjectOverlayStates({
    registrations: [proj],
    projects: [scanned],
  }, {
    beforeCommit: async ({ action, filePath }) => {
      if (pruneInjected || action !== 'delete' || !filePath.endsWith('active.deck-state.json')) return;
      pruneInjected = true;
      const cur = JSON.parse(await fs.readFile(activeStatePath, 'utf8'));
      cur.tickets[openTicket] = {
        selected: ['go'],
        note: '',
        updatedAt: '2026-12-29T12:10:00.000Z',
        optionSnapshots: { go: { label: 'Go', tone: 'accent' } },
      };
      await fs.writeFile(activeStatePath, JSON.stringify(cur, null, 2) + '\n', 'utf8');
    },
  });
  assert.equal(pruneInjected, true);
  const activeAfter = JSON.parse(await fs.readFile(activeStatePath, 'utf8'));
  assert.equal(activeAfter.tickets[doneTicket], undefined);
  assert.deepEqual(activeAfter.tickets[openTicket].selected, ['go']);

  // archive kept doneTicket (no autoClearWhen) and pruned physically deleted ticket
  const archiveAfter = JSON.parse(await fs.readFile(archiveStatePath, 'utf8'));
  assert.deepEqual(archiveAfter.tickets[doneTicket].selected, ['star']);
  assert.equal(archiveAfter.tickets[deletedTicket], undefined);

  // missing definition file was preserved untouched
  await fs.access(missingDefStatePath);

  // 4. Unregistered project and failed scan never delete or modify state files
  const beforeUnreg = await fs.readFile(activeStatePath, 'utf8');
  await manager.pruneProjectOverlayStates({
    registrations: [],
    projects: [scanned],
  });
  assert.equal(await fs.readFile(activeStatePath, 'utf8'), beforeUnreg);

  await manager.pruneProjectOverlayStates({
    registrations: [proj],
    projects: [{ ...scanned, error: '暂时无法读取项目记录' }],
  });
  assert.equal(await fs.readFile(activeStatePath, 'utf8'), beforeUnreg);
});

test('dock interactive overlays markup renders controls, first-write notice, removed options, multi-on-single, and respects strict CSP', () => {
  const layers = [
    {
      id: 'focus',
      label: '关注维度',
      defaultEnabled: true,
      kind: 'custom',
      source: 'user',
      stateFileExists: false,
      stateRelPath: '.matt-deck/overlays/focus.deck-state.json',
      interactive: {
        selection: 'single',
        options: [{ id: 'watch', label: '重点', tone: 'accent' }],
        allowNote: true,
        autoClearWhen: [],
      },
    },
    {
      id: 'tags',
      label: '标签',
      defaultEnabled: true,
      kind: 'custom',
      source: 'project',
      stateFileExists: true,
      stateRelPath: '.matt-deck/overlays/tags.deck-state.json',
      interactive: {
        selection: 'single',
        options: [{ id: 'qa', label: '待验', tone: 'info' }],
        allowNote: false,
        autoClearWhen: [],
      },
    },
  ];
  const issue = {
    id: '01',
    name: 'Test ticket',
    path: '.scratch/alpha/issues/01-task.md',
    status: 'ready-for-agent',
    complete: false,
    cancelled: false,
    acceptance: false,
    overlays: {
      tags: {
        interactive: {
          selected: ['qa', 'old-opt'],
          items: [
            { id: 'qa', label: '待验', tone: 'info', removed: false },
            { id: 'old-opt', label: '旧选项', tone: 'neutral', removed: true },
          ],
          note: '',
          updatedAt: '2026-12-29T10:00:00.000Z',
          recordVersion: 'a'.repeat(64),
          multiOnSingle: true,
        },
      },
    },
  };

  const html = dockInteractiveOverlaysMarkup({
    projectId: 'proj-a',
    issue,
    overlayPrefs: {},
    overlayLayers: layers,
    canWriteOverlay: true,
  });

  assert.match(html, /data-overlay-interactive-layer="focus"/);
  assert.match(html, /\.matt-deck\/overlays\/focus\.deck-state\.json/);
  assert.match(html, /data-overlay-note="focus"/);
  assert.doesNotMatch(html, /data-overlay-note="tags"/);
  assert.match(html, /旧选项/);
  assert.match(html, /overlay-tone-neutral/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\sonclick=/i);

  const detailHtml = issueDetailMarkup({
    projectId: 'proj-a',
    issue,
    overlayPrefs: {},
    overlayLayers: layers,
    canWriteOverlay: false,
  });
  assert.match(detailHtml, /data-overlay-interactive-layer="focus"/);
  assert.match(detailHtml, /disabled/);
});
