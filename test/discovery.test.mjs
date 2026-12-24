import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  parseDomainDoc,
  parseIssueTrackerDoc,
  parseTriageLabelsDoc,
  projectCatalog,
  slash,
} from '../catalog.mjs';
import { createDeckServer, upsertProject } from '../server.mjs';
import { current, href, projectPage } from '../public/app.js';
import { getLocale, setLocale } from '../public/i18n.mjs';

const tempDirs = [];
const previousLocale = getLocale();

beforeEach(() => { setLocale('zh-CN'); });

async function makeTempDir(prefix = 'matt-deck-discovery-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

async function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
}

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Layer 1 docs/agents declaration parsers', () => {
  it('extracts trackerRoots and roadmaps from issue-tracker.md without false positives', () => {
    const md = `# Issue tracker
\`\`\`text
docs/plan/
├── roadmap.md
└── <effort-slug>/
    ├── spec.md
    └── issues/
        └── NN-<slug>.md
\`\`\`
- 进度追踪：\`.agentic-dev/tasks/<feature>/progress.md\`
- 硬件文档：\`docs/hardware/\`
- 临时草稿：\`.scratch/\`
`;
    const parsed = parseIssueTrackerDoc(md);
    assert.ok(parsed.trackerRoots.includes('docs/plan'));
    assert.ok(!parsed.trackerRoots.some(r => r.startsWith('.agentic-dev')));
    assert.ok(!parsed.trackerRoots.includes('docs/hardware'));
    assert.deepEqual(parsed.roadmaps, ['docs/plan/roadmap.md']);
    assert.deepEqual(parsed.dirs.tasks, ['.agentic-dev/tasks']);
  });

  it('extracts side-channel dirs from issue-tracker.md without polluting trackerRoots and ignores invalid paths', () => {
    const md = `# Issue tracker
- 收件箱：\`triage/inbox/\`
- 缺陷目录：\`triage/bugs/\`
- 任务面板：\`work/tasks/TASKS.md\`
- 进度追踪：\`work/tasks/<feature>/progress.md\`
- 知识与调研：\`docs/research/\`、\`notes/wiki/\`
- 越界测试：\`../outside/inbox/\`、\`/abs/bugs/\`、\`C:/win/tasks/\`
- 规格与票据：\`docs/plan/<effort>/spec.md\`
`;
    const parsed = parseIssueTrackerDoc(md);
    assert.deepEqual(parsed.trackerRoots, ['docs/plan']);
    assert.deepEqual(parsed.dirs.inbox, ['triage/inbox']);
    assert.deepEqual(parsed.dirs.bugs, ['triage/bugs']);
    assert.deepEqual(parsed.dirs.tasks, ['work/tasks']);
    assert.deepEqual(parsed.dirs.taskBoard, ['work/tasks/TASKS.md']);
    assert.deepEqual(parsed.dirs.knowledge, ['docs/research', 'notes/wiki']);
  });

  it('extracts side-channel dirs from English key-value lines and multi-category prose lines', () => {
    const md = `# Tracker
Inbox: custom/inbox
Bugs: custom/bugs
Task board: planning/tasks/taskboard.md
Research: docs/studies, research/notes
- 查待分流对象：输入面为 \`.agentic-dev/inbox/\` 与 \`.agentic-dev/bugs/\`，忽略 \`.agentic-dev/SCHEMA.md\`。
`;
    const parsed = parseIssueTrackerDoc(md);
    assert.deepEqual(parsed.dirs.inbox, ['custom/inbox', '.agentic-dev/inbox']);
    assert.deepEqual(parsed.dirs.bugs, ['custom/bugs', '.agentic-dev/bugs']);
    assert.deepEqual(parsed.dirs.tasks, ['planning/tasks']);
    assert.deepEqual(parsed.dirs.taskBoard, ['planning/tasks/taskboard.md']);
    assert.deepEqual(parsed.dirs.knowledge, ['docs/studies', 'research/notes']);
    assert.equal(parsed.trackerRoots.length, 0);
  });

  it('resolves relative Markdown directory links from docs/agents and rejects escaping links', () => {
    const md = `# Issue tracker
- 收件箱：[收件箱](../../work/inbox)
- 缺陷：[缺陷列表](../../work/bugs/#open)
- 任务目录：[任务](../../work/tasks/)
- 知识库：[调研](../../docs/research)
- 越界：[外部](../../../outside/inbox)
- 根目录：[根](../../)
`;
    const parsed = parseIssueTrackerDoc(md);
    assert.deepEqual(parsed.dirs.inbox, ['work/inbox']);
    assert.deepEqual(parsed.dirs.bugs, ['work/bugs']);
    assert.deepEqual(parsed.dirs.tasks, ['work/tasks']);
    assert.deepEqual(parsed.dirs.knowledge, ['docs/research']);
  });

  it('keeps plan/spec roots in trackerRoots when prose also mentions a single side-channel keyword', () => {
    const md = `# Issue tracker
- 计划目录 \`docs/plan/\` 用于追踪缺陷与需求实施。
- 规格目录 \`specs/v2/\` 记录收件箱转入的方案，缺陷目录见 \`work/bugs/\`。
`;
    const parsed = parseIssueTrackerDoc(md);
    assert.deepEqual(parsed.trackerRoots, ['docs/plan', 'specs/v2']);
    assert.deepEqual(parsed.dirs.bugs, ['work/bugs']);
    assert.deepEqual(parsed.dirs.inbox, []);
  });

  it('extracts domain docs and ADR directories from domain.md', () => {
    const md = `# Domain docs
1. [CONTEXT.md](../../CONTEXT.md)
2. \`CONTEXT-MAP.md\`
3. \`GLOSSARY-MAP.md\`
4. \`docs/adr/\` and \`experiments/panel/docs/adr/\`
5. Ignore \`.agentic-dev/knowledge/foo.md\`
`;
    const parsed = parseDomainDoc(md);
    assert.ok(parsed.domainFiles.includes('CONTEXT.md'));
    assert.ok(parsed.domainFiles.includes('CONTEXT-MAP.md'));
    assert.ok(parsed.domainFiles.includes('GLOSSARY-MAP.md'));
    assert.ok(!parsed.domainFiles.some(f => f.startsWith('.agentic-dev')));
    assert.deepEqual(parsed.adrDirs.sort(), ['docs/adr', 'experiments/panel/docs/adr']);
  });

  it('extracts custom Status mappings from triage-labels.md', () => {
    const md = `# Triage Labels
| 规范角色 | 本仓库的 \`Status:\` 值 | 含义 |
|---|---|---|
| \`needs-triage\` | \`open\` | 新建 |
| \`needs-info\` | \`blocked-info\` | 缺信息 |
| \`ready-for-agent\` | \`ready\` | 可实施 |
| \`ready-for-human\` | \`ready-human\` | 人工处理 |
| \`wontfix\` | \`wontfix\` | 不做 |
`;
    const map = parseTriageLabelsDoc(md);
    assert.equal(map.get('open'), 'needs-triage');
    assert.equal(map.get('blocked-info'), 'needs-info');
    assert.equal(map.get('ready'), 'ready-for-agent');
    assert.equal(map.get('ready-human'), 'ready-for-human');
    assert.equal(map.get('wontfix'), 'wontfix');
  });
});

