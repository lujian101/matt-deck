import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { projectCatalog } from '../catalog.mjs';
import { createDeckServer } from '../server.mjs';
import {
  bugStatusMeta,
  buildCheckPrompt,
  projectPage,
  renderOverview,
} from '../public/app.js';
import { getLocale, setLocale } from '../public/i18n.mjs';

const tempDirs = [];
const previousLocale = getLocale();

beforeEach(() => { setLocale('zh-CN'); });

async function makeTempDir(prefix = 'matt-deck-inbox-bugs-') {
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

describe('catalog inbox and bugs scanning', () => {
  it('scans .agentic-dev/inbox/*.md and .agentic-dev/bugs/*.md, ignores placeholders, parses bug statuses, and keeps features clean', async () => {
    const root = await makeTempDir();
    await writeTree(root, {
      '.scratch/feat-1/spec.md': '# 正式特性\n',
      '.scratch/feat-1/issues/01-task.md': '# 01 — 正式票据\n\n**Status:** ready-for-agent\n**Blocked by:** （无）\n',
      '.agentic-dev/inbox/.gitkeep': '',
      '.agentic-dev/inbox/notes.txt': 'not markdown',
      '.agentic-dev/inbox/subdir.md/ignored.md': '# Nested\n',
      '.agentic-dev/inbox/01-idea-one.md': '# 01 — 支持键盘快捷键\n\n初步想法内容。\n',
      '.agentic-dev/inbox/plain-note.md': '没有一级标题的收件箱记录\n',
      '.agentic-dev/bugs/.gitkeep': '',
      '.agentic-dev/bugs/BUG-2026-001-open.md': '# BUG-2026-001 列表闪烁\n\n**Status:** open\n',
      '.agentic-dev/bugs/BUG-2026-002-zh.md': '# BUG-2026-002 内存升高\n\n- **状态**：`investigating`\n',
      '.agentic-dev/bugs/BUG-2026-003-fm.md': '---\ntitle: 文档标题\nstatus: fixing\n---\n# 弹窗关闭异常\n',
      '.agentic-dev/bugs/BUG-2026-004-fm-override.md': '---\ntitle: Wiki\nstatus: active\n---\n# 主题切换失效\n\n**Status:** feedback（待实机验证）\n',
      '.agentic-dev/bugs/BUG-2026-005-fixed.md': '# 导出失败\n\n状态：fixed\n',
      '.agentic-dev/bugs/BUG-2026-006-closed.md': '# 已关闭缺陷\n\nStatus: closed\n',
      '.agentic-dev/bugs/BUG-2026-007-wontfix.md': '# 暂不处理\n\nStatus: wontfix\n',
      '.agentic-dev/bugs/BUG-2026-008-nostatus.md': '# 未标状态缺陷\n\n无状态行。\n',
    });

    const catalog = await projectCatalog({ id: 'p1', name: 'Demo', root });
    assert.equal(catalog.error, undefined);

    // Formal features stay strictly isolated from inbox/bugs
    assert.equal(catalog.features.length, 1);
    assert.equal(catalog.features[0].issues.length, 1);
    assert.ok(!catalog.other.some(doc => doc.path.includes('.agentic-dev/inbox/') || doc.path.includes('.agentic-dev/bugs/')));

    // Inbox items (recursive scan includes nested .md, never treats subdir.md itself as a record)
    assert.equal(catalog.inbox.length, 3);
    const idea = catalog.inbox.find(item => item.path === '.agentic-dev/inbox/01-idea-one.md');
    const plain = catalog.inbox.find(item => item.path === '.agentic-dev/inbox/plain-note.md');
    const nested = catalog.inbox.find(item => item.path === '.agentic-dev/inbox/subdir.md/ignored.md');
    assert.equal(idea?.title, '支持键盘快捷键');
    assert.equal(typeof idea?.mtime, 'number');
    assert.equal(plain?.title, 'plain-note');
    assert.equal(nested?.title, 'Nested');
    assert.ok(!catalog.inbox.some(item => item.path === '.agentic-dev/inbox/subdir.md'));

    // Bug items and statuses
    assert.equal(catalog.bugs.length, 8);
    const byPath = new Map(catalog.bugs.map(bug => [bug.path, bug]));
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-001-open.md')?.title, 'BUG-2026-001 列表闪烁');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-001-open.md')?.status, 'open');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-002-zh.md')?.status, 'investigating');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-003-fm.md')?.status, 'fixing');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-004-fm-override.md')?.status, 'feedback（待实机验证）');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-005-fixed.md')?.status, 'fixed');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-006-closed.md')?.status, 'closed');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-007-wontfix.md')?.status, 'wontfix');
    assert.equal(byPath.get('.agentic-dev/bugs/BUG-2026-008-nostatus.md')?.status, '');
  });

  it('scans inbox recursively by sender subdir up to depth 3, skips archive/hidden/README, blocks escapes, and keeps bugs non-recursive', async () => {
    const base = await makeTempDir();
    const root = path.join(base, 'repo');
    const outside = path.join(base, 'outside');
    await writeTree(root, {
      '.agentic-dev/inbox/top.md': '# 顶层需求\n',
      '.agentic-dev/inbox/README.md': '# 收件箱说明\n',
      '.agentic-dev/inbox/liuzhan/20261225-1710_topic.md': '# 刘展的主题\n',
      '.agentic-dev/inbox/liuzhan/readme.md': '# 成员目录说明\n',
      '.agentic-dev/inbox/liuzhan/archive/old.md': '# 成员归档\n',
      '.agentic-dev/inbox/d1/d2/d3/depth-three.md': '# 深度三\n',
      '.agentic-dev/inbox/d1/d2/d3/d4/depth-four.md': '# 深度四\n',
      '.agentic-dev/inbox/archive/2026-12/done.md': '# 已归档\n',
      '.agentic-dev/inbox/_archive/legacy.md': '# 下划线归档\n',
      '.agentic-dev/inbox/Archive/upper.md': '# 大写归档\n',
      '.agentic-dev/inbox/.hidden/note.md': '# 隐藏目录笔记\n',
      '.agentic-dev/bugs/BUG-top.md': '# 顶层缺陷\n\n**Status:** open\n',
      '.agentic-dev/bugs/liuzhan/BUG-nested.md': '# 嵌套缺陷\n\n**Status:** open\n',
    });
    await writeTree(outside, {
      'secret.md': '# 越界文件\n',
    });
    await fs.symlink(outside, path.join(root, '.agentic-dev', 'inbox', 'escape-dir'), process.platform === 'win32' ? 'junction' : 'dir');

    const catalog = await projectCatalog({ id: 'p-rec', name: 'Recursive', root });
    assert.equal(catalog.error, undefined);

    assert.deepEqual(
      catalog.inbox.map(item => item.path).sort(),
      [
        '.agentic-dev/inbox/d1/d2/d3/depth-three.md',
        '.agentic-dev/inbox/liuzhan/20261225-1710_topic.md',
        '.agentic-dev/inbox/top.md',
      ],
    );
    assert.deepEqual(catalog.bugs.map(item => item.path), ['.agentic-dev/bugs/BUG-top.md']);
  });

  it('returns empty inbox and bugs arrays when directories do not exist and blocks symlink escapes', async () => {
    const base = await makeTempDir();
    const root = path.join(base, 'repo');
    const outside = path.join(base, 'outside');
    await fs.mkdir(path.join(root, '.agentic-dev', 'inbox'), { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'secret.md'), '# Secret\n\n**Status:** open\n', 'utf8');

    // Symlink escape for bugs dir and symlink escape file inside inbox
    await fs.symlink(outside, path.join(root, '.agentic-dev', 'bugs'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.symlink(path.join(outside, 'secret.md'), path.join(root, '.agentic-dev', 'inbox', 'leak.md'), 'file').catch(() => {});

    const catalog = await projectCatalog({ id: 'p2', name: 'Safe', root });
    assert.deepEqual(catalog.inbox, []);
    assert.deepEqual(catalog.bugs, []);

    // Plain repo without .agentic-dev at all
    const cleanRoot = path.join(base, 'clean');
    await fs.mkdir(cleanRoot, { recursive: true });
    const cleanCatalog = await projectCatalog({ id: 'p3', name: 'Clean', root: cleanRoot });
    assert.deepEqual(cleanCatalog.inbox, []);
    assert.deepEqual(cleanCatalog.bugs, []);
  });
});

