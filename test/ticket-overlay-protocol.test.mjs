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
  OVERLAY_LAYER_IN_PROGRESS,
  attachUnifiedTicketOverlays,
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

  const route = createRouter({ configPath, ticketOverlayPath: overlayPath });
  return { base, projectRoot, configPath, overlayPath, route };
}

test('sanitizeOverlayEntry enforces closed enums, badge cap and plain-text normalization', () => {
  assert.equal(sanitizeOverlayText('  a\r\n\t\x00b  '), 'a b');
  assert.equal(sanitizeOverlayText('<b>raw</b>', { maxLength: 50 }), '<b>raw</b>');

  const layer = sanitizeOverlayLayer({ id: 'custom-1', label: '自定义层', defaultEnabled: 1, kind: 'unknown-kind' });
  assert.deepEqual(layer, { id: 'custom-1', label: '自定义层', defaultEnabled: true, kind: 'custom' });

  const diag = sanitizeOverlayDiagnostic({ layerId: 'assessment', tone: 'purple', text: '需要复核\n原因' });
  assert.deepEqual(diag, { layerId: 'assessment', tone: 'warn', text: '需要复核 原因' });

  const entry = sanitizeOverlayEntry({
    active: { label: '开发中', tone: 'invalid-tone', tooltip: '备注\n第二行' },
    badges: [
      { label: '一', tone: 'neutral' },
      { label: '二', tone: 'info' },
      { label: '三', tone: 'danger' },
      { label: '四（应截断）', tone: 'warn' },
    ],
    dockInteractive: { kind: 'evil-script', label: '忽略' },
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

test('/api/deck emits unified overlay layers and ticket slots for assessment and in-progress marks', async t => {
  const { projectRoot, route } = await createAssessedProject(t);
  const ticket1Path = '.scratch/alpha/issues/01-first.md';
  const exploreTicketPath = '.scratch/explore-map/issues/01-probe.md';
  const beforeTicket1 = await fs.readFile(path.join(projectRoot, ticket1Path), 'utf8');

  // Mark both an implementation ticket and an exploration ticket in progress.
  const mark1 = await route({
    method: 'PUT',
    pathname: '/api/ticket-in-progress',
    contentType: 'application/json',
    rawBody: JSON.stringify({ projectId: 'proj-alpha', path: ticket1Path, note: '正在联调 <overlay>' }),
  });
  assert.equal(mark1.status, 200);

  const markExplore = await route({
    method: 'PUT',
    pathname: '/api/ticket-in-progress',
    contentType: 'application/json',
    rawBody: JSON.stringify({ projectId: 'proj-alpha', path: exploreTicketPath, note: '探索验证中' }),
  });
  assert.equal(markExplore.status, 200);

  // Verify zh-CN snapshot.
  const zhRes = await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' });
  assert.equal(zhRes.status, 200);
  const zhDeck = JSON.parse(zhRes.body);
  const project = zhDeck.projects[0];
  assert.deepEqual(
    project.overlayLayers.map(layer => ({ id: layer.id, kind: layer.kind, defaultEnabled: layer.defaultEnabled })),
    [
      { id: OVERLAY_LAYER_IN_PROGRESS, kind: 'local-interactive', defaultEnabled: true },
      { id: OVERLAY_LAYER_ASSESSMENT, kind: 'companion-readonly', defaultEnabled: true },
    ],
  );
  assert.equal(project.overlayLayers[0].label, '开发中标记');
  assert.equal(project.overlayLayers[1].label, '票据评估');

  const alphaFeature = project.features.find(f => f.id === '.scratch/alpha');
  assert.equal(alphaFeature.overlayDiagnostics, undefined);
  const issue1 = alphaFeature.issues.find(i => i.path === ticket1Path);
  assert.equal(issue1.overlays[OVERLAY_LAYER_IN_PROGRESS].active.label, '开发中');
  assert.equal(issue1.overlays[OVERLAY_LAYER_IN_PROGRESS].active.tone, 'accent');
  assert.equal(issue1.overlays[OVERLAY_LAYER_IN_PROGRESS].dockInteractive.kind, 'in-progress');
  assert.equal(issue1.overlays[OVERLAY_LAYER_IN_PROGRESS].dockInteractive.note, '正在联调 <overlay>');
  assert.ok(issue1.overlays[OVERLAY_LAYER_IN_PROGRESS].tooltipLines.includes('正在联调 <overlay>'));

  const assessOverlay = issue1.overlays[OVERLAY_LAYER_ASSESSMENT];
  assert.equal(assessOverlay.badges.length, 3);
  assert.deepEqual(
    assessOverlay.badges.map(b => b.tone),
    ['neutral', 'warn', 'info'],
  );
  assert.equal(assessOverlay.dockSections.length, 3);
  assert.equal(assessOverlay.dockSections[0].title, '实施票评估');
  assert.ok(assessOverlay.dockSections[0].kv.some(row => row.value.includes('<protocol>')));
  assert.ok(assessOverlay.dockSections[0].footnote);
  assert.deepEqual(assessOverlay.dockSections[1].list, ['协议设计', '边界校验']);
  assert.equal(assessOverlay.dockSections[2].ordered, true);
  assert.ok(assessOverlay.dockSections[2].list[1].includes('<script>alert(1)</script>'));

  // Exploration ticket also receives the in-progress overlay.
  const exploreFeature = project.features.find(f => f.id === '.scratch/explore-map');
  const exploreIssue = exploreFeature.issues.find(i => i.path === exploreTicketPath);
  assert.equal(exploreIssue.overlays[OVERLAY_LAYER_IN_PROGRESS].active.label, '开发中');
  assert.equal(exploreIssue.overlays[OVERLAY_LAYER_ASSESSMENT], undefined);

  // Verify English localization via Accept-Language.
  const enRes = await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'en' });
  const enProject = JSON.parse(enRes.body).projects[0];
  assert.equal(enProject.overlayLayers[0].label, 'In-progress marks');
  assert.equal(enProject.overlayLayers[1].label, 'Ticket assessments');

  // Target project files remain byte-identical (zero writes).
  const afterTicket1 = await fs.readFile(path.join(projectRoot, ticket1Path), 'utf8');
  assert.equal(afterTicket1, beforeTicket1);
});

test('stale ticket, stale spec and invalid assessment map to safe diagnostics without leaking paths', async t => {
  // 1. Single ticket stale (partial).
  const partial = await createAssessedProject(t, { ticketHashOverride: '0'.repeat(64) });
  const partialDeck = JSON.parse((await partial.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const partialFeature = partialDeck.projects[0].features.find(f => f.id === '.scratch/alpha');
  assert.equal(partialFeature.overlayDiagnostics, undefined);
  const staleIssue = partialFeature.issues.find(i => i.path === '.scratch/alpha/issues/01-first.md');
  assert.deepEqual(staleIssue.overlays[OVERLAY_LAYER_ASSESSMENT].badges, [{ label: '评估待复核', tone: 'warn' }]);
  assert.equal(staleIssue.overlays[OVERLAY_LAYER_ASSESSMENT].dockSections[0].notice.tone, 'warn');

  // 2. Whole spec stale.
  const staleSpec = await createAssessedProject(t, { specHashOverride: 'f'.repeat(64) });
  const staleSpecDeck = JSON.parse((await staleSpec.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const staleSpecFeature = staleSpecDeck.projects[0].features.find(f => f.id === '.scratch/alpha');
  assert.equal(staleSpecFeature.overlayDiagnostics.length, 1);
  assert.equal(staleSpecFeature.overlayDiagnostics[0].layerId, OVERLAY_LAYER_ASSESSMENT);
  assert.equal(staleSpecFeature.overlayDiagnostics[0].tone, 'warn');
  assert.ok(!staleSpecFeature.overlayDiagnostics[0].text.includes(staleSpec.projectRoot));

  // 3. Invalid assessment JSON.
  const invalid = await createAssessedProject(t, { invalidJson: true });
  const invalidDeck = JSON.parse((await invalid.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const invalidFeature = invalidDeck.projects[0].features.find(f => f.id === '.scratch/alpha');
  assert.equal(invalidFeature.overlayDiagnostics.length, 1);
  assert.equal(invalidFeature.overlayDiagnostics[0].tone, 'danger');
  assert.ok(!invalidFeature.overlayDiagnostics[0].text.includes(invalid.projectRoot));

  // 4. Project without any assessment.json only exposes the in-progress layer.
  const plain = await createAssessedProject(t, { withAssessment: false });
  const plainDeck = JSON.parse((await plain.route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  assert.deepEqual(plainDeck.projects[0].overlayLayers.map(l => l.id), [OVERLAY_LAYER_IN_PROGRESS]);
});

test('attachUnifiedTicketOverlays omits in-progress overlay for completed or cancelled tickets', () => {
  const projects = [{
    id: 'p1',
    features: [{
      id: '.scratch/f1',
      issues: [
        { path: 'issues/01.md', complete: true, cancelled: false, inProgress: { state: 'in-progress', note: 'stale' } },
        { path: 'issues/02.md', complete: false, cancelled: true, inProgress: { state: 'in-progress', note: 'stale' } },
      ],
    }],
  }];
  attachUnifiedTicketOverlays(projects, { locale: 'zh-CN' });
  assert.equal(projects[0].features[0].issues[0].overlays, undefined);
  assert.equal(projects[0].features[0].issues[1].overlays, undefined);
});

test('custom read-only overlays auto-discover from feature overlays/ and workbench-local dir with lenient diagnostics and merge precedence', async t => {
  const { base, projectRoot, configPath, overlayPath } = await createAssessedProject(t, { withAssessment: false });
  const localOverlaysDir = path.join(base, 'local-overlays');
  const projectLocalDir = path.join(localOverlaysDir, 'proj-alpha');
  const featureOverlaysDir = path.join(projectRoot, '.scratch', 'alpha', 'overlays');
  await fs.mkdir(featureOverlaysDir, { recursive: true });
  await fs.mkdir(projectLocalDir, { recursive: true });

  // Feature-side overlay with shorthand badges, unknown fields, and one unmatched path.
  await fs.writeFile(path.join(featureOverlaysDir, 'sprint-plan.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'sprint-plan',
    label: '迭代排期',
    extraIgnoredField: 'ok',
    tickets: {
      'issues/01-first.md': {
        active: { label: '本周重点', tone: 'info' },
        badges: ['P0', { label: '2h', tone: 'invalid-tone' }],
        tooltipLines: '负责人：小王',
        dockSections: [{ title: '排期', kv: [{ label: '阶段', value: '联调' }] }],
      },
      'issues/99-missing.md': { badges: ['不会阻断'] },
    },
  }), 'utf8');

  // Malformed JSON should produce a friendly diagnostic without blocking other overlays.
  await fs.writeFile(path.join(featureOverlaysDir, 'broken.json'), '{not-json', 'utf8');

  // Workbench-local overlay: same layerId overrides only uncovered tickets (feature wins on same ticket), plus a second local-only layer.
  await fs.writeFile(path.join(projectLocalDir, 'sprint-plan.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'sprint-plan',
    label: '迭代排期',
    tickets: {
      '.scratch/alpha/issues/01-first.md': { badges: ['本机应被规格旁覆盖'] },
      '.scratch/alpha/issues/02-done.md': { badges: [{ label: '本机补标', tone: 'warn' }] },
    },
  }), 'utf8');
  await fs.writeFile(path.join(projectLocalDir, 'personal-notes.json'), JSON.stringify({
    tickets: {
      '01-first.md': { badges: [{ label: '重点关注', tone: 'danger' }] },
    },
  }), 'utf8');

  const route = createRouter({ configPath, ticketOverlayPath: overlayPath, localOverlaysDir });
  const deck = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const project = deck.projects[0];

  const sprintLayer = project.overlayLayers.find(l => l.id === 'sprint-plan');
  const personalLayer = project.overlayLayers.find(l => l.id === 'personal-notes');
  assert.ok(sprintLayer);
  assert.equal(sprintLayer.source, 'both');
  assert.ok(personalLayer);
  assert.equal(personalLayer.label, 'personal-notes');
  assert.equal(personalLayer.source, 'local');

  const alpha = project.features.find(f => f.id === '.scratch/alpha');
  const ticket1 = alpha.issues.find(i => i.path.endsWith('01-first.md'));
  const ticket2 = alpha.issues.find(i => i.path.endsWith('02-done.md'));
  // Feature-side entry wins over local entry for same layerId + ticket.
  assert.deepEqual(ticket1.overlays['sprint-plan'].badges, [
    { label: 'P0', tone: 'neutral' },
    { label: '2h', tone: 'neutral' },
  ]);
  assert.equal(ticket1.overlays['sprint-plan'].active.label, '本周重点');
  assert.deepEqual(ticket1.overlays['personal-notes'].badges, [{ label: '重点关注', tone: 'danger' }]);
  assert.deepEqual(ticket2.overlays['sprint-plan'].badges, [{ label: '本机补标', tone: 'warn' }]);

  // Diagnostics report broken JSON and unmatched path without leaking host paths.
  assert.ok(alpha.overlayDiagnostics.some(d => d.text.includes('broken.json')));
  assert.ok(alpha.overlayDiagnostics.some(d => d.text.includes('sprint-plan.json') && d.text.includes('1')));
  for (const diag of alpha.overlayDiagnostics) {
    assert.ok(!diag.text.includes(projectRoot));
  }
});

test('global custom local work states persist via /api/work-states and deleted states degrade safely without losing notes', async t => {
  const { base, projectRoot, route } = await createAssessedProject(t, { withAssessment: false });
  const ticket1Path = '.scratch/alpha/issues/01-first.md';
  const beforeTicket = await fs.readFile(path.join(projectRoot, ticket1Path), 'utf8');

  // Configure two custom local work states globally.
  const saveRes = await route({
    method: 'PUT',
    pathname: '/api/work-states',
    contentType: 'application/json',
    rawBody: JSON.stringify({
      workStates: [
        { id: 'in-progress', label: '开发中', tone: 'accent' },
        { id: 'waiting-api', label: '待联调', tone: 'warn' },
      ],
    }),
  });
  assert.equal(saveRes.status, 200);
  const savedBody = JSON.parse(saveRes.body);
  assert.equal(savedBody.workStates.length, 2);

  // Mark ticket with the custom state and a note.
  const markRes = await route({
    method: 'PUT',
    pathname: '/api/ticket-in-progress',
    contentType: 'application/json',
    rawBody: JSON.stringify({ projectId: 'proj-alpha', path: ticket1Path, state: 'waiting-api', note: '等后端接口文档' }),
  });
  assert.equal(markRes.status, 200);
  const deck1 = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  assert.equal(deck1.projects[0].overlayLayers[0].label, '本地工作状态');
  const t1 = deck1.projects[0].features.find(f => f.id === '.scratch/alpha').issues.find(i => i.path === ticket1Path);
  assert.equal(t1.overlays['in-progress'].active.label, '待联调');
  assert.equal(t1.overlays['in-progress'].active.tone, 'warn');
  assert.equal(t1.overlays['in-progress'].dockInteractive.note, '等后端接口文档');

  // Remove the custom state via reset: ticket keeps its note and degrades label to neutral tone.
  const resetRes = await route({
    method: 'PUT',
    pathname: '/api/work-states',
    contentType: 'application/json',
    rawBody: JSON.stringify({ reset: true }),
  });
  assert.equal(resetRes.status, 200);
  const deck2 = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const t1After = deck2.projects[0].features.find(f => f.id === '.scratch/alpha').issues.find(i => i.path === ticket1Path);
  assert.equal(t1After.overlays['in-progress'].active.label, '待联调');
  assert.equal(t1After.overlays['in-progress'].active.tone, 'neutral');
  assert.equal(t1After.overlays['in-progress'].dockInteractive.deleted, true);
  assert.equal(t1After.overlays['in-progress'].dockInteractive.note, '等后端接口文档');

  // Target project ticket file stays byte-for-byte untouched.
  assert.equal(await fs.readFile(path.join(projectRoot, ticket1Path), 'utf8'), beforeTicket);
  assert.ok(base);
});

test('demo project ships a built-in custom declarative overlay sample discovered automatically', async t => {
  const base = await makeTempDir(t, 'matt-deck-demo-overlay-');
  const configPath = path.join(base, 'deck.json');
  const demoRoot = path.join(base, 'demo');
  const route = createRouter({ configPath, demoRoot, defaultProjectsEnv: '[]' });

  const demoRes = await route({
    method: 'POST',
    pathname: '/api/projects/demo',
    contentType: 'application/json',
    rawBody: JSON.stringify({ locale: 'zh-CN' }),
  });
  assert.equal(demoRes.status, 200);
  const deck = JSON.parse((await route({ method: 'GET', pathname: '/api/deck', acceptLanguage: 'zh-CN' })).body);
  const demoProject = deck.projects[0];
  assert.ok(demoProject.overlayLayers.some(l => l.id === 'sprint-plan' && l.label === '迭代排期'));
  const reading = demoProject.features.find(f => f.id === '.scratch/reading-list');
  const ticket2 = reading.issues.find(i => i.path.endsWith('02-render-reading-list.md'));
  assert.equal(ticket2.overlays['sprint-plan'].active.label, '本周重点');
  assert.equal(ticket2.overlays['sprint-plan'].badges[0].label, 'P0');
});
