import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CAPABILITY_LANES,
  CAPABILITY_NODES,
  PRODUCT_ROADMAP,
  SUPPORT_STATUSES,
  computeCapabilityCoverage,
  configCheckSummary,
  getCapabilityLanes,
  getCapabilityNodes,
  getProductRoadmap,
  getSupportStatuses,
} from '../public/capability-map.mjs';
import { renderCapabilityMap, skillPage } from '../public/app.js';
import { getLocale, setLocale } from '../public/i18n.mjs';
import { createRouter } from '../routes.mjs';

const previousLocale = getLocale();
test.beforeEach(() => { setLocale('zh-CN'); });
test.afterEach(() => { setLocale(previousLocale); });

test('capability map defines 4 lanes, 21 unique nodes with required metadata, and 3 roadmap phases', () => {
  assert.equal(CAPABILITY_LANES.length, 4);
  assert.equal(CAPABILITY_NODES.length, 21);

  const ids = new Set();
  const laneIds = new Set(CAPABILITY_LANES.map(l => l.id));
  for (const node of CAPABILITY_NODES) {
    assert.ok(node.id && !ids.has(node.id), `duplicate or empty node id: ${node.id}`);
    ids.add(node.id);
    assert.ok(laneIds.has(node.lane), `unknown lane for ${node.id}: ${node.lane}`);
    assert.ok(SUPPORT_STATUSES[node.supportStatus], `unknown supportStatus for ${node.id}`);
    for (const field of ['command', 'title', 'summary', 'whenToUse', 'argsHint', 'artifactsHint', 'promptTemplate', 'supportLabel']) {
      assert.equal(typeof node[field], 'string', `${node.id}.${field} must be string`);
      assert.ok(node[field].trim().length > 0, `${node.id}.${field} must be non-empty`);
    }
    assert.ok(Array.isArray(node.matchSkillIds) && node.matchSkillIds.length > 0);
  }

  assert.equal(PRODUCT_ROADMAP.length, 3);
  for (const phase of PRODUCT_ROADMAP) {
    assert.ok(phase.items.length > 0);
  }
});

test('capability map artifactsHint uses generic directory conventions instead of hardcoding .agentic-dev/', () => {
  for (const id of ['triage', 'diagnosing-bugs', 'research', 'chief-of-staff']) {
    const node = CAPABILITY_NODES.find(item => item.id === id);
    assert.ok(node, `missing node ${id}`);
    assert.equal(node.artifactsHint.includes('.agentic-dev/'), false, `${id}.artifactsHint must not hardcode .agentic-dev/`);
  }
});

test('exploration map node is visualized and its label names ticket type badges without the enhancement note', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'wayfinder');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.startsWith('已可视化'));
  assert.match(node.supportLabel, /探索票类型与人机分工徽章/);
  assert.doesNotMatch(node.supportLabel, /待增强/);

  const enNode = getCapabilityNodes('en').find(item => item.id === 'wayfinder');
  assert.equal(enNode.title, 'Chart and advance the exploration map');
  assert.ok(enNode.supportLabel.startsWith('Visualized'));
  assert.match(enNode.promptTemplate, /^Use wayfinder /);
});

test('to-spec node is visualized and its label names the section chips without the enhancement note', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'to-spec');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.startsWith('已可视化'));
  for (const label of ['用户故事', '测试决策', '范围之外']) {
    assert.ok(node.supportLabel.includes(label), 'label names the section: ' + label);
  }
  assert.doesNotMatch(node.supportLabel, /待增强/);

  const enNode = getCapabilityNodes('en').find(item => item.id === 'to-spec');
  assert.equal(enNode.title, 'Synthesize the delivery spec');
  assert.ok(enNode.supportLabel.startsWith('Visualized'));
  for (const label of ['User stories', 'Testing decisions', 'Out of scope']) {
    assert.ok(enNode.supportLabel.includes(label), 'English label names the section: ' + label);
  }
});

