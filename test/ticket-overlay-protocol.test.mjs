import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRouter } from '../routes.mjs';
import {
  OVERLAY_CARD_MAX_BADGES,
  OVERLAY_LAYER_ASSESSMENT,
  attachUnifiedTicketOverlays,
  buildAssessmentDiagnostic,
  isRuntimeOverlayStateFile,
  isSafeOverlayLayerId,
  parseCustomOverlayDocument,
  sanitizeOverlayDiagnostic,
  sanitizeOverlayEntry,
  sanitizeOverlayLayer,
  sanitizeOverlayText,
} from '../ticket-overlay-protocol.mjs';

const sha256 = text => createHash('sha256').update(text.trim(), 'utf8').digest('hex');

async function makeTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function createAssessedProject(t, { withAssessment = true, specHashOverride = null, ticketHashOverride = null, invalidJson = false } = {}) {
  const base = await makeTempDir(t, 'matt-deck-unified-overlay-');
  const projectRoot = path.join(base, 'repo');
  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const featureDir = path.join(projectRoot, '.scratch', 'alpha');
  const issuesDir = path.join(featureDir, 'issues');
  const explorationDir = path.join(projectRoot, '.scratch', 'explore-map', 'issues');
  await fs.mkdir(issuesDir, { recursive: true });
  await fs.mkdir(explorationDir, { recursive: true });

  const specText = '# 规格甲\n\n## 问题陈述\n\n说明文本。\n';
  const ticket1Text = '# 实施任务一\n\n**Status:** ready-for-agent\n\n## 验收标准\n\n- [ ] 完成第一项\n';
  const ticket2Text = '# 实施任务二\n\n**Status:** ready-for-agent\n\n## 验收标准\n\n- [x] 已完成项\n';
  const exploreMapText = '# 探索地图\n\n## 当前唯一下一步\n\n继续探索。\n';
  const exploreTicketText = '# 探索卡片一\n\n**Status:** ready-for-agent\n\n## 验收标准\n\n- [ ] 验证假设\n';

  await fs.writeFile(path.join(featureDir, 'spec.md'), specText, 'utf8');
  await fs.writeFile(path.join(issuesDir, '01-first.md'), ticket1Text, 'utf8');
  await fs.writeFile(path.join(issuesDir, '02-done.md'), ticket2Text, 'utf8');
  await fs.writeFile(path.join(projectRoot, '.scratch', 'explore-map', 'map.md'), exploreMapText, 'utf8');
  await fs.writeFile(path.join(explorationDir, '01-probe.md'), exploreTicketText, 'utf8');

  if (withAssessment) {
    if (invalidJson) {
      await fs.writeFile(path.join(featureDir, 'assessment.json'), '{bad json', 'utf8');
    } else {
      const assessment = {
        schemaVersion: 1,
        rubricVersion: 3,
        spec: 'spec.md',
        specHash: specHashOverride ?? sha256(specText),
        assessedAt: '2026-12-26T09:30:00Z',
        tickets: {
          'issues/01-first.md': {
            sourceHash: ticketHashOverride ?? sha256('# 实施任务一\n\n\n## 验收标准\n\n- [ ] 完成第一项'),
            difficulty: {
              dimensions: { scope: 2, logic: 1, uncertainty: 1, compatibility: 1, verification: 1 },
              score: 6,
              stars: 4,
              rationale: '涉及 <protocol> 抽象与跨模块联动',
            },
            risk: 'medium',
            riskReason: '需要守住路径边界与零写入约束',
            visibility: 'direct',
            independentDelivery: true,
            checkpoint: 'recommended',
            capabilities: ['协议设计', '边界校验'],
            outcome: '输出统一纯数据附加层结构',
            manualChecks: ['核对徽章上限', '核对纯文本转义 <script>alert(1)</script>'],
          },
          'issues/02-done.md': {
            sourceHash: sha256('# 实施任务二\n\n\n## 验收标准\n\n- [ ] 已完成项'),
            difficulty: {
              dimensions: { scope: 1, logic: 0, uncertainty: 0, compatibility: 0, verification: 1 },
              score: 2,
              stars: 2,
              rationale: '常规校验',
            },
            risk: 'low',
            riskReason: '范围可控',
            visibility: 'internal',
            independentDelivery: true,
            checkpoint: 'none',
            capabilities: ['单测'],
            outcome: '单测通过',
            manualChecks: ['运行单测'],
          },
        },
      };
      await fs.writeFile(path.join(featureDir, 'assessment.json'), JSON.stringify(assessment, null, 2), 'utf8');
    }
  }

  const configPath = path.join(base, 'deck.json');
  const overlayPath = path.join(base, 'ticket-overlay.json');
  await fs.writeFile(configPath, JSON.stringify({
    projects: [{ id: 'proj-alpha', name: 'Alpha', root: projectRoot }],
    handoffs: [],
  }), 'utf8');

  const route = createRouter({ configPath, userOverlaysDir, ticketOverlayPath: overlayPath });
  return { base, projectRoot, configPath, overlayPath, userOverlaysDir, route };
}