describe('Layer 1 + Layer 2 multi-root discovery & security boundaries', () => {
  it('discovers docs/plan, pure issues/ dirs, roadmaps, multi-context docs, and experimental ADRs while ignoring loose drafts and skipped dirs', async () => {
    const base = await makeTempDir();
    const root = path.join(base, 'repo');
    const outside = path.join(base, 'outside');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'leak.md'), '# Secret Leak\n', 'utf8');

    await writeTree(root, {
      'docs/agents/issue-tracker.md': `# Tracker
- 路线图：\`docs/plan/roadmap.md\`
- 里程碑：\`docs/plan/<effort>/spec.md\` 与 \`docs/plan/<effort>/issues/\`
`,
      'docs/agents/domain.md': `# Domain
- \`CONTEXT.md\`
- \`CONTEXT-MAP.md\`
- \`docs/adr/\`
`,
      'docs/agents/triage-labels.md': `# Triage
| Role | Status | Meaning |
|---|---|---|
| \`needs-triage\` | \`open\` | triage |
| \`ready-for-agent\` | \`ready\` | go |
| \`ready-for-human\` | \`ready-human\` | human |
`,
      'CONTEXT.md': '# 共享术语\n',
      'CONTEXT-MAP.md': `# 上下文导航
- [panel](experiments/panel/CONTEXT.md)
- [wuxing](experiments/wuxing/CONTEXT.md)
`,
      'experiments/panel/CONTEXT.md': '# Panel 术语\n',
      'experiments/wuxing/CONTEXT.md': '# Wuxing 术语\n',
      'docs/plan/roadmap.md': '# 中长期路线图\n',
      'docs/adr/0001-core.md': '# Core ADR\n',
      'experiments/panel/docs/adr/0001-panel.md': '# Panel ADR\n',
      'docs/plan/m1/spec.md': '# M1 规格\n',
      'docs/plan/m1/issues/01-init.md': '# 01 — 初始化\n\n**Status:** resolved（2026-11-12，已合入）\n**Blocked by:** （无）\n',
      'docs/plan/m2/spec.md': '# M2 规格\n',
      'docs/plan/m2/issues/01-device.md': '# 01 — 真机操作\n\n**Status:** ready-human\n**Blocked by:** （无）\n',
      'docs/plan/m2/issues/02-triage.md': '# 02 — 待分流\n\n**Status:** open\n**Blocked by:** 01\n',
      // Pure issues/ directory without spec.md or map.md
      'experiments/wuxing/.scratch/issues/01-hello.md': '# 01 — 点亮屏幕\n\n**Status:** ready\n**Blocked by:** （无）\n',
      // Loose root draft that MUST NOT be treated as a feature
      '.scratch/2026-11-23-memory-optimization-draft.md': '# 内存优化草稿\n',
      // Empty issues dir without spec.md/map.md -> ignored
      '.scratch/empty-effort/issues/.gitkeep': '',
      // Skipped directories -> MUST NOT be scanned
      '.agentic-dev/tasks/old/spec.md': '# Old Agentic Spec\n',
      'node_modules/pkg/spec.md': '# Pkg Spec\n',
      'build/out/spec.md': '# Build Spec\n',
      'archive/old/spec.md': '# Archived Spec\n',
      'deps/lib/issues/01-dep.md': '# Dep Issue\n',
      'managed_components/comp/spec.md': '# Comp Spec\n',
    });

    // Symlink escape inside experimental docs/adr and as a fake feature dir
    await fs.symlink(outside, path.join(root, 'docs', 'adr', 'escape-dir'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.symlink(outside, path.join(root, '.scratch', 'escaped-feat'), process.platform === 'win32' ? 'junction' : 'dir');

    const catalog = await projectCatalog({ id: 'repo', name: 'Repo', root });
    assert.equal(catalog.error, undefined);

    const ids = catalog.features.map(f => f.id).sort();
    assert.deepEqual(ids, [
      'docs/plan/m1',
      'docs/plan/m2',
      'experiments/wuxing/.scratch',
    ]);

    const m1 = catalog.features.find(f => f.id === 'docs/plan/m1');
    assert.equal(m1.sourceRoot, 'docs/plan');
    assert.equal(m1.issues[0].complete, true);
    assert.equal(m1.issues[0].unresolvedDependency, false);

    const m2 = catalog.features.find(f => f.id === 'docs/plan/m2');
    assert.equal(m2.issues[0].ready, true);
    assert.equal(m2.issues[0].actionable, true);
    assert.equal(m2.issues[1].ready, false); // mapped open -> needs-triage
    assert.deepEqual(m2.issues[1].waiting, ['1']);

    const wuxing = catalog.features.find(f => f.id === 'experiments/wuxing/.scratch');
    assert.equal(wuxing.sourceRoot, 'experiments/wuxing/.scratch');
    assert.equal(wuxing.issues.length, 1);
    assert.equal(wuxing.issues[0].actionable, true);

    assert.deepEqual(catalog.adrs.map(a => a.path).sort(), [
      'docs/adr/0001-core.md',
      'experiments/panel/docs/adr/0001-panel.md',
    ]);

    const otherPaths = catalog.other.map(o => o.path);
    for (const expected of [
      'CONTEXT.md',
      'CONTEXT-MAP.md',
      'docs/plan/roadmap.md',
      'experiments/panel/CONTEXT.md',
      'experiments/wuxing/CONTEXT.md',
    ]) {
      assert.ok(otherPaths.includes(expected), `expected ${expected} in project.other`);
    }
  });

  it('avoids feature id collisions when two sourceRoots share the same slug', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      '.scratch/auth/spec.md': '# Scratch Auth\n',
      'docs/plan/auth/spec.md': '# Plan Auth\n',
    });

    const catalog = await projectCatalog({ id: 'p', name: 'P', root });
    assert.deepEqual(catalog.features.map(f => f.id).sort(), ['.scratch/auth', 'docs/plan/auth']);
    assert.deepEqual(catalog.features.map(f => f.sourceRoot).sort(), ['.scratch', 'docs/plan']);
  });
});