test('config-tracking node is visualized and its label names the config check without the enhancement note', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'setup-matt-pocock-skills');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.startsWith('已可视化'));
  assert.ok(node.supportLabel.includes('配置体检'));
  assert.doesNotMatch(node.supportLabel, /待增强/);

  const enNode = getCapabilityNodes('en').find(item => item.id === 'setup-matt-pocock-skills');
  assert.equal(enNode.title, 'Configure project issue tracking');
  assert.ok(enNode.supportLabel.startsWith('Visualized'));
  assert.match(enNode.supportLabel, /Config check/);
});

test('domain-modeling node is visualized and its label names the glossary tab without the enhancement note', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'domain-modeling');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.startsWith('已可视化'));
  assert.ok(node.supportLabel.includes('通用语言表'));
  assert.doesNotMatch(node.supportLabel, /待增强/);

  const enNode = getCapabilityNodes('en').find(item => item.id === 'domain-modeling');
  assert.equal(enNode.title, 'Align domain terms and architecture decisions');
  assert.ok(enNode.supportLabel.startsWith('Visualized'));
  assert.match(enNode.supportLabel, /Glossary tab/);
});

const CONFIG_REPORT = { error: 0, info: 0, ok: 10 };
const withCheck = (configFiles, error = 0, info = 0) => ({
  summary: { error, info, ok: CONFIG_REPORT.ok },
  configFiles,
  groups: [],
});
const CONFIG_FILES = ['docs/agents/issue-tracker.md', 'docs/agents/triage-labels.md', 'docs/agents/domain.md'];

test('configCheckSummary words the level counts and stays silent without a report', () => {
  assert.equal(configCheckSummary(withCheck(CONFIG_FILES, 2, 1)), '2 异常 · 1 提示');
  assert.equal(configCheckSummary(withCheck(CONFIG_FILES, 2, 0)), '2 异常');
  assert.equal(configCheckSummary(withCheck(CONFIG_FILES, 0, 3)), '3 提示');
  assert.equal(configCheckSummary(withCheck(CONFIG_FILES)), '配置正常');
  assert.equal(configCheckSummary(undefined), '');
  assert.equal(configCheckSummary({}), '');
});

test('config-tracking node lights projects by the config files on disk and carries each project check summary', () => {
  const projects = [
    { id: 'defective', name: '带缺陷工程', configCheck: withCheck(CONFIG_FILES, 2, 3), features: [] },
    { id: 'hinted', name: '仅提示工程', configCheck: withCheck(CONFIG_FILES.slice(0, 2), 0, 1), features: [] },
    { id: 'healthy', name: '健康工程', configCheck: withCheck(CONFIG_FILES.slice(0, 1)), features: [{ id: 'feat-h', issues: [] }] },
    // Tickets and ADRs without any of the three config files no longer light the node.
    { id: 'bare', name: '无配置工程', configCheck: withCheck([]), features: [{ id: 'feat-b', issues: [{}] }], adrs: [{ path: 'docs/adr/1.md' }] },
    // Records without a report (older scan data) are skipped and show no summary.
    { id: 'legacy', name: '无体检记录工程', features: [{ id: 'feat-l', issues: [] }] },
  ];

  const node = computeCapabilityCoverage({ projects }).byId.get('setup-matt-pocock-skills');
  assert.deepEqual(node.litProjects, [
    { id: 'defective', name: '带缺陷工程', featureId: '', checkSummary: '2 异常 · 3 提示' },
    { id: 'hinted', name: '仅提示工程', featureId: '', checkSummary: '1 提示' },
    { id: 'healthy', name: '健康工程', featureId: 'feat-h', checkSummary: '配置正常' },
  ]);
  assert.equal(node.artifactCount, 6, 'one artifact per config file on disk');
  assert.equal(node.litCount, 3);
  assert.equal(node.isLit, true);
  assert.equal(node.coverageNote, '已点亮 3 个项目（6 项产物）');

  const mapHtml = renderCapabilityMap({ projects, skills: [], handoffs: [], filter: 'visualized', selectedId: '' });
  assert.ok(mapHtml.includes('data-capability-node="setup-matt-pocock-skills"'), 'the node shows under the visualized filter');
  assert.ok(mapHtml.includes('当前显示 '), 'the filter count renders');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(mapHtml), false);
});

