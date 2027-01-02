import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { projectCatalog } from '../catalog.mjs';
import { createRouter } from '../routes.mjs';
import { setLocale } from '../public/i18n.mjs';
import {
  attachUnifiedTicketOverlays,
  parseCustomOverlayDocument,
  parseOverlayStateDocument,
  readProjectOverlayStates,
  readUserCustomOverlays,
} from '../ticket-overlay-protocol.mjs';
import {
  buildCustomOverlayAiPrompt,
  buildOverlayAgentHandbook,
  customOverlayGuideDialogMarkup,
  customOverlaySampleJson,
  interactiveOverlaySampleJson,
} from '../public/overlays.mjs';
import {
  exportLegacyMigrationBundle,
  planLegacyOverlayMigration,
} from '../desktop/overlay-migration.mjs';

async function mkTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeFileEnsured(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

async function createTempMultiSpecProject(root) {
  await writeFileEnsured(
    path.join(root, '.scratch', 'alpha', 'spec.md'),
    '# Alpha Spec\n\n**Status:** accepted\n',
  );
  await writeFileEnsured(
    path.join(root, '.scratch', 'alpha', 'issues', '01-setup.md'),
    '# Alpha setup\n\n**Status:** open\n',
  );
  await writeFileEnsured(
    path.join(root, '.scratch', 'alpha', 'issues', '02-api.md'),
    '# Alpha API\n\n**Status:** open\n',
  );
  await writeFileEnsured(
    path.join(root, '.scratch', 'beta', 'spec.md'),
    '# Beta Spec\n\n**Status:** accepted\n',
  );
  await writeFileEnsured(
    path.join(root, '.scratch', 'beta', 'issues', '01-setup.md'),
    '# Beta setup\n\n**Status:** open\n',
  );
}

test('onboarding guide distinguishes read-only vs interactive overlays, ships loadable samples with autoClearWhen, and provides copyable prompts in both locales', () => {
  for (const locale of ['zh-CN', 'en']) {
    setLocale(locale);
    const readonlySample = customOverlaySampleJson(locale);
    const interactiveSample = interactiveOverlaySampleJson(locale);

    const parsedReadonly = parseCustomOverlayDocument(readonlySample, { fileName: 'sprint-plan.json', scope: 'project' });
    assert.equal(parsedReadonly.ok, true, `${locale} read-only sample must load cleanly`);
    assert.equal(Boolean(parsedReadonly.layer.interactive), false);

    const parsedInteractive = parseCustomOverlayDocument(interactiveSample, { fileName: 'work-focus.json', scope: 'project' });
    assert.equal(parsedInteractive.ok, true, `${locale} interactive sample must load cleanly`);
    assert.ok(parsedInteractive.layer.interactive, `${locale} interactive sample must declare interactive schema`);
    assert.ok(Array.isArray(parsedInteractive.layer.interactive.autoClearWhen));
    assert.ok(interactiveSample.includes('"autoClearWhen"'), `${locale} interactive sample must use autoClearWhen`);

    const userPrompt = buildCustomOverlayAiPrompt({ projectName: 'Demo', targetMode: 'user', layerKind: 'interactive', locale });
    const projectPrompt = buildCustomOverlayAiPrompt({ projectName: 'Demo', targetMode: 'project', layerKind: 'readonly', locale });
    assert.ok(userPrompt.includes('~/.matt-deck/overlays/<layer-name>.json'));
    assert.ok(userPrompt.includes('autoClearWhen'));
    assert.ok(projectPrompt.includes('<projectRoot>/.matt-deck/overlays/<layer-name>.json'));
    assert.ok(projectPrompt.includes('.scratch/<feature>/issues/<NN>-<slug>.md'));

    const html = customOverlayGuideDialogMarkup({
      project: { id: 'p1', name: 'Demo' },
      diagnostics: [],
      locale,
      desktopCapable: true,
    });
    assert.ok(html.includes('*.deck-state.json'), `${locale} guide must mention runtime state ignore pattern`);
    assert.ok(html.includes('~/.matt-deck/overlays/'), `${locale} guide must show user-level dir`);
    assert.ok(html.includes('&lt;projectRoot&gt;/.matt-deck/overlays/'), `${locale} guide must show project-level dir`);
    assert.match(html, /data-copy="/, `${locale} guide must expose copyable prompts/samples/handbook`);
    assert.match(html, /data-overlay-migration-preview="true"/, `${locale} desktop guide must expose explicit migration preview`);
    assert.doesNotMatch(html, /\sstyle=|\son[a-z]+="/i, `${locale} guide must obey strict CSP`);
  }
  setLocale('zh-CN');
});

test('workspace agent handbook covers discovery order, validation, atomic merge, offline concurrency conflict handling, empty-file deletion, and gitignore guidance in both locales', () => {
  for (const locale of ['zh-CN', 'en']) {
    const handbook = buildOverlayAgentHandbook({ projectName: 'Alpha', locale });
    assert.ok(handbook.includes('~/.matt-deck/overlays/'), `${locale} handbook must state user-level dir`);
    assert.ok(handbook.includes('.matt-deck/overlays/'), `${locale} handbook must state project-level dir`);
    assert.ok(handbook.includes('.deck-state.json'), `${locale} handbook must state runtime file naming`);
    assert.ok(handbook.includes('schemaVersion'), `${locale} handbook must document protocol schemaVersion`);
    assert.ok(handbook.includes('optionSnapshots'), `${locale} handbook must document optionSnapshots`);
    assert.ok(handbook.includes('autoClearWhen'), `${locale} handbook must document autoClearWhen`);
    assert.ok(handbook.includes('*.deck-state.json'), `${locale} handbook must include gitignore pattern`);
    assert.ok(handbook.includes('git rm --cached'), `${locale} handbook must note already-tracked files`);
    assert.match(handbook, /atomic|原子/i, `${locale} handbook must explain atomic save`);
    assert.match(handbook, /conflict|冲突/i, `${locale} handbook must explain offline conflict re-read`);
    assert.match(handbook, /delete|删除/i, `${locale} handbook must explain deleting empty state file`);
  }
});

test('legacy data is never auto-activated or written during normal scanning or skipped migration', async t => {
  const dir = await mkTempDir('matt-legacy-no-auto-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const projectRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  const userOverlaysDir = path.join(dir, 'user-overlays');
  await createTempMultiSpecProject(projectRoot);

  // Legacy feature-side read-only overlay
  const legacyFeatureOverlayPath = path.join(projectRoot, '.scratch', 'alpha', 'overlays', 'legacy-sprint.json');
  const legacyFeatureRaw = JSON.stringify({
    schemaVersion: 1,
    id: 'legacy-sprint',
    label: 'Legacy Sprint',
    tickets: { 'issues/01-setup.md': { badges: [{ label: 'Old', tone: 'warn' }] } },
  }, null, 2);
  await writeFileEnsured(legacyFeatureOverlayPath, legacyFeatureRaw);

  // Legacy app-data ticket-overlay.json
  const legacyOverlayPath = path.join(dataDir, 'ticket-overlay.json');
  const legacyOverlayRaw = JSON.stringify({
    version: 1,
    projects: {
      p1: {
        '.scratch/alpha/issues/01-setup.md': {
          state: 'in-progress',
          note: 'old note',
          updatedAt: '2026-11-01T08:00:00.000Z',
          source: 'manual',
          path: '.scratch/alpha/issues/01-setup.md',
          label: '开发中',
          tone: 'accent',
        },
      },
    },
  }, null, 2);
  await writeFileEnsured(legacyOverlayPath, legacyOverlayRaw);

  const configPath = path.join(dataDir, 'deck.json');
  await writeFileEnsured(configPath, JSON.stringify({
    projects: [{ id: 'p1', name: 'Repo', root: projectRoot }],
    workStates: [{ id: 'in-progress', label: '开发中', tone: 'accent' }],
  }, null, 2));

  const route = createRouter({
    configPath,
    appRoot: dir,
    defaultProjectsEnv: '[]',
    userOverlaysDir,
  });
  const res = await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' });
  assert.equal(res.status, 200);
  const payload = JSON.parse(res.body);
  const project = payload.projects.find(p => p.id === 'p1');
  assert.ok(project);
  assert.deepEqual(project.overlayLayers, [], 'normal scan must never activate legacy definitions or legacy ticket-overlay.json');

  // Verify zero writes to projectRoot/.matt-deck and legacy files untouched byte-for-byte
  await assert.rejects(() => fs.access(path.join(projectRoot, '.matt-deck')), /ENOENT/);
  assert.equal(await fs.readFile(legacyFeatureOverlayPath, 'utf8'), legacyFeatureRaw);
  assert.equal(await fs.readFile(legacyOverlayPath, 'utf8'), legacyOverlayRaw);
});

test('explicit legacy read-only directory migration converts project-relative keys and flags duplicate IDs, target conflicts, and short-key ambiguity without overwriting', async t => {
  const dir = await mkTempDir('matt-legacy-ro-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const projectRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  const userOverlaysDir = path.join(dir, 'user-overlays');
  await createTempMultiSpecProject(projectRoot);

  // 1. Clean feature-side overlay (unambiguous within feature)
  await writeFileEnsured(
    path.join(projectRoot, '.scratch', 'alpha', 'overlays', 'qa-plan.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'qa-plan',
      label: 'QA Plan',
      tickets: {
        '01-setup.md': { badges: [{ label: 'Smoke', tone: 'info' }] },
        'issues/02-api.md': { active: { label: 'Verify', tone: 'accent' } },
      },
    }, null, 2),
  );

  // 2. Duplicate ID conflict across alpha and beta feature overlays
  await writeFileEnsured(
    path.join(projectRoot, '.scratch', 'alpha', 'overlays', 'shared.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'shared-layer',
      label: 'Alpha Shared',
      tickets: { 'issues/01-setup.md': { badges: [{ label: 'A', tone: 'info' }] } },
    }, null, 2),
  );
  await writeFileEnsured(
    path.join(projectRoot, '.scratch', 'beta', 'overlays', 'shared.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'shared-layer',
      label: 'Beta Shared',
      tickets: { 'issues/01-setup.md': { badges: [{ label: 'B', tone: 'warn' }] } },
    }, null, 2),
  );

  // 3. App-data overlay with short-key ambiguity (`01-setup.md` exists in both alpha and beta)
  await writeFileEnsured(
    path.join(dataDir, 'overlays', 'app-notes.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'app-notes',
      label: 'App Notes',
      tickets: {
        '01-setup.md': { badges: [{ label: 'Ambiguous', tone: 'warn' }] },
        '.scratch/alpha/issues/02-api.md': { badges: [{ label: 'Exact', tone: 'info' }] },
      },
    }, null, 2),
  );

  // 4. Existing project-level target with same id (`existing-target`)
  await writeFileEnsured(
    path.join(projectRoot, '.matt-deck', 'overlays', 'existing-target.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'existing-target',
      label: 'Current Project Layer',
      tickets: { '.scratch/alpha/issues/01-setup.md': { badges: [{ label: 'Keep', tone: 'accent' }] } },
    }, null, 2),
  );
  await writeFileEnsured(
    path.join(projectRoot, '.scratch', 'alpha', 'overlays', 'existing-target.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'existing-target',
      label: 'Legacy Target',
      tickets: { 'issues/01-setup.md': { badges: [{ label: 'Old', tone: 'neutral' }] } },
    }, null, 2),
  );

  const project = { id: 'p1', name: 'Repo', root: projectRoot };
  const catalog = await projectCatalog(project);
  const plan = await planLegacyOverlayMigration({
    project,
    catalog,
    dataDir,
    userOverlaysDir,
    locale: 'zh-CN',
  });

  // Clean qa-plan converted to project-relative keys and is loadable
  const qaItem = plan.readOnly.items.find(item => item.layerId === 'qa-plan');
  assert.ok(qaItem, 'qa-plan should be detected');
  assert.equal(qaItem.status, 'ready');
  const parsedQa = parseCustomOverlayDocument(qaItem.convertedJson, { fileName: 'qa-plan.json', scope: 'project' });
  assert.equal(parsedQa.ok, true);
  assert.deepEqual(
    parsedQa.entries.map(e => e.key).sort(),
    ['.scratch/alpha/issues/01-setup.md', '.scratch/alpha/issues/02-api.md'],
  );

  // Duplicate ID conflict reported with both sources, not auto-merged
  const dupConflict = plan.readOnly.duplicateIdConflicts.find(c => c.layerId === 'shared-layer');
  assert.ok(dupConflict, 'duplicate layerId across legacy sources must be flagged');
  assert.equal(dupConflict.sources.length, 2);

  // Short-key ambiguity reported with both candidate paths, exact key still converted
  const appNotes = plan.readOnly.items.find(item => item.layerId === 'app-notes');
  assert.ok(appNotes);
  assert.equal(appNotes.ambiguousTickets.length, 1);
  assert.equal(appNotes.ambiguousTickets[0].rawKey, '01-setup.md');
  assert.equal(appNotes.ambiguousTickets[0].candidates.length, 2);

  assert.equal(appNotes.convertedJson, '');
  const preview = customOverlayGuideDialogMarkup({ project, desktopCapable: true, migrationPreview: plan });
  assert.ok(preview.includes('01-setup.md') && preview.includes('app-notes.json'));

  // Existing project-level target flagged as targetConflict
  const targetConflict = plan.readOnly.items.find(item => item.layerId === 'existing-target');
  assert.ok(targetConflict);
  assert.equal(targetConflict.hasTargetConflict, true);
});