test('sanitizeOverlayEntry enforces closed enums, badge cap, plain-text normalization and blocks interactive injection', () => {
  assert.equal(sanitizeOverlayText('  a\r\n\t\x00b  '), 'a b');
  assert.equal(sanitizeOverlayText('<b>raw</b>', { maxLength: 50 }), '<b>raw</b>');

  assert.equal(isSafeOverlayLayerId('focus-1'), true);
  assert.equal(isSafeOverlayLayerId('assessment'), false);
  assert.equal(isSafeOverlayLayerId('__proto__'), false);
  assert.equal(isSafeOverlayLayerId('../escape'), false);
  assert.equal(isRuntimeOverlayStateFile('focus.deck-state.json'), true);
  assert.equal(isRuntimeOverlayStateFile('focus.DECK-STATE.JSON'), true);
  assert.equal(isRuntimeOverlayStateFile('focus.json'), false);

  const layer = sanitizeOverlayLayer({ id: 'custom-1', label: '自定义层', defaultEnabled: 1, kind: 'unknown-kind', source: 'user' });
  assert.deepEqual(layer, { id: 'custom-1', label: '自定义层', defaultEnabled: true, kind: 'custom', source: 'user' });

  const diag = sanitizeOverlayDiagnostic({ layerId: 'assessment', tone: 'purple', text: '需要复核\n原因' });
  assert.deepEqual(diag, { layerId: 'assessment', tone: 'warn', text: '需要复核 原因' });
  assert.deepEqual(
    buildAssessmentDiagnostic({ status: 'stale', reason: 'map' }, 'zh-CN'),
    { layerId: OVERLAY_LAYER_ASSESSMENT, tone: 'warn', text: '实施票评估待复核：探索地图已变化。' },
  );
  assert.deepEqual(
    buildAssessmentDiagnostic({ status: 'stale', reason: 'map' }, 'en'),
    { layerId: OVERLAY_LAYER_ASSESSMENT, tone: 'warn', text: 'Ticket assessment needs review: exploration map has changed.' },
  );

  const entry = sanitizeOverlayEntry({
    active: { label: '本周重点', tone: 'invalid-tone', tooltip: '备注\n第二行' },
    badges: [
      { label: '一', tone: 'neutral' },
      { label: '二', tone: 'info' },
      { label: '三', tone: 'danger' },
      { label: '四（应截断）', tone: 'warn' },
    ],
    dockInteractive: { kind: 'in-progress', active: true, label: '试图注入交互控件' },
    dockSections: [
      { title: '空块', kv: [] },
      {
        title: '有效块',
        kv: [{ label: '键', value: '值 <tag>', tone: 'bad-tone' }],
        list: ['条目一', '   '],
        ordered: true,
      },
    ],
  });

  assert.equal(entry.active.tone, 'accent');
  assert.equal(entry.active.tooltip, '备注 第二行');
  assert.equal(entry.badges.length, OVERLAY_CARD_MAX_BADGES);
  assert.equal(entry.dockInteractive, undefined);
  assert.equal(entry.dockSections.length, 1);
  assert.deepEqual(entry.dockSections[0], {
    title: '有效块',
    kv: [{ label: '键', value: '值 <tag>' }],
    list: ['条目一'],
    ordered: true,
  });
});