describe('Side-channel directory resolution chain (project.dirs > issue-tracker.md > auto-detect)', () => {
  it('auto-discovers external project layout without .agentic-dev (inbox, bugs, tasks/TASKS.md, docs/research)', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      'inbox/01-idea.md': '# 导出报表需求\n',
      'bugs/01-crash.md': '# 启动崩溃\n\n**Status:** open\n',
      'tasks/TASKS.md': [
        '# 任务面板',
        '',
        '| 任务 | 模块 | 状态 | 最后更新 |',
        '|------|------|------|---------|',
        '| [完成认证迁移](auth/progress.md) | auth | 🟡 开发中 | 2026-12-20 |',
      ].join('\n'),
      'tasks/auth/progress.md': [
        '---',
        'title: 认证迁移进度',
        'status: in-progress',
        'updated: 2026-12-20',
        '---',
        '',
        '- **下一步**：补齐回调测试',
      ].join('\n'),
      'docs/research/2026-12-20-oauth.md': '# OAuth 方案调研\n',
      'research/2026-12-21-cache.md': '# 缓存策略调研\n',
    });

    const catalog = await projectCatalog({ id: 'ext', name: 'External', root });
    assert.equal(catalog.error, undefined);
    assert.deepEqual(catalog.resolvedDirs, {
      inbox: 'inbox',
      bugs: 'bugs',
      tasks: 'tasks',
      taskBoard: 'tasks/TASKS.md',
      knowledge: ['docs/research', 'research'],
    });
    assert.deepEqual(catalog.inbox.map(item => item.path), ['inbox/01-idea.md']);
    assert.deepEqual(catalog.bugs.map(item => [item.path, item.status]), [['bugs/01-crash.md', 'open']]);
    assert.equal(catalog.taskBoard.path, 'tasks/TASKS.md');
    assert.equal(catalog.taskBoard.recognized, true);
    assert.equal(catalog.taskBoard.rows[0].progressPath, 'tasks/auth/progress.md');
    assert.equal(catalog.taskBoard.rows[0].progress.title, '认证迁移进度');
    assert.deepEqual(catalog.progressFiles.map(item => item.path), ['tasks/auth/progress.md']);
    assert.ok(catalog.other.some(item => item.path === 'tasks/TASKS.md'));
    assert.deepEqual(catalog.knowledge, { tickets: [], knowledgeCount: 2, logCount: 0 });
  });

  it('respects priority: project.dirs > issue-tracker.md > auto-detect, and does not silently fall back on missing explicit dirs', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      '.agentic-dev/inbox/default.md': '# 默认收件箱\n',
      '.agentic-dev/bugs/default.md': '# 默认缺陷\n\n**Status:** open\n',
      '.agentic-dev/tasks/_taskboard.md': '| 任务 | 状态 |\n|---|---|\n| 默认任务 | 🔴 待开始 |\n',
      '.agentic-dev/knowledge/default.md': '# 默认知识\n',
      '.agentic-dev/logs/default-log.md': '# 默认日志\n',
      'tracker-inbox/t.md': '# 声明收件箱\n',
      'tracker-bugs/t.md': '# 声明缺陷\n\n**Status:** triage\n',
      'tracker-tasks/BOARD.md': '| 任务 | 状态 |\n|---|---|\n| 声明任务 | 🟡 开发中 |\n',
      'tracker-research/r.md': '# 声明调研\n',
      'custom-inbox/c.md': '# 显式收件箱\n',
      'custom-bugs/c.md': '# 显式缺陷\n\n**Status:** fixing\n',
      'custom-tasks/taskboard.md': '| 任务 | 状态 |\n|---|---|\n| 显式任务 | 🟢 已完成 |\n',
      'custom-notes/n.md': '# 显式笔记\n',
      'docs/agents/issue-tracker.md': [
        '# Tracker',
        '- 收件箱：`tracker-inbox/`',
        '- 缺陷：`tracker-bugs/`',
        '- 任务面板：`tracker-tasks/BOARD.md`',
        '- 知识与调研：`tracker-research/`',
      ].join('\n'),
    });

    // 1. issue-tracker.md beats default .agentic-dev/*
    const fromTracker = await projectCatalog({ id: 'p1', name: 'P1', root });
    assert.deepEqual(fromTracker.resolvedDirs, {
      inbox: 'tracker-inbox',
      bugs: 'tracker-bugs',
      tasks: 'tracker-tasks',
      taskBoard: 'tracker-tasks/BOARD.md',
      knowledge: ['tracker-research'],
    });
    assert.deepEqual(fromTracker.inbox.map(i => i.path), ['tracker-inbox/t.md']);
    assert.equal(fromTracker.taskBoard.rows[0].title, '声明任务');
    assert.deepEqual(fromTracker.knowledge, { tickets: [], knowledgeCount: 1, logCount: 0 });

    // 2. project.dirs beats issue-tracker.md
    const fromConfig = await projectCatalog({
      id: 'p2',
      name: 'P2',
      root,
      dirs: {
        inbox: 'custom-inbox',
        bugs: 'custom-bugs',
        tasks: 'custom-tasks',
        knowledge: ['custom-notes', '.agentic-dev/logs'],
      },
    });
    assert.deepEqual(fromConfig.resolvedDirs, {
      inbox: 'custom-inbox',
      bugs: 'custom-bugs',
      tasks: 'custom-tasks',
      taskBoard: 'custom-tasks/taskboard.md',
      knowledge: ['custom-notes', '.agentic-dev/logs'],
    });
    assert.deepEqual(fromConfig.inbox.map(i => i.path), ['custom-inbox/c.md']);
    assert.equal(fromConfig.taskBoard.rows[0].title, '显式任务');
    assert.deepEqual(fromConfig.knowledge, { tickets: [], knowledgeCount: 1, logCount: 1 });

    // 3. Explicit nonexistent dirs do NOT silently fall back
    const missingExplicit = await projectCatalog({
      id: 'p3',
      name: 'P3',
      root,
      dirs: {
        inbox: 'no-such-inbox',
        bugs: 'no-such-bugs',
        tasks: 'no-such-tasks',
        knowledge: ['no-such-knowledge'],
      },
    });
    assert.deepEqual(missingExplicit.resolvedDirs, {
      inbox: null,
      bugs: null,
      tasks: null,
      taskBoard: null,
      knowledge: [],
    });
    assert.deepEqual(missingExplicit.inbox, []);
    assert.deepEqual(missingExplicit.bugs, []);
    assert.equal(missingExplicit.taskBoard, undefined);
    assert.equal(missingExplicit.progressFiles, undefined);
    assert.equal(missingExplicit.knowledge, undefined);
  });

  it('scans relative-linked side-channel dirs and root-level TASKS.md without scanning root subdirs', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      'docs/agents/issue-tracker.md': [
        '# Issue tracker',
        '- 收件箱：[收件箱](../../work/inbox)',
        '- 任务面板：`TASKS.md`',
      ].join('\n'),
      'work/inbox/01-rel.md': '# 相对链接收件箱条目\n',
      'TASKS.md': [
        '# 任务面板',
        '',
        '| 任务 | 模块 | 状态 | 最后更新 |',
        '|---|---|---|---|',
        '| [根目录任务](docs/feat/progress.md) | core | 🟡 进行中 | 2026-12-21 |',
        '| [越界链接](../outside/progress.md) | core | ⚪ 待开始 | 2026-12-21 |',
      ].join('\n'),
      'docs/feat/progress.md': '---\ntitle: 根目录任务进度\nstatus: in-progress\nupdated: 2026-12-21\n---\n\n# 根目录任务进度\n',
      'unrelated/progress.md': '# 不应扫出的根目录一级子目录进度\n',
    });

    const catalog = await projectCatalog({ id: 'p-root-board', name: 'RootBoard', root });
    assert.equal(catalog.resolvedDirs.inbox, 'work/inbox');
    assert.equal(catalog.resolvedDirs.tasks, null);
    assert.equal(catalog.resolvedDirs.taskBoard, 'TASKS.md');
    assert.deepEqual(catalog.inbox.map(item => item.path), ['work/inbox/01-rel.md']);
    assert.equal(catalog.taskBoard.path, 'TASKS.md');
    assert.equal(catalog.taskBoard.rows[0].progressPath, 'docs/feat/progress.md');
    assert.equal(catalog.taskBoard.rows[0].progress.title, '根目录任务进度');
    assert.equal(catalog.taskBoard.rows[1].progressPath, '');
    assert.equal(catalog.progressFiles, undefined);
  });

  it('returns empty resolvedDirs when project root is inaccessible', async () => {
    const base = await makeTempDir();
    const catalog = await projectCatalog({ id: 'missing', name: 'Missing', root: path.join(base, 'nope') });
    assert.ok(catalog.error);
    assert.deepEqual(catalog.resolvedDirs, {
      inbox: null,
      bugs: null,
      tasks: null,
      taskBoard: null,
      knowledge: [],
    });
  });
});

