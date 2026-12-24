import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parseTriageLabelsDoc, projectCatalog } from '../catalog.mjs';
import { createSampleProject } from './support/sample-project.mjs';

const tempDirs = [];

async function makeSample(name) {
  const root = await createSampleProject(name);
  tempDirs.push(root);
  return root;
}

const readSampleFile = (root, relative) => fs.readFile(path.join(root, relative), 'utf8');

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('sample project generator', () => {
  it('creates a fresh directory under the system temp directory for each call', async () => {
    const first = await makeSample('unrecognized');
    const second = await makeSample('unrecognized');
    const tmp = await fs.realpath(os.tmpdir());
    assert.equal(path.dirname(first), tmp);
    assert.equal(path.dirname(second), tmp);
    assert.notEqual(first, second);
    assert.ok((await fs.stat(first)).isDirectory());
  });

  it('rejects sample names that are not defined', async () => {
    await assert.rejects(() => createSampleProject('unknown-sample'), /unknown-sample/);
  });
});

describe('projectCatalog on real-format sample projects', () => {
  const feature = (catalog, id) => catalog.features.find(item => item.id === id);
  const ticket = (issues, id) => issues.find(item => item.id === id);
  const explorationId = '.scratch/overdue-reminder';

  it('full: reads one exploration map and three specs, and classifies tickets by type', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    assert.equal(catalog.error, undefined);
    assert.deepEqual(catalog.features.map(item => item.id).sort(), [
      explorationId,
      '.scratch/renewal',
      '.scratch/reservation',
      '.scratch/return-date',
    ]);

    const exploration = feature(catalog, explorationId);
    assert.equal(exploration.map.path, `${explorationId}/map.md`);
    assert.equal(exploration.spec, null);
    assert.deepEqual(
      exploration.issues.map(item => [item.id, item.type, item.kind]),
      [
        ['1', 'research', 'exploration'],
        ['2', 'prototype', 'exploration'],
        ['3', 'grilling', 'exploration'],
        ['4', 'task', 'exploration'],
        ['5', 'implementation', 'implementation'],
        ['6', '', 'implementation'],
      ],
    );
    // Statuses cover resolved, ready to start, claimed and blocked.
    assert.equal(ticket(exploration.issues, '4').complete, true);
    assert.equal(ticket(exploration.issues, '1').actionable, true);
    assert.equal(ticket(exploration.issues, '2').active, true);
    assert.deepEqual(ticket(exploration.issues, '3').waiting, ['2']);

    const specs = [
      ['.scratch/reservation', '支持图书预约'],
      ['.scratch/renewal', '支持到期前续借'],
      ['.scratch/return-date', '归还日期按闭馆时间顺延'],
    ];
    for (const [id, name] of specs) {
      const spec = feature(catalog, id);
      assert.equal(spec.spec.path, `${id}/spec.md`);
      assert.equal(spec.spec.name, name);
      assert.equal(spec.map, null);
      assert.deepEqual(spec.issues, []);
    }
  });

  it('full: attaches the recognised template sections to the spec record with list-item counts', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });

    // Template sections complete: three sections in the fixed order.
    const reservation = feature(catalog, '.scratch/reservation').spec;
    assert.deepEqual(reservation.sections.map(section => [section.id, section.label, section.count]), [
      ['stories', '用户故事', 3],
      ['testing', '测试决策', 2],
      ['scope', '范围之外', 2],
    ]);
    assert.equal(reservation.sections[0].body, [
      '1. 作为读者，需要对已借出的馆藏发起预约，以便在归还后第一时间借到。',
      '2. 作为读者，需要查看自己的排队位次，以便决定继续等待或另选馆藏。',
      '3. 作为图书管理员，需要取消长期未取的预约，以便释放保留中的馆藏。',
    ].join('\n'));
    assert.equal(reservation.sections[1].body, '- 单元测试覆盖排队、取消与超时释放三条路径。\n- 浏览器回归覆盖预约按钮在宽屏与窄屏下的显示。');
    assert.equal(reservation.sections[2].body, '- 预约费用与违约金。\n- 跨馆预约。');
    // Rendered HTML is attached by the route core, not by the scan.
    assert.ok(reservation.sections.every(section => !('html' in section)));

    // Testing decisions and out of scope missing: only user stories are recognised.
    const renewal = feature(catalog, '.scratch/renewal').spec;
    assert.deepEqual(renewal.sections.map(section => [section.id, section.count]), [['stories', 2]]);
    assert.equal(renewal.sections[0].body, [
      '1. 作为读者，需要在到期前自助续借一次，以便不必到馆办理。',
      '2. 作为图书管理员，需要看到续借次数，以便核对超限续借。',
    ].join('\n'));

    // Not sectioned by the template: no sections field, summary still present.
    const returnDate = feature(catalog, '.scratch/return-date').spec;
    assert.equal('sections' in returnDate, false);
    assert.ok(returnDate.summary.startsWith('应还日期落在闭馆日时'));
  });

  it('full: keeps implementation decisions in the decisions list and out of the spec sections', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });

    const renewal = feature(catalog, '.scratch/renewal');
    assert.deepEqual(renewal.decisions.map(decision => [decision.title, decision.path]), [
      ['实施决策', '.scratch/renewal/spec.md'],
    ]);
    assert.equal(renewal.decisions[0].body, '- 每笔借阅只能续借一次。\n- 已被预约的馆藏不允许续借。');
    assert.deepEqual(renewal.spec.sections.map(section => section.id), ['stories']);
    assert.ok(!JSON.stringify(renewal.spec.sections).includes('每笔借阅只能续借一次'));

    const exploration = feature(catalog, explorationId);
    assert.equal(exploration.spec, null);
    assert.deepEqual(exploration.decisions.map(decision => decision.title), ['决策索引']);
  });

  it('full: maps local status words through the triage table', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    const { issues } = feature(catalog, explorationId);

    assert.equal(ticket(issues, '1').status, 'ready');
    assert.equal(ticket(issues, '1').canonicalStatus, 'ready-for-agent');
    assert.equal(ticket(issues, '5').canonicalStatus, 'ready-for-human');
    assert.equal(ticket(issues, '6').status, 'open');
    assert.equal(ticket(issues, '6').canonicalStatus, 'needs-triage');
    assert.equal(ticket(issues, '6').ready, false);
  });

  it('full: reads inbox items, bugs, the ADR, language files and the task board', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });

    assert.deepEqual(catalog.inbox.map(item => item.title).sort(), ['导出逾期名单报表', '支持离线登记预约']);
    assert.deepEqual(
      Object.fromEntries(catalog.bugs.map(item => [item.path, item.status])),
      {
        '.agentic-dev/bugs/BUG-2026-11-001-预约列表出现重复行.md': 'open',
        '.agentic-dev/bugs/BUG-2026-11-002-归还日期偏移一天.md': 'investigating',
        '.agentic-dev/bugs/BUG-2026-11-003-逾期提醒重复发送.md': 'fixing',
        '.agentic-dev/bugs/BUG-2026-11-004-借阅记录导出乱码.md': 'fixed',
      },
    );
    assert.deepEqual(catalog.adrs.map(item => item.path), ['docs/adr/0001-reminder-channels.md']);
    assert.deepEqual(
      Object.fromEntries(catalog.other.map(item => [item.path, item.name])),
      {
        'GLOSSARY.md': '通用语言表',
        'CONTEXT.md': '领域上下文',
        'UBIQUITOUS_LANGUAGE.md': '通用语言',
        '.agentic-dev/tasks/_taskboard.md': '任务面板',
      },
    );
  });

  it('full: attaches the parsed task board with its seven task rows in board order', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    assert.deepEqual(catalog.taskBoard, {
      path: '.agentic-dev/tasks/_taskboard.md',
      recognized: true,
      rows: [
        {
          title: '支持图书预约', module: 'circulation', status: 'not-started', note: '待开始', updated: '2026-11-28',
          progressPath: '.agentic-dev/tasks/reservation/progress.md',
          progress: {
            path: '.agentic-dev/tasks/reservation/progress.md', title: '支持图书预约进度',
            updated: '2026-11-28', status: 'active', next: '按规格拆分实施票并核对前置依赖',
          },
        },
        {
          title: '支持到期前续借', module: 'circulation', status: 'in-progress', note: '开发中（下一步：补齐续借次数校验）', updated: '2026-11-27',
          progressPath: '.agentic-dev/tasks/renewal/progress.md',
          progress: { path: '.agentic-dev/tasks/renewal/progress.md', title: '支持到期前续借进度', updated: '2026-11-27', status: 'active', next: '' },
        },
        {
          title: '上线逾期提醒（短信渠道）', module: 'notification', status: 'paused', note: '暂停（进度；等待短信通道配额确认）', updated: '2026-11-26',
          progressPath: '.agentic-dev/tasks/overdue-reminder/progress.md',
          progress: { path: '.agentic-dev/tasks/overdue-reminder/progress.md', title: '上线逾期提醒进度', updated: '2026-11-26', status: 'active', next: '' },
        },
        {
          title: '归还日期按闭馆时间顺延', module: 'circulation', status: 'done', note: '已完成（规格验收通过）', updated: '2026-11-20',
          progressPath: '.agentic-dev/tasks/return-date/progress.md',
          progress: { path: '.agentic-dev/tasks/return-date/progress.md', title: '归还日期按闭馆时间顺延进度', updated: '2026-11-20', status: 'active', next: '' },
        },
        { title: '导出逾期名单报表', module: 'report', status: 'in-progress', note: '待验收（待流通组现场确认）', updated: '2026-11-17', progressPath: '' },
        { title: '借阅记录检索提速', module: 'search', status: 'unmarked', note: '排期中', updated: '2026-11-15', progressPath: '' },
        { title: '对账脚本接入定时任务（待运维确认）', module: 'ops', status: 'cancelled', note: '已取消', updated: '2026-11-12', progressPath: '' },
      ],
    });
    // The board stays a listed document, so the project docs tree keeps showing it.
    assert.ok(catalog.other.some(item => item.path === '.agentic-dev/tasks/_taskboard.md'));
  });

  it('full: lists the progress files of the tasks directory with their metadata', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    assert.deepEqual(catalog.progressFiles, [
      { path: '.agentic-dev/tasks/card-loss/progress.md', title: '支持读者证挂失进度', updated: '2026-11-15' },
      { path: '.agentic-dev/tasks/overdue-reminder/progress.md', title: '上线逾期提醒进度', updated: '2026-11-26' },
      { path: '.agentic-dev/tasks/renewal/progress.md', title: '支持到期前续借进度', updated: '2026-11-27' },
      { path: '.agentic-dev/tasks/reservation/progress.md', title: '支持图书预约进度', updated: '2026-11-28' },
      { path: '.agentic-dev/tasks/return-date/progress.md', title: '归还日期按闭馆时间顺延进度', updated: '2026-11-20' },
    ]);
  });

  it('full: parses the three language files into glossary records, one per layout', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    assert.deepEqual(catalog.glossaryFiles, [
      {
        path: 'CONTEXT.md', name: '领域上下文', recognized: true, categories: ['流通', '逾期'],
        terms: [
          { term: '馆藏', definition: '可供借阅或预约的实体或数字资源。', aliases: ['藏书', '书目'], category: '流通' },
          { term: '借阅', definition: '读者把馆藏带离馆并在到期前归还的行为。', aliases: [], category: '流通' },
          { term: '续借', definition: '在到期前延长一次借阅期限的行为。', aliases: ['延期'], category: '流通' },
          { term: '逾期', definition: '超过应还日期仍未归还的状态。', aliases: ['超期', '过期'], category: '逾期' },
          { term: '保留期', definition: '预约的馆藏归还后，为首位预约读者保留的时长。', aliases: [], category: '逾期' },
        ],
      },
      {
        path: 'GLOSSARY.md', name: '通用语言表', recognized: true, categories: [],
        terms: [
          { term: '馆藏', definition: '可供借阅或预约的实体或数字资源。', aliases: [], category: '' },
          { term: '借阅', definition: '读者把馆藏带离馆并在到期前归还的行为。', aliases: [], category: '' },
          { term: '预约', definition: '馆藏暂不可借时，读者排队等位的行为。', aliases: [], category: '' },
          { term: '续借', definition: '在到期前延长一次借阅期限的行为。', aliases: [], category: '' },
          { term: '逾期', definition: '超过应还日期仍未归还的状态。', aliases: [], category: '' },
        ],
      },
      {
        path: 'UBIQUITOUS_LANGUAGE.md', name: '通用语言', recognized: true, categories: ['流通', '逾期'],
        terms: [
          { term: '馆藏', definition: '可供借阅或预约的实体或数字资源。', aliases: ['藏书', '书目'], category: '流通' },
          { term: '预约', definition: '馆藏暂不可借时，读者排队等位的行为。', aliases: ['排队', '占位'], category: '流通' },
          { term: '保留期', definition: '预约的馆藏归还后，为首位预约读者保留的时长。', aliases: ['锁定'], category: '流通' },
          { term: '逾期', definition: '超过应还日期仍未归还的状态。', aliases: ['超期', '过期'], category: '逾期' },
        ],
      },
    ]);
    // The language files stay listed documents, so the project docs tree keeps showing them.
    for (const file of catalog.glossaryFiles) {
      assert.ok(catalog.other.some(item => item.path === file.path && item.name === file.name), file.path + ' stays in other');
    }
  });

  it('config-defects: parses the on-disk conventional language file and skips the registered one that is missing', async () => {
    const catalog = await projectCatalog({ id: 'p2', name: 'P2', root: await makeSample('config-defects') });
    assert.deepEqual(catalog.glossaryFiles, [
      {
        path: 'CONTEXT.md', name: '领域上下文', recognized: true, categories: [],
        terms: [
          { term: '借阅上限', definition: '读者同时在借的馆藏数量上限。', aliases: [], category: '' },
          { term: '读者等级', definition: '读者档案中决定借阅上限的分级。', aliases: [], category: '' },
        ],
      },
    ]);
  });

  it('unrecognized: keeps the prose language file in the glossary records with its unrecognised mark', async () => {
    const catalog = await projectCatalog({ id: 'p3', name: 'P3', root: await makeSample('unrecognized') });
    assert.deepEqual(catalog.glossaryFiles, [
      { path: 'GLOSSARY.md', name: '通用语言表', recognized: false, categories: [], terms: [] },
    ]);
  });

  it('omits the glossary field when the project has no language file', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-no-glossary-'));
    tempDirs.push(base);
    const root = path.join(base, 'project');
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, 'README.md'), '# 无语言文件项目\n', 'utf8');
    const catalog = await projectCatalog({ id: 'p4', name: 'P4', root });
    assert.equal('glossaryFiles' in catalog, false);
  });

  it('full: counts research tickets and the documents of both knowledge source directories', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    assert.equal(catalog.knowledge.knowledgeCount, 2);
    assert.equal(catalog.knowledge.logCount, 2);
    // The ticket list reuses the parsed exploration ticket records of the features.
    const parsed = feature(catalog, explorationId).issues.find(item => item.id === '1');
    assert.deepEqual(catalog.knowledge.tickets, [parsed]);
    const [ticket] = catalog.knowledge.tickets;
    assert.equal(ticket.name, '调研逾期提醒的触发时机');
    assert.equal(ticket.path, '.scratch/overdue-reminder/issues/01-research-reminder-timing.md');
    assert.equal(ticket.kind, 'exploration');
    assert.equal(ticket.type, 'research');
    assert.equal(ticket.status, 'ready');
  });

  it('config-defects and unrecognized: omit the knowledge field without research tickets or source documents', async () => {
    for (const [id, name] of [['p2', 'config-defects'], ['p3', 'unrecognized']]) {
      const catalog = await projectCatalog({ id, name, root: await makeSample(name) });
      assert.equal('knowledge' in catalog, false, name);
    }
  });

  it('sets the knowledge field for source documents alone and counts direct children only', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-knowledge-census-'));
    tempDirs.push(base);
    const root = path.join(base, 'project');
    await fs.mkdir(path.join(root, '.agentic-dev', 'knowledge', 'nested'), { recursive: true });
    await fs.writeFile(path.join(root, '.agentic-dev', 'knowledge', 'note.md'), '# 笔记\n', 'utf8');
    // Nested documents and non-markdown files do not enter the census.
    await fs.writeFile(path.join(root, '.agentic-dev', 'knowledge', 'nested', 'inner.md'), '# 子目录\n', 'utf8');
    await fs.writeFile(path.join(root, '.agentic-dev', 'knowledge', 'notes.txt'), 'plain', 'utf8');
    const catalog = await projectCatalog({ id: 'p5', name: 'P5', root });
    assert.deepEqual(catalog.knowledge, { tickets: [], knowledgeCount: 1, logCount: 0 });
  });

  it('marks a missing progress file, follows directory and plain-document links, and clears the rest', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-task-progress-'));
    tempDirs.push(base);
    const root = path.join(base, 'project');
    await fs.mkdir(path.join(root, '.agentic-dev/tasks/has-dir'), { recursive: true });
    await fs.mkdir(path.join(root, '.agentic-dev/tasks/empty-dir'), { recursive: true });
    await fs.mkdir(path.join(root, '.agentic-dev/tasks/no-meta'), { recursive: true });
    await fs.writeFile(path.join(root, '.agentic-dev/tasks/has-dir/progress.md'), '---\ntitle: 目录型进度\nupdated: 2026-11-30\n---\n\n# 目录型进度\n', 'utf8');
    await fs.writeFile(path.join(root, '.agentic-dev/tasks/no-meta/progress.md'), '# 无元信息进度\n', 'utf8');
    await fs.writeFile(path.join(root, '.agentic-dev/tasks/notes.md'), '# 提醒服务笔记\n', 'utf8');
    await fs.writeFile(path.join(root, '.agentic-dev/tasks/_taskboard.md'), [
      '# 任务面板',
      '',
      '| 任务 | 状态 |',
      '|------|------|',
      '| [[tasks/gone/progress\\|缺失的进度]] | 🔴待开始 |',
      '| [缺失的标准链接](gone-standard/progress.md) | 🔴待开始 |',
      '| [[has-dir|目录入口]] | 🟡开发中 |',
      '| [[notes|普通文档]] | 🟡开发中 |',
      '| [[empty-dir|空目录]] | 🟡开发中 |',
      '| [[specs/pending|不存在的普通文档]] | 🟡开发中 |',
    ].join('\n'), 'utf8');

    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root });
    const rows = catalog.taskBoard.rows;
    // A link named progress.md that is not on disk stays on the row, marked missing.
    assert.equal(rows[0].progressPath, '.agentic-dev/tasks/gone/progress.md');
    assert.deepEqual(rows[0].progress, { path: '.agentic-dev/tasks/gone/progress.md', missing: true });
    assert.deepEqual(rows[1].progress, { path: '.agentic-dev/tasks/gone-standard/progress.md', missing: true });
    // A directory target is followed to the progress.md inside it.
    assert.equal(rows[2].progressPath, '.agentic-dev/tasks/has-dir/progress.md');
    assert.deepEqual(rows[2].progress, {
      path: '.agentic-dev/tasks/has-dir/progress.md', title: '目录型进度', updated: '2026-11-30', status: '', next: '',
    });
    // A link that exists as a file counts as an entry whatever its name.
    assert.equal(rows[3].progressPath, '.agentic-dev/tasks/notes.md');
    assert.equal(rows[3].progress.title, 'notes');
    // A directory without a progress.md and a document that is not on disk are not entries.
    assert.equal(rows[4].progressPath, '');
    assert.equal('progress' in rows[4], false);
    assert.equal(rows[5].progressPath, '');
    assert.equal('progress' in rows[5], false);

    // The progress file census reads only the first-level task directories; a file without
    // frontmatter falls back to its directory name and the file's modification date.
    assert.deepEqual(
      catalog.progressFiles.map(item => [item.path, item.title]),
      [
        ['.agentic-dev/tasks/has-dir/progress.md', '目录型进度'],
        ['.agentic-dev/tasks/no-meta/progress.md', 'no-meta'],
      ],
    );
    assert.match(catalog.progressFiles[1].updated, /^\d{4}-\d{2}-\d{2}$/);
  });

  it('full: triage table maps a local status word for each of the five roles', async () => {
    const table = parseTriageLabelsDoc(await readSampleFile(await makeSample('full'), 'docs/agents/triage-labels.md'));
    assert.deepEqual([...table], [
      ['open', 'needs-triage'],
      ['blocked-info', 'needs-info'],
      ['ready', 'ready-for-agent'],
      ['ready-human', 'ready-for-human'],
      ['wontfix', 'wontfix'],
    ]);
  });

  it('config-defects: triage table lacks the needs-info role', async () => {
    const table = parseTriageLabelsDoc(await readSampleFile(await makeSample('config-defects'), 'docs/agents/triage-labels.md'));
    assert.deepEqual([...table], [
      ['open', 'needs-triage'],
      ['ready', 'ready-for-agent'],
      ['ready-human', 'ready-for-human'],
      ['wontfix', 'wontfix'],
    ]);
  });

  it('config-defects: leaves the status word of the missing role unmapped while other mappings apply', async () => {
    const catalog = await projectCatalog({ id: 'p2', name: 'P2', root: await makeSample('config-defects') });
    const { issues } = feature(catalog, '.scratch/borrow-limit');

    assert.deepEqual(
      issues.map(item => [item.id, item.status]),
      [['1', 'blocked-info'], ['2', 'ready'], ['3', 'ready-human'], ['4', 'open']],
    );
    assert.equal('canonicalStatus' in ticket(issues, '1'), false);
    assert.equal(ticket(issues, '1').ready, false);
    assert.equal(ticket(issues, '2').canonicalStatus, 'ready-for-agent');
    assert.equal(ticket(issues, '2').ready, true);
    assert.equal(ticket(issues, '2').actionable, true);
    assert.equal(ticket(issues, '3').canonicalStatus, 'ready-for-human');
    assert.equal(ticket(issues, '4').canonicalStatus, 'needs-triage');
  });

  it('config-defects: still reads the unregistered legacy language file and the ADR, and skips what is missing on disk', async () => {
    const catalog = await projectCatalog({ id: 'p2', name: 'P2', root: await makeSample('config-defects') });
    assert.equal(catalog.error, undefined);
    assert.deepEqual(catalog.features.map(item => item.id), ['.scratch/borrow-limit']);
    assert.deepEqual(
      Object.fromEntries(catalog.other.map(item => [item.path, item.name])),
      { 'CONTEXT.md': '领域上下文' },
    );
    assert.deepEqual(catalog.adrs.map(item => item.path), ['docs/adr/0001-borrow-limit-by-level.md']);
    // No task board file on disk: the scan record carries no task board field at all.
    assert.equal('taskBoard' in catalog, false);
    assert.equal('progressFiles' in catalog, false);
  });

  it('full: attaches a config check report that is normal across the four aspects', async () => {
    const catalog = await projectCatalog({ id: 'p1', name: 'P1', root: await makeSample('full') });
    const report = catalog.configCheck;

    assert.deepEqual(report.groups.map(group => [group.id, group.label]), [
      ['tracker', '任务跟踪'],
      ['triage', '状态词'],
      ['domain', '领域文档'],
      ['override', '工作台侧覆盖'],
    ]);
    const items = report.groups.flatMap(group => group.items);
    assert.ok(items.length > 0, 'every aspect lists its results');
    assert.ok(items.every(item => item.level === 'ok'), 'every check result is normal');
    assert.deepEqual(report.summary, { ok: items.length, info: 0, error: 0 });
    assert.deepEqual(report.configFiles, [
      'docs/agents/issue-tracker.md',
      'docs/agents/triage-labels.md',
      'docs/agents/domain.md',
    ]);
    // Related files only name files that exist, so each one can be opened.
    for (const item of items) {
      for (const file of item.files) await fs.access(path.join(catalog.root, file));
    }
  });

  it('config-defects: reports the missing role as the only error and the file, directory and entry-rule gaps as hints', async () => {
    const catalog = await projectCatalog({ id: 'p2', name: 'P2', root: await makeSample('config-defects') });
    const report = catalog.configCheck;
    const itemsOf = id => report.groups.find(group => group.id === id).items;

    // Aspect, level and related files of every result, in report order.
    assert.deepEqual(report.groups.flatMap(group => group.items.map(entry => [group.id, entry.level, entry.files])), [
      ['tracker', 'ok', ['docs/agents/issue-tracker.md']],
      ['tracker', 'info', ['docs/agents/issue-tracker.md']],
      ['triage', 'ok', ['docs/agents/triage-labels.md']],
      ['triage', 'error', ['docs/agents/triage-labels.md']],
      ['domain', 'ok', ['docs/agents/domain.md']],
      // A language file the config mentions but that was never created only leaves the scan reading less.
      ['domain', 'info', ['docs/agents/domain.md']],
      ['domain', 'ok', ['docs/agents/domain.md']],
      ['domain', 'info', ['CONTEXT.md', 'docs/agents/domain.md']],
      ['override', 'ok', []],
      ['override', 'info', ['AGENTS.md', 'CLAUDE.md']],
    ]);
    // Each message names what is wrong.
    for (const [message, pattern] of [
      [itemsOf('tracker')[1].message, /声明的跟踪目录不存在：`docs\/plan`/],
      [itemsOf('triage')[1].message, /未覆盖「待信息」角色/],
      [itemsOf('domain')[3].message, /未登记其职责：`CONTEXT\.md`/],
      [itemsOf('override')[1].message, /没有「Agent skills」段/],
    ]) assert.match(message, pattern);
    assert.equal(
      itemsOf('domain')[1].message,
      '领域文档配置提到但不存在的语言文件：`GLOSSARY.md`（语言文件在首次形成有效内容时创建；若已改名或移动，请更新配置）',
    );
    assert.deepEqual([report.summary.error, report.summary.info], [1, 4]);
    assert.equal(report.summary.ok, report.groups.flatMap(group => group.items).length - 5);
    assert.deepEqual(report.configFiles, [
      'docs/agents/issue-tracker.md',
      'docs/agents/triage-labels.md',
      'docs/agents/domain.md',
    ]);
  });

  it('flags manually registered tracker roots as a hint under the workbench override aspect', async () => {
    const catalog = await projectCatalog({
      id: 'p1',
      name: 'P1',
      root: await makeSample('full'),
      trackerRoots: ['.scratch/overdue-reminder'],
    });
    const report = catalog.configCheck;
    const override = report.groups.find(group => group.id === 'override').items;

    assert.deepEqual(override.map(entry => entry.level), ['info', 'ok']);
    assert.match(override[0].message, /手动指定了跟踪目录：`\.scratch\/overdue-reminder`.*不参与扫描/);
    assert.deepEqual(override[0].files, ['docs/agents/issue-tracker.md']);
    assert.deepEqual([report.summary.error, report.summary.info], [0, 1]);
    assert.ok(
      report.groups.filter(group => group.id !== 'override').every(group => group.items.every(entry => entry.level === 'ok')),
      'the other aspects stay normal',
    );
  });

  it('unrecognized: reads the milestone-only task board and the prose language file as plain documents', async () => {
    const catalog = await projectCatalog({ id: 'p3', name: 'P3', root: await makeSample('unrecognized') });
    assert.equal(catalog.error, undefined);
    assert.deepEqual(catalog.features, []);
    assert.deepEqual(catalog.adrs, []);
    assert.deepEqual(catalog.inbox, []);
    assert.deepEqual(catalog.bugs, []);
    assert.deepEqual(
      Object.fromEntries(catalog.other.map(item => [item.path, item.name])),
      { 'GLOSSARY.md': '通用语言表', '.agentic-dev/tasks/_taskboard.md': '任务面板' },
    );
    // The board file exists, but its milestone table is not a task table.
    assert.deepEqual(catalog.taskBoard, { path: '.agentic-dev/tasks/_taskboard.md', recognized: false, rows: [] });
    // No progress file under the tasks directory: the census field stays absent.
    assert.equal('progressFiles' in catalog, false);
  });
});

describe('real-format sample project self-checks', () => {
  it('full: keeps the unboarded progress file and the link-less board row on unrelated tasks', async () => {
    const root = await makeSample('full');
    const board = await readSampleFile(root, '.agentic-dev/tasks/_taskboard.md');
    const unboardedTask = '支持读者证挂失';
    const linkLessTask = '导出逾期名单报表';

    // A progress file whose task has no board row at all: its name never shows up in the board.
    const unboarded = await readSampleFile(root, '.agentic-dev/tasks/card-loss/progress.md');
    assert.ok(unboarded.includes(unboardedTask));
    assert.equal(board.includes(unboardedTask), false);

    // A board row without any link, with no progress file of the same name.
    const row = board.split('\n').find(line => line.includes(`| ${linkLessTask} |`));
    assert.ok(row);
    assert.equal(row.includes('[[') || row.includes(']('), false);
    const taskDirs = await fs.readdir(path.join(root, '.agentic-dev/tasks'), { withFileTypes: true });
    for (const entry of taskDirs.filter(item => item.isDirectory())) {
      const progress = await readSampleFile(root, `.agentic-dev/tasks/${entry.name}/progress.md`);
      assert.equal(progress.includes(linkLessTask), false, entry.name);
    }
  });
});