test('empty isolated user dir creates nothing, exposes zero default interactive layers and retires legacy endpoints', async t => {
  const { base, projectRoot, configPath, userOverlaysDir, overlayPath } = await createAssessedProject(t, { withAssessment: false });
  const legacyConfig = JSON.stringify({
    projects: [{ id: 'proj-alpha', name: 'Alpha', root: projectRoot }],
    handoffs: [],
    workStates: [{ id: 'waiting-api', label: '待联调', tone: 'warn' }],
  });
  await fs.writeFile(configPath, legacyConfig, 'utf8');
  const legacyMarks = JSON.stringify({
    version: 1,
    projects: { 'proj-alpha': { '.scratch/alpha/issues/01-first.md': { state: 'waiting-api', note: '旧备注' } } },
  });
  await fs.writeFile(overlayPath, legacyMarks, 'utf8');

  // Legacy feature-side and app-data overlay directories must be ignored.
  const retiredFeatureDir = path.join(projectRoot, '.scratch', 'alpha', 'overlays');
  const retiredLocalDir = path.join(base, 'overlays', 'proj-alpha');
  await fs.mkdir(retiredFeatureDir, { recursive: true });
  await fs.mkdir(retiredLocalDir, { recursive: true });
  await fs.writeFile(path.join(retiredFeatureDir, 'legacy-feat.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'legacy-feat',
    label: '旧规格层',
    tickets: { 'issues/01-first.md': { badges: ['不应扫描'] } },
  }), 'utf8');
  await fs.writeFile(path.join(retiredLocalDir, 'legacy-local.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'legacy-local',
    label: '旧本机层',
    tickets: { '.scratch/alpha/issues/01-first.md': { badges: ['不应扫描'] } },
  }), 'utf8');

  const route = createRouter({ configPath, userOverlaysDir, ticketOverlayPath: overlayPath });
  const deck = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  assert.equal(deck.workStates, undefined);
  const project = deck.projects[0];
  assert.deepEqual(project.overlayLayers, []);
  const issue1 = project.features.find(f => f.id === '.scratch/alpha').issues.find(i => i.path === '.scratch/alpha/issues/01-first.md');
  assert.equal(issue1.status, 'ready-for-agent');
  assert.equal(issue1.ready, true);
  assert.equal(issue1.overlays, undefined);
  assert.equal(issue1.inProgress, undefined);

  // Neither user overlays nor project overlays dir was created.
  await assert.rejects(fs.access(userOverlaysDir));
  await assert.rejects(fs.access(path.join(projectRoot, '.matt-deck')));

  // Legacy files remain byte-for-byte untouched.
  assert.equal(await fs.readFile(configPath, 'utf8'), legacyConfig);
  assert.equal(await fs.readFile(overlayPath, 'utf8'), legacyMarks);

  // Retired work-state and in-progress endpoints return 404.
  for (const [method, pathname] of [
    ['PUT', '/api/ticket-in-progress'],
    ['POST', '/api/ticket-in-progress/clear'],
    ['PUT', '/api/work-states'],
  ]) {
    const res = await route({
      method,
      pathname,
      contentType: 'application/json',
      rawBody: JSON.stringify({ projectId: 'proj-alpha', path: '.scratch/alpha/issues/01-first.md' }),
    });
    assert.equal(res.status, 404, `${method} ${pathname} must return 404`);
  }
});