test('computeCapabilityCoverage handles empty, global-only, and mixed-project artifacts accurately', () => {
  const emptyResult = computeCapabilityCoverage();
  assert.equal(emptyResult.summary.totalNodes, 21);
  assert.equal(emptyResult.summary.installedCount, 0);
  assert.equal(emptyResult.summary.litNodeCount, 0);

  const globalOnly = computeCapabilityCoverage({
    skills: [
      { id: 'to-spec', scope: 'global', installed: true },
      { id: 'grilling', scope: 'global', installed: true },
      { id: 'to-tickets', scope: 'global', installed: false },
    ],
  });
  assert.equal(globalOnly.byId.get('to-spec').installed, true);
  assert.equal(globalOnly.byId.get('to-spec').installedGlobal, true);
  assert.equal(globalOnly.byId.get('stateless-facilitation').installed, true);
  assert.equal(globalOnly.byId.get('to-tickets').installed, false);
  assert.equal(globalOnly.summary.installedCount, 2);

  const projects = [
    {
      id: 'alpha',
      name: 'Alpha 工程',
      trackerRoots: ['.scratch'],
      adrs: [{ path: 'docs/adr/001.md', name: 'ADR 1' }],
      other: [{ path: 'GLOSSARY.md', name: '术语表' }],
      inbox: [{ path: '.agentic-dev/inbox/idea.md', title: '新点子' }],
      bugs: [{ path: '.agentic-dev/bugs/bug-1.md', title: '异常', status: 'fixed' }],
      features: [
        {
          id: 'feat-a',
          spec: { path: '.scratch/feat-a/spec.md', name: '特性 A' },
          map: { path: '.scratch/feat-a/map.md', name: '探索 A' },
          decisions: [{ title: '实施决策', path: '.scratch/feat-a/spec.md' }],
          issues: [
            { id: '1', kind: 'implementation', complete: true, criteria: { checked: 2, total: 2 } },
            { id: '2', kind: 'implementation', complete: false, active: false, acceptance: false, criteria: { checked: 0, total: 1 } },
            { id: 'e1', kind: 'exploration', complete: false, criteria: { checked: 0, total: 0 } },
          ],
        },
      ],
    },
    {
      id: 'beta',
      name: 'Beta 工程',
      adrs: [],
      other: [],
      inbox: [],
      bugs: [],
      features: [
        {
          id: 'feat-b',
          spec: { path: '.scratch/feat-b/spec.md', name: '特性 B' },
          map: null,
          decisions: [],
          issues: [],
        },
      ],
    },
    {
      id: 'broken',
      name: '不可达工程',
      error: '当前设备无法访问该项目目录',
      features: [{ id: 'x', spec: { path: 'spec.md' }, issues: [] }],
    },
  ];

  const mixed = computeCapabilityCoverage({
    projects,
    skills: [
      { id: 'wayfinder', scope: 'project', projectId: 'alpha', installed: true },
      { id: 'wayfinder', scope: 'project', projectId: 'alpha', installed: true },
      { id: 'handoff', scope: 'global', installed: true },
    ],
    handoffs: [
      { id: 'h1', file: 'C:/tmp/handoff-1.md', exists: true },
      { id: 'h2', file: 'C:/tmp/missing.md', exists: false },
    ],
  });

  assert.equal(mixed.byId.get('to-spec').litCount, 2);
  assert.deepEqual(mixed.byId.get('to-spec').litProjects.map(p => p.id), ['alpha', 'beta']);
  assert.equal(mixed.byId.get('to-tickets').litCount, 1);
  assert.equal(mixed.byId.get('to-tickets').artifactCount, 2);
  assert.equal(mixed.byId.get('implement').litCount, 1);
  assert.equal(mixed.byId.get('implement').artifactCount, 1);
  assert.equal(mixed.byId.get('implement-spec').litCount, 1);
  assert.equal(mixed.byId.get('wayfinder').litCount, 1);
  assert.equal(mixed.byId.get('wayfinder').installedProjectCount, 1);
  assert.equal(mixed.byId.get('triage').litCount, 1);
  assert.equal(mixed.byId.get('triage').artifactCount, 2);
  assert.equal(mixed.byId.get('diagnosing-bugs').litCount, 1);
  assert.equal(mixed.byId.get('domain-modeling').litCount, 1);
  assert.equal(mixed.byId.get('domain-modeling').artifactCount, 2);
  assert.equal(mixed.byId.get('handoff').isLit, true);
  assert.equal(mixed.byId.get('handoff').litHandoffCount, 1);

  for (const plannedId of ['loop-me']) {
    const node = mixed.byId.get(plannedId);
    assert.equal(node.litCount, 0);
    assert.equal(node.isLit, false);
    assert.match(node.coverageNote, /待接入工作台扫描/);
  }
  // The research and delegation nodes no longer wait for the scan: unlit here, like any other scanned node without artifacts.
  for (const scannedId of ['research', 'chief-of-staff']) {
    assert.equal(mixed.byId.get(scannedId).pendingScan, false);
    assert.match(mixed.byId.get(scannedId).coverageNote, /暂未在已登记项目中检测到对应产物/);
  }
});