describe('frontend inbox and bugs rendering & metric isolation', () => {
  it('excludes inbox and bugs from overview formal ticket metrics and project card progress', () => {
    const project = {
      id: 'proj-1',
      name: '工作台',
      root: 'C:/Projects/proj-1',
      adrs: [],
      other: [],
      features: [
        {
          id: 'feat-1',
          name: '核心特性',
          spec: null,
          map: null,
          issues: [
            {
              id: '1',
              name: '已完成票',
              path: '.scratch/feat-1/issues/01.md',
              mtime: 1000,
              status: 'done',
              kind: 'implementation',
              blockerIds: [],
              blockers: '',
              complete: true,
              cancelled: false,
              active: false,
              ready: false,
              acceptance: false,
              decision: false,
              waiting: [],
              unknown: [],
              actionable: false,
              criteria: { checked: 1, total: 1 },
            },
          ],
          mapSections: [],
          decisions: [],
          mtime: 1000,
        },
      ],
      inbox: [
        { title: '待定需求 A', path: '.agentic-dev/inbox/a.md', mtime: 2000 },
        { title: '待定需求 B', path: '.agentic-dev/inbox/b.md', mtime: 2000 },
      ],
      bugs: [
        { title: 'BUG-1', path: '.agentic-dev/bugs/BUG-1.md', mtime: 3000, status: 'open' },
        { title: 'BUG-2', path: '.agentic-dev/bugs/BUG-2.md', mtime: 3000, status: 'investigating' },
      ],
    };

    const html = renderOverview({ projects: [project], attentionExpanded: false });
    // Formal progress stays 1 / 1, 0 可开工, 0 阻塞或待核对
    assert.match(html, /<strong>1 \/ 1<\/strong>/);
    assert.match(html, /0 可开工/);
    assert.match(html, /0 阻塞或待核对/);
    // Top metric for actionable tickets stays 0 (not polluted by open bugs or inbox)
    assert.match(html, /<small>可开工票据<\/small><strong>0<\/strong>/);
  });

  it('does not render triage tab or blank sections when inbox and bugs are both empty', () => {
    const project = {
      id: 'proj-clean',
      name: 'CleanProj',
      root: 'C:/Projects/clean',
      adrs: [],
      other: [],
      features: [
        {
          id: 'feat-1',
          name: '特性一',
          spec: null,
          map: null,
          issues: [],
          mapSections: [],
          decisions: [],
          mtime: 1000,
        },
      ],
      inbox: [],
      bugs: [],
    };

    const html = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
    assert.equal(html.includes('data-mode="triage"'), false);
    assert.equal(html.includes('收件箱与缺陷'), false);

    // Even if mode='triage' is stale in state, it must not render empty triage sections
    const staleHtml = projectPage(project, 'feat-1', { mode: 'triage', issueFilter: 'all', issueQuery: '' });
    assert.equal(staleHtml.includes('aria-label="收件箱"'), false);
    assert.equal(staleHtml.includes('aria-label="缺陷记录"'), false);
  });

  it('renders triage tab and read-only inbox/bugs sections with status badges, doc preview buttons, check copy buttons, and escaping', () => {
    const project = {
      id: 'proj-triage',
      name: 'TriageProj',
      root: 'C:/Projects/triage',
      adrs: [],
      other: [],
      features: [
        {
          id: 'feat-1',
          name: '特性一',
          spec: null,
          map: null,
          issues: [],
          mapSections: [],
          decisions: [],
          mtime: 1000,
        },
      ],
      inbox: [
        { title: '<script>alert(1)</script>需求', path: '.agentic-dev/inbox/xss.md', mtime: 1700000000000 },
      ],
      bugs: [
        { title: 'BUG-2026-001 崩溃', path: '.agentic-dev/bugs/BUG-2026-001.md', mtime: 1700000000000, status: 'investigating' },
      ],
    };

    const tabHtml = projectPage(project, 'feat-1', { mode: 'tickets', issueFilter: 'all', issueQuery: '' });
    assert.match(tabHtml, /data-mode="triage"/);
    assert.match(tabHtml, /收件箱与缺陷/);

    const triageHtml = projectPage(project, 'feat-1', { mode: 'triage', issueFilter: 'all', issueQuery: '' });
    assert.match(triageHtml, /aria-label="收件箱"/);
    assert.match(triageHtml, /aria-label="缺陷记录"/);
    assert.match(triageHtml, /data-doc="\.agentic-dev\/inbox\/xss\.md"/);
    assert.match(triageHtml, /data-doc="\.agentic-dev\/bugs\/BUG-2026-001\.md"/);
    assert.match(triageHtml, /data-check="\.agentic-dev\/inbox\/xss\.md"/);
    assert.match(triageHtml, /data-check="\.agentic-dev\/bugs\/BUG-2026-001\.md"/);
    assert.match(triageHtml, /排查中/);
    assert.match(triageHtml, /investigating/);

    // Strict XSS escaping and CSP compliance (no raw <script>, no inline style/onclick)
    assert.equal(triageHtml.includes('<script>'), false);
    assert.ok(triageHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;需求'));
    assert.equal(/\sonclick\s*=|\sstyle\s*=/i.test(triageHtml), false);
  });

  it('handles projects without features that have only inbox or only bugs without rendering empty sibling sections', () => {
    const bugsOnlyProject = {
      id: 'proj-bugs-only',
      name: 'BugsOnly',
      root: 'C:/Projects/bugs-only',
      adrs: [],
      other: [{ name: 'README', path: 'README.md', mtime: 1000 }],
      features: [],
      inbox: [],
      bugs: [
        { title: 'BUG-01', path: '.agentic-dev/bugs/BUG-01.md', mtime: 2000, status: 'open' },
      ],
    };

    const html = projectPage(bugsOnlyProject, undefined, {});
    assert.match(html, /data-mode="triage" aria-pressed="true"/);
    assert.match(html, /data-mode="docs" aria-pressed="false"/);
    assert.equal(html.includes('aria-label="收件箱"'), false);
    assert.match(html, /aria-label="缺陷记录"/);
    assert.match(html, /待排查/);
    assert.match(html, /data-doc="\.agentic-dev\/bugs\/BUG-01\.md"/);

    const docsHtml = projectPage(bugsOnlyProject, undefined, { mode: 'docs' });
    assert.match(docsHtml, /data-mode="docs" aria-pressed="true"/);
    assert.match(docsHtml, /data-doc="README\.md"/);
  });

  it('maps all bug status badges and builds check prompts for bugs and inbox items', () => {
    assert.deepEqual(bugStatusMeta('open'), { label: '待排查', tone: 'red' });
    assert.deepEqual(bugStatusMeta('investigating'), { label: '排查中', tone: 'blue' });
    assert.deepEqual(bugStatusMeta('fixing'), { label: '修复中', tone: 'purple' });
    assert.deepEqual(bugStatusMeta('feedback（待验证）'), { label: '待验证', tone: 'amber' });
    assert.deepEqual(bugStatusMeta('fixed'), { label: '已修复', tone: 'green' });
    assert.deepEqual(bugStatusMeta('closed'), { label: '已关闭', tone: 'green' });
    assert.deepEqual(bugStatusMeta('wontfix'), { label: '不修复', tone: '' });
    assert.deepEqual(bugStatusMeta(''), { label: '未记录状态', tone: '' });

    const project = {
      id: 'p',
      name: 'Demo',
      root: 'C:/Projects/demo',
      features: [],
      inbox: [{ title: '新想法', path: '.agentic-dev/inbox/idea.md', mtime: 1000 }],
      bugs: [{ title: 'BUG-9', path: '.agentic-dev/bugs/BUG-9.md', mtime: 1000, status: 'fixing' }],
    };

    const bugPrompt = buildCheckPrompt(project, '.agentic-dev/bugs/BUG-9.md');
    assert.match(bugPrompt, /Demo/);
    assert.match(bugPrompt, /BUG-9/);
    assert.match(bugPrompt, /\.agentic-dev\/bugs\/BUG-9\.md/);
    assert.match(bugPrompt, /fixing/);

    const inboxPrompt = buildCheckPrompt(project, '.agentic-dev/inbox/idea.md');
    assert.match(inboxPrompt, /Demo/);
    assert.match(inboxPrompt, /新想法/);
    assert.match(inboxPrompt, /\.agentic-dev\/inbox\/idea\.md/);
  });
});

describe('HTTP server /api/deck and /api/doc integration for inbox and bugs', () => {
  it('exposes inbox and bugs via /api/deck and serves their markdown previews via /api/doc', async () => {
    const base = await makeTempDir();
    const appDir = path.join(base, 'app');
    const proj = path.join(base, 'proj');
    await fs.mkdir(appDir, { recursive: true });
    await writeTree(proj, {
      '.agentic-dev/inbox/01-idea.md': '# 01 — 快捷命令\n\n支持全局快捷入口。\n',
      '.agentic-dev/bugs/BUG-2026-001.md': '# BUG-2026-001 滚动抖动\n\n**Status:** open\n\n复现步骤见下。\n',
    });

    const configPath = path.join(base, 'deck.local.json');
    await fs.writeFile(configPath, JSON.stringify({
      projects: [{ id: 'proj-http', name: 'HttpProj', root: proj }],
      handoffs: [],
    }), 'utf8');

    const server = createDeckServer({ configPath, appRoot: appDir });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const deckRes = await fetch(`${baseUrl}/api/deck`);
      assert.equal(deckRes.status, 200);
      const deck = await deckRes.json();
      assert.equal(deck.projects.length, 1);
      const [item] = deck.projects;
      assert.equal(item.features.length, 0);
      assert.equal(item.inbox.length, 1);
      assert.equal(item.inbox[0].title, '快捷命令');
      assert.equal(item.bugs.length, 1);
      assert.equal(item.bugs[0].status, 'open');

      const inboxDocRes = await fetch(`${baseUrl}/api/doc?project=proj-http&file=${encodeURIComponent(item.inbox[0].path)}`);
      assert.equal(inboxDocRes.status, 200);
      const inboxDoc = await inboxDocRes.json();
      assert.equal(inboxDoc.title, '快捷命令');
      assert.match(inboxDoc.html, /支持全局快捷入口/);

      const bugDocRes = await fetch(`${baseUrl}/api/doc?project=proj-http&file=${encodeURIComponent(item.bugs[0].path)}`);
      assert.equal(bugDocRes.status, 200);
      const bugDoc = await bugDocRes.json();
      assert.equal(bugDoc.title, 'BUG-2026-001 滚动抖动');
      assert.match(bugDoc.html, /复现步骤见下/);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('scans .out-of-scope/*.md archives while skipping README.md and serves them via /api/doc', async () => {
    const base = await makeTempDir();
    const appDir = path.join(base, 'app');
    const proj = path.join(base, 'proj-oos');
    await fs.mkdir(appDir, { recursive: true });
    await writeTree(proj, {
      '.out-of-scope/dark-mode.md': '# 暗色模式定制\n\n原因说明。\n',
      '.out-of-scope/README.md': '# 说明\n\n应跳过。\n',
      '.out-of-scope/notes.txt': 'ignored',
    });

    const configPath = path.join(base, 'deck.local.json');
    await fs.writeFile(configPath, JSON.stringify({
      projects: [{ id: 'proj-oos', name: 'OosProj', root: proj }],
      handoffs: [],
    }), 'utf8');

    const server = createDeckServer({ configPath, appRoot: appDir });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const deckRes = await fetch(`${baseUrl}/api/deck`);
      assert.equal(deckRes.status, 200);
      const deck = await deckRes.json();
      const [item] = deck.projects;
      assert.equal(item.outOfScope.length, 1);
      assert.equal(item.outOfScope[0].path, '.out-of-scope/dark-mode.md');
      assert.equal(item.outOfScope[0].name, '暗色模式定制');

      const docRes = await fetch(`${baseUrl}/api/doc?project=proj-oos&file=${encodeURIComponent(item.outOfScope[0].path)}`);
      assert.equal(docRes.status, 200);
      const doc = await docRes.json();
      assert.equal(doc.title, '暗色模式定制');
      assert.match(doc.html, /原因说明/);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});