test('/api/deck emits assessment layer independently without any default in-progress layer', async t => {
  const { projectRoot, route } = await createAssessedProject(t);
  const ticket1Path = '.scratch/alpha/issues/01-first.md';
  const beforeTicket1 = await fs.readFile(path.join(projectRoot, ticket1Path), 'utf8');

  const zhRes = await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' });
  assert.equal(zhRes.status, 200);
  const project = JSON.parse(zhRes.body).projects[0];
  assert.deepEqual(
    project.overlayLayers.map(layer => ({ id: layer.id, kind: layer.kind, source: layer.source, defaultEnabled: layer.defaultEnabled })),
    [{ id: OVERLAY_LAYER_ASSESSMENT, kind: 'companion-readonly', source: 'builtin', defaultEnabled: true }],
  );
  assert.equal(project.overlayLayers[0].label, '票据评估');

  const alphaFeature = project.features.find(f => f.id === '.scratch/alpha');
  assert.equal(alphaFeature.overlayDiagnostics, undefined);
  const issue1 = alphaFeature.issues.find(i => i.path === ticket1Path);
  const assessOverlay = issue1.overlays[OVERLAY_LAYER_ASSESSMENT];
  assert.equal(assessOverlay.badges.length, 3);
  assert.deepEqual(assessOverlay.badges.map(b => b.tone), ['neutral', 'warn', 'info']);
  assert.equal(assessOverlay.dockSections.length, 3);
  assert.equal(assessOverlay.dockSections[0].title, '实施票评估');
  assert.ok(assessOverlay.dockSections[0].kv.some(row => row.value.includes('<protocol>')));
  assert.ok(assessOverlay.dockSections[2].list[1].includes('<script>alert(1)</script>'));

  const enRes = await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'en' });
  const enProject = JSON.parse(enRes.body).projects[0];
  assert.equal(enProject.overlayLayers[0].label, 'Ticket assessments');
  assert.equal(await fs.readFile(path.join(projectRoot, ticket1Path), 'utf8'), beforeTicket1);
});