test('delegation node is visualized and lit by the task rows of a recognised task board', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'chief-of-staff');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.startsWith('已可视化'));
  assert.ok(node.supportLabel.includes('任务进度'));

  const board = rows => ({ path: '.agentic-dev/tasks/_taskboard.md', recognized: rows.length > 0, rows });
  const bare = { features: [], adrs: [], other: [], inbox: [], bugs: [] };
  const coverage = computeCapabilityCoverage({
    projects: [
      { id: 'tasks', name: '任务工程', ...bare, taskBoard: board([{ title: '甲' }, { title: '乙' }, { title: '丙' }]) },
      // A board whose layout was not recognised has no task row to light the node.
      { id: 'milestones', name: '里程碑工程', ...bare, taskBoard: board([]) },
      { id: 'none', name: '无面板工程', ...bare },
    ],
    skills: [],
    handoffs: [],
  });

  const delegation = coverage.byId.get('chief-of-staff');
  assert.equal(delegation.isLit, true);
  assert.deepEqual(delegation.litProjects.map(project => project.id), ['tasks']);
  assert.equal(delegation.artifactCount, 3, 'one artifact per task row');
  assert.equal(delegation.coverageNote, '已点亮 1 个项目（3 项产物）');

  // The node left the planned group, where only the automation workflow remains.
  assert.equal(coverage.summary.plannedCount, 1);
  assert.deepEqual(coverage.nodes.filter(item => item.supportStatus === 'planned').map(item => item.id), ['loop-me']);
  assert.equal(coverage.summary.visualizedCount, 13);
  assert.equal(coverage.summary.partialCount, 0);
  assert.equal(coverage.summary.supportedCount, coverage.summary.visualizedCount + coverage.summary.partialCount);
});

test('delegation node lights up for progress files alone and counts them next to the task rows', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'chief-of-staff');
  assert.ok(node.supportLabel.includes('进度文件入口与未上面板的进度'), 'the node names the progress entries');

  const board = rows => ({ path: '.agentic-dev/tasks/_taskboard.md', recognized: rows.length > 0, rows });
  const files = count => Array.from({ length: count }, (_, index) => ({ path: '.agentic-dev/tasks/f' + index + '/progress.md', title: '进度' + index, updated: '2026-11-15' }));
  const bare = { features: [], adrs: [], other: [], inbox: [], bugs: [] };
  const coverage = computeCapabilityCoverage({
    projects: [
      // No task board at all: the progress files of the tasks directory light the node.
      { id: 'files', name: '仅进度工程', ...bare, progressFiles: files(2) },
      // Board rows and progress files add up.
      { id: 'both', name: '面板与进度工程', ...bare, taskBoard: board([{ title: '甲' }, { title: '乙' }]), progressFiles: files(1) },
      { id: 'none', name: '无面板工程', ...bare },
    ],
    skills: [],
    handoffs: [],
  });

  const delegation = coverage.byId.get('chief-of-staff');
  assert.equal(delegation.isLit, true);
  assert.deepEqual(delegation.litProjects.map(project => project.id), ['files', 'both']);
  assert.equal(delegation.artifactCount, 5, 'task rows and progress files each count as one artifact');
  assert.equal(delegation.coverageNote, '已点亮 2 个项目（5 项产物）');
});