describe('Layer 3 trackerRoots override & server validation', () => {
  it('uses configured trackerRoots to override automatic discovery when non-empty', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      '.scratch/noise/spec.md': '# Noise Feature\n',
      'a/b/c/d/e/custom-root/target-feat/spec.md': '# Deep Target Feature\n',
      'a/b/c/d/e/custom-root/target-feat/issues/01-go.md': '# 01 — 实施\n\n**Status:** ready-for-agent\n**Blocked by:** （无）\n',
    });

    // Without trackerRoots: depth 6 is beyond Layer 2 max walk depth, only .scratch/noise is found
    const autoCatalog = await projectCatalog({ id: 'p', name: 'P', root });
    assert.deepEqual(autoCatalog.features.map(f => f.id), ['.scratch/noise']);

    // With trackerRoots override: finds deep custom root and overrides .scratch/noise
    const overrideCatalog = await projectCatalog({
      id: 'p',
      name: 'P',
      root,
      trackerRoots: ['a/b/c/d/e/custom-root'],
    });
    assert.deepEqual(overrideCatalog.features.map(f => f.id), ['a/b/c/d/e/custom-root/target-feat']);
    assert.equal(overrideCatalog.features[0].sourceRoot, 'a/b/c/d/e/custom-root');
  });

  it('validates, persists, preserves, and clears trackerRoots via upsertProject and POST /api/projects', async () => {
    const base = await makeTempDir();
    const appDir = path.join(base, 'app');
    const proj = path.join(base, 'proj');
    const outside = path.join(base, 'outside-dir');
    await Promise.all([
      fs.mkdir(appDir, { recursive: true }),
      fs.mkdir(path.join(proj, 'docs', 'plan'), { recursive: true }),
      fs.mkdir(path.join(proj, 'custom'), { recursive: true }),
      fs.mkdir(outside, { recursive: true }),
    ]);
    await fs.symlink(outside, path.join(proj, 'linked-outside'), process.platform === 'win32' ? 'junction' : 'dir');

    const configPath = path.join(base, 'deck.local.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const server = createDeckServer({ configPath, appRoot: appDir });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const post = payload => fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      // Valid creation with trackerRoots
      const createdRes = await post({
        root: proj,
        name: 'MyProj',
        trackerRoots: 'docs/plan/\n./custom\n',
        documents: '',
      });
      assert.equal(createdRes.status, 201);
      let saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.deepEqual(saved.projects[0].trackerRoots, ['docs/plan', 'custom']);
      const projId = saved.projects[0].id;

      // Rejects traversal, absolute path, and symlink escape
      assert.equal((await post({ id: projId, root: proj, trackerRoots: '../outside-dir' })).status, 400);
      assert.equal((await post({ id: projId, root: proj, trackerRoots: outside })).status, 400);
      assert.equal((await post({ id: projId, root: proj, trackerRoots: 'linked-outside' })).status, 400);

      // Preserves existing trackerRoots when omitted in upsertProject
      await upsertProject(saved, { id: projId, root: proj, name: 'MyProj2', documents: '' });
      assert.deepEqual(saved.projects[0].trackerRoots, ['docs/plan', 'custom']);

      // Clears trackerRoots when explicitly sent as empty string in edit mode
      const clearedRes = await post({
        id: projId,
        mode: 'edit',
        root: proj,
        name: 'MyProj2',
        trackerRoots: '',
        documents: '',
      });
      assert.equal(clearedRes.status, 201);
      saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      assert.equal('trackerRoots' in saved.projects[0], false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});

describe('Frontend grouping, round-trip routing, and default feature priority', () => {
  it('annotates multiple sourceRoots inside option labels and round-trips slashed feature ids', () => {
    const project = {
      id: 'proj-1',
      name: 'SampleApp',
      root: 'C:/Projects/sample-app',
      adrs: [],
      other: [],
      features: [
        {
          id: 'docs/plan/d1',
          sourceRoot: 'docs/plan',
          kind: 'spec',
          name: 'D1 底座',
          spec: null,
          map: null,
          issues: [{ id: '1', name: '票1', path: 'docs/plan/d1/issues/01.md', blockerIds: [], blockers: '', complete: false, cancelled: false, active: false, ready: true, actionable: true, waiting: [], unknown: [], criteria: { checked: 0, total: 1 } }],
          mapSections: [],
          decisions: [],
          mtime: 3000,
        },
        {
          id: 'experiments/wuxing/.scratch',
          sourceRoot: 'experiments/wuxing/.scratch',
          kind: 'spec',
          name: '五行硬件',
          spec: null,
          map: null,
          issues: [],
          mapSections: [],
          decisions: [],
          mtime: 1000,
        },
      ],
    };

    const html = projectPage(project, undefined, { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
    const groupTitles = [...html.matchAll(/<optgroup label="([^"]+)">/g)].map(match => match[1]);
    assert.deepEqual(groupTitles, ['未开工（1）', '暂无票据（1）'], 'source roots no longer render as optgroups; each feature sits under the title of its own state');
    assert.match(html, /D1 底座（d1）（docs\/plan） · 0\/1<\/option>/, 'rows start with the name and its directory, then the source root; a ticket without a recorded status is not counted as ready to start');
    assert.match(html, /五行硬件（experiments\/wuxing\/\.scratch）<\/option>/, 'a feature directory that is itself the scan root stays annotated by its source root only; a plain spec carries no type tag');
    assert.match(html, /<option value="docs\/plan\/d1" selected>/);

    const hash = href('proj-1', 'docs/plan/d1');
    const parts = hash.slice(1).split('/').map(decodeURIComponent);
    assert.deepEqual(parts, ['project', 'proj-1', 'docs/plan/d1']);
  });

  it('selects default feature by active -> latest with incomplete tickets -> latest overall', () => {
    const mk = (id, mtime, issues, extra = {}) => ({
      id,
      name: id,
      mtime,
      issues,
      ...extra,
    });

    // 1. Active wins over newer incomplete
    const withActive = {
      features: [
        mk('newer-incomplete', 9000, [{ active: false, complete: false, cancelled: false }]),
        mk('older-active', 5000, [{ active: true, complete: false, cancelled: false }]),
      ],
    };
    assert.equal(current(withActive).id, 'older-active');

    // 2. Latest with incomplete/non-cancelled tickets wins over newer completed and over older map-with-current
    const withIncomplete = {
      features: [
        mk('newest-done', 9000, [{ active: false, complete: true, cancelled: false }]),
        mk('newer-incomplete', 7000, [{ active: false, complete: false, cancelled: false }]),
        mk('older-map-incomplete', 4000, [{ active: false, complete: false, cancelled: false }], { current: { title: 'Next' } }),
      ],
    };
    assert.equal(current(withIncomplete).id, 'newer-incomplete');

    // 3. When all completed/cancelled, picks most recently updated overall regardless of array order
    const allDone = {
      features: [
        mk('older-done', 2000, [{ active: false, complete: true, cancelled: false }]),
        mk('latest-cancelled', 8000, [{ active: false, complete: false, cancelled: true }]),
      ],
    };
    assert.equal(current(allDone).id, 'latest-cancelled');
  });
});