test('stale ticket, stale spec and invalid assessment map to safe diagnostics without leaking paths', async t => {
  const partial = await createAssessedProject(t, { ticketHashOverride: '0'.repeat(64) });
  const partialDeck = JSON.parse((await partial.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const partialFeature = partialDeck.projects[0].features.find(f => f.id === '.scratch/alpha');
  assert.equal(partialFeature.overlayDiagnostics, undefined);
  const staleIssue = partialFeature.issues.find(i => i.path === '.scratch/alpha/issues/01-first.md');
  assert.deepEqual(staleIssue.overlays[OVERLAY_LAYER_ASSESSMENT].badges, [{ label: '评估待复核', tone: 'warn' }]);
  assert.equal(staleIssue.overlays[OVERLAY_LAYER_ASSESSMENT].dockSections[0].notice.tone, 'warn');

  const staleSpec = await createAssessedProject(t, { specHashOverride: 'f'.repeat(64) });
  const staleSpecDeck = JSON.parse((await staleSpec.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const staleSpecFeature = staleSpecDeck.projects[0].features.find(f => f.id === '.scratch/alpha');
  assert.equal(staleSpecFeature.overlayDiagnostics.length, 1);
  assert.equal(staleSpecFeature.overlayDiagnostics[0].layerId, OVERLAY_LAYER_ASSESSMENT);
  assert.equal(staleSpecFeature.overlayDiagnostics[0].tone, 'warn');
  assert.ok(!staleSpecFeature.overlayDiagnostics[0].text.includes(staleSpec.projectRoot));

  const invalid = await createAssessedProject(t, { invalidJson: true });
  const invalidDeck = JSON.parse((await invalid.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const invalidFeature = invalidDeck.projects[0].features.find(f => f.id === '.scratch/alpha');
  assert.equal(invalidFeature.overlayDiagnostics.length, 1);
  assert.equal(invalidFeature.overlayDiagnostics[0].tone, 'danger');
  assert.ok(!invalidFeature.overlayDiagnostics[0].text.includes(invalid.projectRoot));

  const plain = await createAssessedProject(t, { withAssessment: false });
  const plainDeck = JSON.parse((await plain.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  assert.deepEqual(plainDeck.projects[0].overlayLayers, []);
});

test('two-tier discovery overrides whole definitions per project, matches strictly by project-relative path, isolates new specs and ignores runtime state files', async t => {
  const base = await makeTempDir(t, 'matt-deck-two-tier-');
  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const projA = path.join(base, 'proj-a');
  const projB = path.join(base, 'proj-b');
  await fs.mkdir(userOverlaysDir, { recursive: true });
  for (const root of [projA, projB]) {
    await fs.mkdir(path.join(root, '.scratch', 'alpha', 'issues'), { recursive: true });
    await fs.mkdir(path.join(root, '.scratch', 'beta', 'issues'), { recursive: true });
    await fs.writeFile(path.join(root, '.scratch', 'alpha', 'spec.md'), '# Alpha\n', 'utf8');
    await fs.writeFile(path.join(root, '.scratch', 'alpha', 'issues', '01-same.md'), '# 同名票甲\n\n**Status:** ready-for-agent\n', 'utf8');
    await fs.writeFile(path.join(root, '.scratch', 'beta', 'spec.md'), '# Beta\n', 'utf8');
    await fs.writeFile(path.join(root, '.scratch', 'beta', 'issues', '01-same.md'), '# 同名票乙\n\n**Status:** ready-for-agent\n', 'utf8');
  }

  // User-level definition covers both alpha and beta with project-relative keys.
  const userDefPath = path.join(userOverlaysDir, 'focus.json');
  const userDefContent = JSON.stringify({
    schemaVersion: 1,
    id: 'focus',
    label: '全局关注',
    defaultEnabled: true,
    tickets: {
      '.scratch/alpha/issues/01-same.md': {
        badges: [{ label: '全局甲', tone: 'info' }],
        tooltipLines: ['来自用户级'],
        dockInteractive: { kind: 'in-progress', active: true, label: '禁止注入' },
      },
      '.scratch/beta/issues/01-same.md': {
        badges: [{ label: '全局乙', tone: 'neutral' }],
      },
      // Short/basename keys must NOT match!
      'issues/01-same.md': { badges: ['不应命中'] },
      '01-same.md': { badges: ['不应命中'] },
    },
  });
  await fs.writeFile(userDefPath, userDefContent, 'utf8');

  // Project A overrides `focus` completely (only annotating beta; alpha must NOT fall back to user definition!).
  const projADir = path.join(projA, '.matt-deck', 'overlays');
  await fs.mkdir(projADir, { recursive: true });
  const projDefPath = path.join(projADir, 'focus.json');
  const projDefContent = JSON.stringify({
    schemaVersion: 1,
    id: 'focus',
    label: '项目关注',
    defaultEnabled: true,
    tickets: {
      '.scratch/beta/issues/01-same.md': {
        badges: [{ label: '项目乙', tone: 'warn' }],
        tooltipLines: ['来自项目级'],
        dockSections: [{ title: '项目详情', kv: [{ label: '来源', value: '项目覆盖' }] }],
      },
      '.scratch/gamma/issues/01-same.md': {
        badges: [{ label: '新规格自动生效', tone: 'accent' }],
      },
    },
  });
  await fs.writeFile(projDefPath, projDefContent, 'utf8');

  // Runtime state file must NEVER be parsed as a definition or emit diagnostics even when malformed.
  await fs.writeFile(path.join(projADir, 'focus.deck-state.json'), '{broken runtime state', 'utf8');
  await fs.writeFile(path.join(userOverlaysDir, 'other.deck-state.json'), JSON.stringify({ id: 'runtime-leak', tickets: {} }), 'utf8');

  const configPath = path.join(base, 'deck.json');
  await fs.writeFile(configPath, JSON.stringify({
    projects: [
      { id: 'proj-a', name: 'A', root: projA },
      { id: 'proj-b', name: 'B', root: projB },
    ],
    handoffs: [],
  }), 'utf8');

  const route = createRouter({ configPath, userOverlaysDir });
  const readDeck = async () => JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const deck1 = await readDeck();

  const a = deck1.projects.find(p => p.id === 'proj-a');
  const b = deck1.projects.find(p => p.id === 'proj-b');
  const findIssue = (proj, rel) => proj.features.flatMap(f => f.issues).find(i => i.path === rel);

  // Project A sees `source: 'project'` and wholesale override (alpha is empty, beta is project-level).
  assert.deepEqual(a.overlayLayers.map(l => ({ id: l.id, label: l.source + ':' + l.label })), [
    { id: 'focus', label: 'project:项目关注' },
  ]);
  assert.equal(findIssue(a, '.scratch/alpha/issues/01-same.md').overlays?.focus, undefined);
  assert.deepEqual(findIssue(a, '.scratch/beta/issues/01-same.md').overlays.focus.badges, [{ label: '项目乙', tone: 'warn' }]);
  assert.equal(findIssue(a, '.scratch/beta/issues/01-same.md').overlays.focus.dockSections[0].title, '项目详情');

  // Project B keeps `source: 'user'` independently and never receives injected dockInteractive.
  assert.deepEqual(b.overlayLayers.map(l => ({ id: l.id, label: l.source + ':' + l.label })), [
    { id: 'focus', label: 'user:全局关注' },
  ]);
  const bAlpha = findIssue(b, '.scratch/alpha/issues/01-same.md').overlays.focus;
  assert.deepEqual(bAlpha.badges, [{ label: '全局甲', tone: 'info' }]);
  assert.equal(bAlpha.dockInteractive, undefined);
  assert.deepEqual(findIssue(b, '.scratch/beta/issues/01-same.md').overlays.focus.badges, [{ label: '全局乙', tone: 'neutral' }]);

  // Malformed runtime state files never produce diagnostics or layers.
  assert.ok(!(a.overlayDiagnostics ?? []).some(d => d.text.includes('deck-state')));
  assert.ok(!(b.overlayDiagnostics ?? []).some(d => d.text.includes('deck-state')));

  // Adding a new spec `gamma` immediately reuses project A's existing definition.
  await fs.mkdir(path.join(projA, '.scratch', 'gamma', 'issues'), { recursive: true });
  await fs.writeFile(path.join(projA, '.scratch', 'gamma', 'spec.md'), '# Gamma\n', 'utf8');
  await fs.writeFile(path.join(projA, '.scratch', 'gamma', 'issues', '01-same.md'), '# 同名票丙\n\n**Status:** ready-for-agent\n', 'utf8');
  const deck2 = await readDeck();
  const a2 = deck2.projects.find(p => p.id === 'proj-a');
  assert.deepEqual(findIssue(a2, '.scratch/gamma/issues/01-same.md').overlays.focus.badges, [{ label: '新规格自动生效', tone: 'accent' }]);

  // Definition files remain byte-identical.
  assert.equal(await fs.readFile(userDefPath, 'utf8'), userDefContent);
  assert.equal(await fs.readFile(projDefPath, 'utf8'), projDefContent);
});

test('duplicate ids, invalid definitions, unreadable entries and escaping symlinks produce locatable diagnostics without breaking valid layers', async t => {
  const base = await makeTempDir(t, 'matt-deck-overlay-diags-');
  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const projectRoot = path.join(base, 'repo');
  const projectOverlaysDir = path.join(projectRoot, '.matt-deck', 'overlays');
  const outsideFile = path.join(base, 'outside.json');
  await fs.mkdir(userOverlaysDir, { recursive: true });
  await fs.mkdir(projectOverlaysDir, { recursive: true });
  await fs.mkdir(path.join(projectRoot, '.scratch', 'alpha', 'issues'), { recursive: true });
  await fs.writeFile(path.join(projectRoot, '.scratch', 'alpha', 'spec.md'), '# Alpha\n', 'utf8');
  await fs.writeFile(path.join(projectRoot, '.scratch', 'alpha', 'issues', '01-first.md'), '# 一\n\n**Status:** ready-for-agent\n', 'utf8');
  await fs.writeFile(outsideFile, JSON.stringify({ schemaVersion: 1, id: 'escaped', label: '越界', tickets: {} }), 'utf8');

  // Same-tier duplicate id in project dir (a.json wins, b.json diagnosed without merging).
  await fs.writeFile(path.join(projectOverlaysDir, 'a-dup.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'dup',
    label: '保留层',
    tickets: { '.scratch/alpha/issues/01-first.md': { badges: ['胜出'] } },
  }), 'utf8');
  await fs.writeFile(path.join(projectOverlaysDir, 'b-dup.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'dup',
    label: '冲突层',
    tickets: { '.scratch/alpha/issues/01-first.md': { badges: ['冲突'] } },
  }), 'utf8');

  // Invalid JSON, invalid explicit id, invalid field, directory masquerading as .json.
  await fs.writeFile(path.join(projectOverlaysDir, 'broken.json'), '{not-json', 'utf8');
  await fs.writeFile(path.join(projectOverlaysDir, 'bad-id.json'), JSON.stringify({ schemaVersion: 1, id: '../evil', label: '非法', tickets: {} }), 'utf8');
  await fs.writeFile(path.join(projectOverlaysDir, 'bad-field.json'), JSON.stringify({ schemaVersion: 1, id: 'ok-id', label: '坏字段', defaultEnabled: 'yes', tickets: {} }), 'utf8');
  await fs.mkdir(path.join(projectOverlaysDir, 'dir-as-file.json'));

  // Escaping symlink file in project overlays dir.
  let symlinkCreated = false;
  try {
    await fs.symlink(outsideFile, path.join(projectOverlaysDir, 'escape.json'), 'file');
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow file symlinks; test directly via directory junction or parser below.
  }

  // Also add a valid user-level layer to ensure diagnostics never break valid layers.
  await fs.writeFile(path.join(userOverlaysDir, 'valid-user.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'valid-user',
    label: '有效全局层',
    tickets: { '.scratch/alpha/issues/01-first.md': { badges: [{ label: '正常显示', tone: 'info' }] } },
  }), 'utf8');

  const configPath = path.join(base, 'deck.json');
  await fs.writeFile(configPath, JSON.stringify({
    projects: [{ id: 'proj-alpha', name: 'Alpha', root: projectRoot }],
    handoffs: [],
  }), 'utf8');

  const route = createRouter({ configPath, userOverlaysDir });
  const deck = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const project = deck.projects[0];
  const issue = project.features[0].issues[0];

  assert.deepEqual(project.overlayLayers.map(l => l.id), ['valid-user', 'dup']);
  assert.deepEqual(issue.overlays['valid-user'].badges, [{ label: '正常显示', tone: 'info' }]);
  assert.deepEqual(issue.overlays.dup.badges, [{ label: '胜出', tone: 'neutral' }]);

  const texts = (project.overlayDiagnostics ?? []).map(d => d.text);
  assert.ok(texts.some(text => text.includes('b-dup.json') && text.includes('a-dup.json') && text.includes('dup')));
  assert.ok(texts.some(text => text.includes('broken.json')));
  assert.ok(texts.some(text => text.includes('bad-id.json')));
  assert.ok(texts.some(text => text.includes('bad-field.json')));
  assert.ok(texts.some(text => text.includes('dir-as-file.json')));
  if (symlinkCreated) {
    assert.ok(texts.some(text => text.includes('escape.json')));
  }
  for (const text of texts) {
    assert.ok(!text.includes(projectRoot), 'diagnostic must not leak project root');
    assert.ok(!text.includes(base), 'diagnostic must not leak host path');
  }

  // Test escaping directory junction for `.matt-deck/overlays` (works without admin on Windows).
  const junctionRoot = path.join(base, 'junction-repo');
  const externalOverlays = path.join(base, 'external-overlays');
  await fs.mkdir(externalOverlays, { recursive: true });
  await fs.writeFile(path.join(externalOverlays, 'leak.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'leak',
    label: '越界目录',
    tickets: {},
  }), 'utf8');
  await fs.mkdir(path.join(junctionRoot, '.matt-deck'), { recursive: true });
  await fs.mkdir(path.join(junctionRoot, '.scratch', 'alpha', 'issues'), { recursive: true });
  await fs.writeFile(path.join(junctionRoot, '.scratch', 'alpha', 'spec.md'), '# J\n', 'utf8');
  await fs.writeFile(path.join(junctionRoot, '.scratch', 'alpha', 'issues', '01-j.md'), '# J1\n\n**Status:** ready-for-agent\n', 'utf8');
  await fs.symlink(externalOverlays, path.join(junctionRoot, '.matt-deck', 'overlays'), process.platform === 'win32' ? 'junction' : 'dir');

  await fs.writeFile(configPath, JSON.stringify({
    projects: [{ id: 'proj-j', name: 'J', root: junctionRoot }],
    handoffs: [],
  }), 'utf8');
  const jDeck = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const jProject = jDeck.projects[0];
  assert.ok(!jProject.overlayLayers.some(l => l.id === 'leak'));
  assert.ok((jProject.overlayDiagnostics ?? []).some(d => d.text.includes('.matt-deck/overlays')));

  // Direct parser check for reserved id and empty label.
  assert.equal(parseCustomOverlayDocument(JSON.stringify({ id: 'assessment', tickets: {} })).ok, false);
  assert.equal(parseCustomOverlayDocument(JSON.stringify({ id: 'valid', label: '   ', tickets: {} })).ok, false);
  assert.equal(parseCustomOverlayDocument(JSON.stringify({ id: 'valid', label: 'OK', tickets: { a: { dockInteractive: { kind: 'in-progress', active: true } } } })).skippedInvalid, 1);
});

test('attachUnifiedTicketOverlays cleanly handles empty project catalogs without inventing defaults', () => {
  const projects = [{
    id: 'p1',
    features: [{
      id: '.scratch/f1',
      issues: [{ path: '.scratch/f1/issues/01.md', complete: false, cancelled: false }],
    }],
  }];
  attachUnifiedTicketOverlays(projects, { locale: 'zh-CN' });
  assert.deepEqual(projects[0].overlayLayers, []);
  assert.equal(projects[0].features[0].issues[0].overlays, undefined);
});

test('demo project ships a built-in read-only overlay sample under .matt-deck/overlays/ discovered automatically', async t => {
  const base = await makeTempDir(t, 'matt-deck-demo-overlay-');
  const configPath = path.join(base, 'deck.json');
  const demoRoot = path.join(base, 'demo');
  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const route = createRouter({ configPath, demoRoot, userOverlaysDir, defaultProjectsEnv: '[]' });

  const demoRes = await route({
    method: 'POST',
    pathname: '/api/projects/demo',
    contentType: 'application/json',
    rawBody: JSON.stringify({ locale: 'zh-CN' }),
  });
  assert.equal(demoRes.status, 200);
  const deck = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const demoProject = deck.projects[0];
  assert.ok(demoProject.overlayLayers.some(l => l.id === 'sprint-plan' && l.label === '迭代排期' && l.source === 'project'));
  const reading = demoProject.features.find(f => f.id === '.scratch/reading-list');
  const ticket2 = reading.issues.find(i => i.path.endsWith('02-render-reading-list.md'));
  assert.equal(ticket2.overlays['sprint-plan'].active.label, '本周重点');
  assert.equal(ticket2.overlays['sprint-plan'].badges[0].label, 'P0');
  await assert.rejects(fs.access(path.join(demoRoot, '.scratch', 'reading-list', 'overlays')));
});

test('项目定义整层覆盖用户定义，浏览目录不清理旧标记', async t => {
  const { base, projectRoot, configPath, overlayPath } = await createAssessedProject(t, { withAssessment: false });
  const userOverlaysDir = path.join(base, 'user', '.matt-deck', 'overlays');
  const projectDir = path.join(projectRoot, '.matt-deck', 'overlays');
  const old = JSON.stringify({ version: 1, projects: { removed: { 'gone.md': { state: 'in-progress' } } } });
  await fs.writeFile(overlayPath, old);
  const route = createRouter({ configPath, userOverlaysDir, ticketOverlayPath: overlayPath });
  const read = async () => JSON.parse((await route({ method: 'GET', pathname: '/api/deck' })).body).projects[0];
  const define = async (dir, tickets) => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'focus.json'), JSON.stringify({ schemaVersion: 1, id: 'focus', label: '关注', tickets }));
  };
  const first = '.scratch/alpha/issues/01-first.md';
  const issue = project => project.features.flatMap(f => f.issues).find(i => i.path === first);
  await define(userOverlaysDir, { [first]: { badges: [{ label: '用户标记' }] } });
  assert.equal(issue(await read()).overlays?.focus?.badges[0].label, '用户标记');
  await define(projectDir, {});
  assert.equal(issue(await read()).overlays?.focus, undefined);
  assert.equal(await fs.readFile(overlayPath, 'utf8'), old);
});