test('research node is visualized and lit by research tickets or knowledge source documents', () => {
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'research');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.startsWith('已可视化'));
  assert.ok(node.supportLabel.includes('知识与调研'), 'the node names the tab');

  const bare = { features: [], adrs: [], other: [], inbox: [], bugs: [] };
  const coverage = computeCapabilityCoverage({
    projects: [
      // Research tickets alone light the node.
      { id: 'tickets', name: '调研票工程', ...bare, knowledge: { tickets: [{ name: '调研甲' }], knowledgeCount: 0, logCount: 0 } },
      // Documents in either source directory light it as well; each document counts.
      { id: 'docs', name: '文档工程', ...bare, knowledge: { tickets: [], knowledgeCount: 2, logCount: 1 } },
      // Tickets and documents add up.
      { id: 'both', name: '票与文档工程', ...bare, knowledge: { tickets: [{ name: '调研乙' }], knowledgeCount: 1, logCount: 1 } },
      { id: 'none', name: '无调研工程', ...bare },
    ],
    skills: [],
    handoffs: [],
  });

  const research = coverage.byId.get('research');
  assert.equal(research.pendingScan, false);
  assert.equal(research.isLit, true);
  assert.deepEqual(research.litProjects.map(project => project.id), ['tickets', 'docs', 'both']);
  assert.equal(research.artifactCount, 7, 'research tickets and source documents each count as one artifact');
  assert.equal(research.coverageNote, '已点亮 3 个项目（7 项产物）');
  assert.equal(coverage.summary.plannedCount, 1);
  assert.deepEqual(coverage.nodes.filter(item => item.supportStatus === 'planned').map(item => item.id), ['loop-me']);
});