test('explicit legacy work-states & ticket-overlay migration preserves history snapshots, rejects overwriting existing selections, stays idempotent on repeat, and exports safe paired JSON', async t => {
  const dir = await mkTempDir('matt-legacy-ws-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const projectRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  const userOverlaysDir = path.join(dir, 'user-overlays');
  const exportDir = path.join(dir, 'exported');
  await createTempMultiSpecProject(projectRoot);

  const legacyOverlayPath = path.join(dataDir, 'ticket-overlay.json');
  const legacyOverlayRaw = JSON.stringify({
    version: 1,
    projects: {
      p1: {
        '.scratch/alpha/issues/01-setup.md': {
          state: 'in-progress',
          note: '推进基础骨架',
          updatedAt: '2026-12-10T09:30:00.000Z',
          source: 'manual',
          path: '.scratch/alpha/issues/01-setup.md',
          label: '开发中',
          tone: 'accent',
        },
        '.scratch/alpha/issues/02-api.md': {
          state: 'retired-state',
          note: '历史已删自定义状态备注',
          updatedAt: '2026-12-11T10:15:00.000Z',
          source: 'manual',
          path: '.scratch/alpha/issues/02-api.md',
          label: '旧版待联调',
          tone: 'warn',
        },
        '01-setup.md': {
          state: 'review',
          note: '歧义短键不应自动覆盖',
          updatedAt: '2026-12-12T11:00:00.000Z',
          source: 'manual',
          path: '01-setup.md',
          label: '复核中',
          tone: 'info',
        },
      },
    },
  }, null, 2);
  await writeFileEnsured(legacyOverlayPath, legacyOverlayRaw);

  const workStates = [
    { id: 'in-progress', label: '开发中', tone: 'accent' },
    { id: 'review', label: '复核中', tone: 'info' },
  ];
  await writeFileEnsured(path.join(dataDir, 'deck.json'), JSON.stringify({
    projects: [{ id: 'p1', name: 'Repo', root: projectRoot }],
    workStates,
  }, null, 2));

  const project = { id: 'p1', name: 'Repo', root: projectRoot };
  const catalog = await projectCatalog(project);

  // 1. First preview: zero writes to disk
  const plan1 = await planLegacyOverlayMigration({
    project,
    catalog,
    dataDir,
    userOverlaysDir,
    locale: 'zh-CN',
  });
  assert.equal(plan1.workState.found, true);
  assert.equal(plan1.workState.migratableTickets.length, 2);
  assert.equal(plan1.workState.ambiguousTickets.length, 1);
  assert.equal(plan1.workState.ambiguousTickets[0].rawKey, '01-setup.md');
  assert.equal(plan1.workState.selectionConflicts.length, 0);
  assert.equal(plan1.workState.definitionConflicts.length, 0);
  await assert.rejects(() => fs.access(path.join(projectRoot, '.matt-deck')), /ENOENT/);

  // Validate paired JSONs strictly against protocol parsers
  const parsedDef = parseCustomOverlayDocument(plan1.workState.definitionJson, { fileName: 'work-state.json', scope: 'user' });
  assert.equal(parsedDef.ok, true);
  assert.deepEqual(parsedDef.layer.interactive.autoClearWhen, ['complete', 'cancelled']);
  const parsedState = parseOverlayStateDocument(plan1.workState.stateJson, {
    fileName: 'work-state.deck-state.json',
    expectedLayerId: 'work-state',
  });
  assert.equal(parsedState.ok, true);
  assert.equal(parsedState.tickets.size, 2);
  const retiredRec = parsedState.tickets.get('.scratch/alpha/issues/02-api.md');
  assert.ok(retiredRec);
  assert.deepEqual(retiredRec.selected, ['retired-state']);
  assert.equal(retiredRec.note, '历史已删自定义状态备注');
  assert.equal(retiredRec.updatedAt, '2026-12-11T10:15:00.000Z');
  assert.equal(retiredRec.optionSnapshots['retired-state'].label, '旧版待联调');

  // 2. Export refuses writing inside registered project root
  const refused = await exportLegacyMigrationBundle(plan1, {
    exportDir: path.join(projectRoot, '.matt-deck', 'overlays'),
    protectedRoots: [projectRoot],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'protectedTarget');
  await assert.rejects(() => fs.access(path.join(projectRoot, '.matt-deck')), /ENOENT/);

  // 3. Export to user-chosen external directory succeeds and is idempotent on repeat
  const exported1 = await exportLegacyMigrationBundle(plan1, {
    exportDir,
    protectedRoots: [projectRoot],
  });
  assert.equal(exported1.ok, true);
  assert.ok(exported1.written.some(f => f.endsWith('work-state.json')));
  assert.ok(exported1.written.some(f => f.endsWith('work-state.deck-state.json')));

  const exported2 = await exportLegacyMigrationBundle(plan1, {
    exportDir,
    protectedRoots: [projectRoot],
  });
  assert.equal(exported2.ok, true);
  assert.equal(exported2.written.length, 0, 'repeating export with identical output must be idempotent');
  assert.ok(exported2.unchanged.length >= 2);

  // 4. Simulate user placing paired JSONs into ~/.matt-deck/overlays and project .matt-deck/overlays
  await writeFileEnsured(path.join(userOverlaysDir, 'work-state.json'), plan1.workState.definitionJson);
  await writeFileEnsured(path.join(projectRoot, '.matt-deck', 'overlays', 'work-state.deck-state.json'), plan1.workState.stateJson);

  // Verify workbench loads migrated layer + state with preserved history snapshot label
  const freshCatalog = await projectCatalog(project);
  const userOverlays = await readUserCustomOverlays(userOverlaysDir);
  const overlayStates = await readProjectOverlayStates(projectRoot);
  freshCatalog.overlayStates = overlayStates;
  attachUnifiedTicketOverlays([freshCatalog], { userOverlays });
  const allIssues = freshCatalog.features.flatMap(f => f.issues ?? []);
  const setupIssue = allIssues.find(i => i.path === '.scratch/alpha/issues/01-setup.md');
  const apiIssue = allIssues.find(i => i.path === '.scratch/alpha/issues/02-api.md');
  assert.ok(setupIssue && apiIssue);
  assert.equal(setupIssue.overlays['work-state'].interactive.note, '推进基础骨架');
  assert.equal(apiIssue.overlays['work-state'].interactive.items[0].label, '旧版待联调');
  assert.equal(apiIssue.overlays['work-state'].interactive.items[0].tone, 'neutral');
  assert.equal(apiIssue.overlays['work-state'].interactive.items[0].removed, true);

  // 3b. Export refuses overwriting a differing file already present in exportDir
  const conflictingExportFile = path.join(exportDir, 'work-state.json');
  await writeFileEnsured(conflictingExportFile, '{"custom":"keep-me"}\n');
  const exportedConflict = await exportLegacyMigrationBundle(plan1, {
    exportDir,
    protectedRoots: [projectRoot],
  });
  assert.equal(exportedConflict.ok, true);
  assert.ok(exportedConflict.skippedConflicts.some(p => p.endsWith('work-state.json')));
  assert.equal(await fs.readFile(conflictingExportFile, 'utf8'), '{"custom":"keep-me"}\n');

  // 5. Repeat migration preview after placement: idempotent (alreadyMigrated = 2, migratable = 0) and flags existing definition conflict
  const planRepeat = await planLegacyOverlayMigration({
    project,
    catalog: freshCatalog,
    dataDir,
    userOverlaysDir,
    locale: 'zh-CN',
  });
  assert.equal(planRepeat.workState.alreadyMigrated.length, 2);
  assert.equal(planRepeat.workState.migratableTickets.length, 0);
  assert.equal(planRepeat.workState.selectionConflicts.length, 0);
  assert.equal(planRepeat.workState.definitionConflicts.length, 1);

  // 6. Existing different selection in target state file is NEVER overwritten
  const modifiedState = JSON.parse(plan1.workState.stateJson);
  modifiedState.tickets['.scratch/alpha/issues/01-setup.md'] = {
    selected: ['review'],
    note: '新选择不可被旧数据覆盖',
    updatedAt: '2026-12-29T12:00:00.000Z',
    optionSnapshots: { review: { label: '复核中', tone: 'info' } },
  };
  await writeFileEnsured(
    path.join(projectRoot, '.matt-deck', 'overlays', 'work-state.deck-state.json'),
    JSON.stringify(modifiedState, null, 2) + '\n',
  );
  const planConflict = await planLegacyOverlayMigration({
    project,
    catalog: freshCatalog,
    dataDir,
    userOverlaysDir,
    locale: 'zh-CN',
  });
  assert.equal(planConflict.workState.selectionConflicts.length, 1);
  assert.equal(planConflict.workState.selectionConflicts[0].path, '.scratch/alpha/issues/01-setup.md');
  const mergedAfterConflict = JSON.parse(planConflict.workState.stateJson);
  assert.deepEqual(mergedAfterConflict.tickets['.scratch/alpha/issues/01-setup.md'].selected, ['review']);
  assert.equal(mergedAfterConflict.tickets['.scratch/alpha/issues/01-setup.md'].note, '新选择不可被旧数据覆盖');

  // 7. Original legacy file remains byte-for-byte unchanged
  assert.equal(await fs.readFile(legacyOverlayPath, 'utf8'), legacyOverlayRaw);
});

test('migration refuses to overwrite corrupted or unknown-version target state file', async t => {
  const dir = await mkTempDir('matt-legacy-corrupt-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const projectRoot = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  await createTempMultiSpecProject(projectRoot);

  await writeFileEnsured(path.join(dataDir, 'ticket-overlay.json'), JSON.stringify({
    version: 1,
    projects: {
      p1: {
        '.scratch/alpha/issues/01-setup.md': {
          state: 'in-progress',
          note: 'old',
          updatedAt: '2026-12-10T09:30:00.000Z',
          source: 'manual',
          path: '.scratch/alpha/issues/01-setup.md',
        },
      },
    },
  }, null, 2));

  const corruptedTarget = path.join(projectRoot, '.matt-deck', 'overlays', 'work-state.deck-state.json');
  await writeFileEnsured(corruptedTarget, '{ broken json');

  const project = { id: 'p1', name: 'Repo', root: projectRoot };
  const catalog = await projectCatalog(project);
  const plan = await planLegacyOverlayMigration({ project, catalog, dataDir, locale: 'zh-CN' });

  assert.equal(plan.workState.found, true);
  assert.ok(plan.workState.stateFileError, 'corrupted target state file must block state migration');
  assert.equal(plan.workState.stateJson, '', 'must not emit replacement state JSON when target is corrupted');
  assert.equal(await fs.readFile(corruptedTarget, 'utf8'), '{ broken json');
});

test('README and deployment docs stay aligned in Chinese and English without legacy in-progress conflicts', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const [readmeEn, readmeZh, deployEn, deployZh] = await Promise.all([
    fs.readFile(path.join(root, 'README.md'), 'utf8'),
    fs.readFile(path.join(root, 'README.zh-CN.md'), 'utf8'),
    fs.readFile(path.join(root, 'docs', 'deployment.md'), 'utf8'),
    fs.readFile(path.join(root, 'docs', 'deployment.zh-CN.md'), 'utf8'),
  ]);

  assert.doesNotMatch(readmeEn, /Local "In Progress" Ticket Overlay/i);
  assert.doesNotMatch(readmeEn, /only write-back entry point is explicit human acceptance/i);
  assert.match(readmeEn, /\.deck-state\.json/);

  assert.doesNotMatch(readmeZh, /票据「开发中」标记：/);
  assert.doesNotMatch(readmeZh, /项目文件的唯一写入入口是桌面票详情的人工验收登记/);
  assert.match(readmeZh, /\.deck-state\.json/);

  assert.doesNotMatch(deployEn, /sole write path into registered project files/i);
  assert.match(deployEn, /\.deck-state\.json/);

  assert.doesNotMatch(deployZh, /是唯一写入项目文件的入口/);
  assert.match(deployZh, /\.deck-state\.json/);
});

test('browser guide stays strictly read-only while desktop main and preload expose trusted migration IPC guards', async () => {
  setLocale('zh-CN');
  const browserHtml = customOverlayGuideDialogMarkup({
    project: { id: 'p1', name: 'Demo' },
    diagnostics: [],
    locale: 'zh-CN',
    desktopCapable: false,
  });
  assert.doesNotMatch(browserHtml, /data-overlay-migration-preview/);
  assert.match(browserHtml, /浏览器模式保持严格只读/);

  const root = path.resolve(import.meta.dirname, '..');
  const [mainSrc, preloadSrc] = await Promise.all([
    fs.readFile(path.join(root, 'desktop', 'main.mjs'), 'utf8'),
    fs.readFile(path.join(root, 'desktop', 'preload.cjs'), 'utf8'),
  ]);
  assert.match(mainSrc, /matt:preview-legacy-overlay-migration/);
  assert.match(mainSrc, /matt:export-legacy-overlay-migration/);
  assert.match(preloadSrc, /previewLegacyOverlayMigration/);
  assert.match(preloadSrc, /exportLegacyOverlayMigration/);
});


test('migration export refuses linked subdirectories and never replaces a concurrent export', async t => {
  const base = await mkTempDir('deck-bundle-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const projectRoot = path.join(base, 'project');
  const exportDir = path.join(base, 'export');
  await fs.mkdir(projectRoot);
  await fs.mkdir(exportDir);
  const plan = { projectRoot, readOnly: { items: [{ layerId: 'qa', convertedJson: '{}' }] } };
  const link = path.join(exportDir, 'readonly');
  await fs.symlink(projectRoot, link, process.platform === 'win32' ? 'junction' : 'dir');
  const result = await exportLegacyMigrationBundle(plan, { exportDir });
  assert.deepEqual(await fs.readdir(projectRoot), []);
  assert.equal(result.written.length, 0);
  await fs.unlink(link);
  const results = await Promise.all([plan, plan].map(p => exportLegacyMigrationBundle(p, { exportDir })));
  assert.equal(results.flatMap(r => r.written).length, 1);
  assert.equal(await fs.readFile(path.join(link, 'qa.json'), 'utf8'), '{}');
});

test('legacy lookup stays below the real application data directory', async t => {
  const base = await mkTempDir('deck-legacy-boundary-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'repo');
  const dataDir = path.join(base, 'data');
  await createTempMultiSpecProject(root);
  await fs.mkdir(dataDir);
  const elsewhere = path.join(base, 'elsewhere');
  await writeFileEnsured(path.join(elsewhere, 'p1', 'outside.json'), JSON.stringify({ id: 'outside', tickets: {} }));
  await fs.symlink(elsewhere, path.join(dataDir, 'overlays'), process.platform === 'win32' ? 'junction' : 'dir');
  const catalog = await projectCatalog({ root, id: 'p1' });
  for (const id of ['p1', '../../elsewhere/p1']) {
    const preview = await planLegacyOverlayMigration({ project: { root, id }, catalog, dataDir });
    assert.deepEqual(preview.readOnly.items, []);
  }
});