test('skillPage and renderCapabilityMap support tabs, filtering, dock-bound selection, and strict CSP', () => {
  const projects = [
    {
      id: 'proj-1',
      name: '示例工程',
      adrs: [{ path: 'docs/adr/001.md', name: 'ADR 1' }],
      other: [],
      inbox: [],
      bugs: [],
      features: [
        {
          id: 'feat-1',
          spec: { path: '.scratch/feat-1/spec.md', name: '特性一' },
          map: null,
          decisions: [],
          issues: [{ id: '1', kind: 'implementation', complete: true, criteria: { checked: 1, total: 1 } }],
        },
      ],
    },
  ];
  const skills = [
    { id: 'to-spec', name: '整理交付规格', scope: 'global', presence: 'installed', installed: true, version: '1.0.0', file: 'C:/skills/to-spec/SKILL.md', description: '规格技能' },
    { id: 'tdd', name: 'tdd', scope: 'global', presence: 'installed', installed: true, version: '2.0.0', file: 'D:/skills/tdd/SKILL.md', description: '项目内测试技能' },
  ];

  const defaultHtml = skillPage({
    projects,
    skills,
    handoffs: [],
    skillsTab: 'map',
    capabilityFilter: 'all',
    selectedCapabilityId: 'to-spec',
  });
  assert.match(defaultHtml, /data-skills-tab="map"[^>]*aria-pressed="true"/);
  assert.match(defaultHtml, /data-skills-tab="installed"[^>]*aria-pressed="false"/);
  assert.ok(defaultHtml.includes('主线流水线：从想法到交付'));
  assert.ok(defaultHtml.includes('三大场景入口支线'));
  assert.ok(defaultHtml.includes('贯穿支撑与记忆层'));
  assert.ok(defaultHtml.includes('独立与自动化支线'));
  assert.match(defaultHtml, /data-capability-node="to-spec" aria-pressed="true"/, 'selected node mirrors the dock selection');
  assert.ok(!defaultHtml.includes('cap-detail'), 'in-page quick-reference card is retired');
  assert.ok(!defaultHtml.includes('一键复制触发模板'), 'trigger template copy moved into the dock');
  assert.ok(!defaultHtml.includes('#project/proj-1/feat-1'), 'lit project entries moved into the dock');
  assert.ok(defaultHtml.includes('产品演进路线图'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(defaultHtml), false);

  const filteredHtml = renderCapabilityMap({
    projects,
    skills,
    handoffs: [],
    filter: 'planned',
    selectedId: 'to-spec',
  });
  assert.ok(filteredHtml.includes('当前显示 1 / 21 个节点'));
  assert.ok(filteredHtml.includes('loop-me'));
  assert.ok(!filteredHtml.includes('data-capability-node="research"'));
  assert.ok(!filteredHtml.includes('data-capability-node="to-spec"'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(filteredHtml), false);

  const installedHtml = skillPage({
    projects,
    skills,
    handoffs: [],
    skillsTab: 'installed',
  });
  assert.match(installedHtml, /data-skills-tab="installed"[^>]*aria-pressed="true"/);
  assert.ok(installedHtml.includes('已安装技能'));
  assert.ok(!installedHtml.includes('未安装的上游技能'), 'missing section hides when no upstream data');
  assert.ok(installedHtml.includes('项目内测试技能'));
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(installedHtml), false);
});

test('English capability map localizes lanes, statuses, nodes, roadmap, config summary, and coverage notes without CJK residue', () => {
  const cjk = /[\u4e00-\u9fff]/;
  const lanes = getCapabilityLanes('en');
  assert.equal(lanes.length, 4);
  assert.equal(lanes[0].title, 'Main pipeline: from idea to delivery');

  const statuses = getSupportStatuses('en');
  assert.equal(statuses.visualized.label, 'Visualized');
  assert.equal(statuses.partial.label, 'Basic read · to enhance');
  assert.equal(statuses.planned.filterLabel, 'On the roadmap');

  const nodes = getCapabilityNodes('en');
  assert.equal(nodes.length, 21);
  for (const node of nodes) {
    for (const field of ['title', 'summary', 'whenToUse', 'argsHint', 'artifactsHint', 'promptTemplate', 'supportLabel']) {
      assert.ok(!cjk.test(node[field]), `${node.id}.${field} must not contain Chinese in English mode`);
    }
  }

  const roadmap = getProductRoadmap('en');
  assert.deepEqual(roadmap.map(phase => phase.phase), ['Phase 1', 'Phase 2', 'Phase 3']);
  assert.equal(roadmap[0].statusLabel, 'Delivered');
  assert.equal(roadmap[2].statusLabel, 'Planned');

  assert.equal(configCheckSummary(withCheck(CONFIG_FILES, 1, 2), 'en'), '1 error · 2 warnings');
  assert.equal(configCheckSummary(withCheck(CONFIG_FILES, 2, 1), 'en'), '2 errors · 1 warning');
  assert.equal(configCheckSummary(withCheck(CONFIG_FILES), 'en'), 'All checks passed');

  const coverage = computeCapabilityCoverage({
    locale: 'en',
    projects: [
      { id: 'solo', name: 'Solo Project', configCheck: withCheck(CONFIG_FILES, 0, 0), features: [] },
      { id: 'pair', name: 'Pair Project', configCheck: withCheck(CONFIG_FILES.slice(0, 1)), features: [] },
    ],
    skills: [{ id: 'to-spec', scope: 'global', installed: true }],
    handoffs: [{ id: 'h1', file: 'C:/tmp/handoff-1.md', exists: true }],
  });
  assert.equal(coverage.byId.get('setup-matt-pocock-skills').coverageNote, 'Lit in 2 projects (4 artifacts)');
  assert.deepEqual(coverage.byId.get('setup-matt-pocock-skills').litProjects[0].checkSummary, 'All checks passed');
  assert.equal(coverage.byId.get('handoff').coverageNote, '1 handoff registered');
  assert.equal(coverage.byId.get('loop-me').coverageNote, 'Pending workbench scan');
  assert.equal(coverage.byId.get('tdd').coverageNote, 'Session-only skill; no disk scan required');

  const single = computeCapabilityCoverage({
    locale: 'en',
    projects: [{ id: 'solo', name: 'Solo Project', features: [{ id: 'f', spec: { path: 'spec.md' }, issues: [] }] }],
  });
  assert.equal(single.byId.get('to-spec').coverageNote, 'Lit in 1 project (1 artifact)');

  const html = renderCapabilityMap({ projects: [], skills: [], handoffs: [], filter: 'all', selectedId: '', locale: 'en' });
  assert.ok(html.includes('Main pipeline: from idea to delivery'));
  assert.ok(html.includes('Three scenario entry lanes'));
  assert.ok(html.includes('Cross-cutting support &amp; memory'));
  assert.ok(html.includes('Standalone &amp; automation lanes'));
  assert.ok(html.includes('Phase 1'));
  assert.ok(!cjk.test(html), 'English capability map HTML has no Chinese text');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('skillPage renders the English installed tab, maintenance prompt, and upstream bar when locale is en', () => {
  setLocale('en');
  const html = skillPage({
    projects: [],
    skills: [
      { id: 'to-spec', name: 'to-spec', scope: 'global', presence: 'installed', installed: true, version: '1.0.0', file: 'C:/skills/to-spec/SKILL.md', description: 'Turn ideas into specs.' },
      { id: 'wizard', name: 'wizard', scope: 'global', presence: 'missing', installed: false },
    ],
    skillsUpstream: { reachable: true, commit: 'abc123def', committedAt: '2026-12-01T00:00:00Z', baselineAt: null },
    skillRoot: 'C:/skills',
    skillRootSource: 'auto',
    skillsTab: 'installed',
  });
  assert.ok(html.includes('Skills'));
  assert.ok(html.includes('Capability map'));
  assert.ok(html.includes('Installed'));
  assert.ok(html.includes('Installed skills'));
  assert.ok(html.includes('Missing upstream skills'));
  assert.ok(html.includes('Turn ideas into specs.'));
  assert.ok(html.includes('Copy maintenance prompt'));
  assert.ok(html.includes('Use setup-matt-pocock-skills') === false);
  assert.ok(html.includes('Upstream mattpocock/skills'));
  assert.equal(/[\u4e00-\u9fff]/.test(html), false, 'English installed skills page has no Chinese text');
  assert.equal(/style\s*=|\son[a-z]+\s*=/i.test(html), false);
});

test('routes.mjs serves /capability-map.mjs with 200 and text/javascript', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-cap-route-'));
  try {
    const configPath = path.join(tempDir, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const route = createRouter({ configPath, skillRoot: path.join(tempDir, 'skills'), handoffDir: path.join(tempDir, 'handoffs') });
    const res = await route({ method: 'GET', pathname: '/capability-map.mjs' });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['Content-Type']), /^text\/javascript/);
    assert.match(res.body, /computeCapabilityCoverage/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('triage node is visualized and lit by native .out-of-scope archives or explicit triage ticket statuses without inbox/bugs', () => {
  setLocale('zh-CN');
  const node = getCapabilityNodes('zh-CN').find(item => item.id === 'triage');
  assert.equal(node.supportStatus, 'visualized');
  assert.ok(node.supportLabel.includes('.out-of-scope/'));

  const coverage = computeCapabilityCoverage({
    projects: [
      {
        id: 'native-oos',
        name: '原生超范围项目',
        features: [],
        adrs: [],
        other: [],
        inbox: [],
        bugs: [],
        outOfScope: [{ path: '.out-of-scope/custom-protocol.md', name: '自定义协议硬编码' }],
      },
      {
        id: 'native-ticket-triage',
        name: '原生分流票项目',
        features: [
          {
            id: 'feat-1',
            issues: [
              { id: '1', status: 'needs-triage' },
              { id: '2', status: 'ready-for-agent' },
            ],
          },
        ],
        adrs: [],
        other: [],
        inbox: [],
        bugs: [],
        outOfScope: [],
      },
    ],
    skills: [],
    handoffs: [],
  });
  const triage = coverage.byId.get('triage');
  assert.equal(triage.litCount, 2);
  assert.equal(triage.artifactCount, 2);
  assert.deepEqual(triage.litProjects.map(p => p.id), ['native-oos', 'native-ticket-triage']);
});
