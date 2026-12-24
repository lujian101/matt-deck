import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Real-format sample projects shared by tests. Each sample is a document tree
// written in the layouts recorded by the inventory of the
// remaining-capability-nodes spec (tracker configs, tickets, specs, task
// boards, progress files, language files). Samples are materialized in the
// temp directory instead of stored in the repo, where the workbench would
// scan them as project documents.

/**
 * Materialize one named real-format sample project under the system temp
 * directory and return its canonical root path. Every call creates a fresh
 * directory; the caller removes the returned path when the test finishes.
 */
export async function createSampleProject(name) {
  const files = sampleTrees[name];
  if (!files) throw new Error(`未定义的样例项目名称：${name}（可用：${Object.keys(sampleTrees).join('、')}）`);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `matt-deck-sample-${name}-`));
  try {
    await writeTree(root, files);
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true });
    throw error;
  }
  return fs.realpath(root);
}

async function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf8');
  }
}

// full: tracker config declaring the `.scratch` root and a triage table with all five roles
const fullConfigs = {
  'docs/agents/issue-tracker.md': `# 项目任务跟踪配置

默认使用本地 Markdown，不依赖 GitHub、全局技能或外部账户。

- 规格：\`.scratch/<feature>/spec.md\`。
- 票据：\`.scratch/<feature>/issues/<NN>-<slug>.md\`；一个文件一票。
- 状态角色：\`needs-triage\`（待分流）、\`needs-info\`（待信息）、\`ready-for-agent\`（可实施）、\`ready-for-human\`（待人工处理）、\`wontfix\`（不受理），详见 [状态词配置](triage-labels.md)。
`,
  'docs/agents/triage-labels.md': `# 任务分流状态词

| 角色 | 本地字段值 | 含义 |
|---|---|---|
| 待分流 | open | 尚未决定去向 |
| 待信息 | blocked-info | 缺少明确问题或验收条件 |
| 可实施 | ready | 范围已接受且可由 Agent 实施 |
| 待人工 | ready-human | 等待负责人作决定或执行人工步骤 |
| 不受理 | wontfix | 写明理由，必要时链接 \`.out-of-scope/\` 记录 |
`,
};

// Exploration ticket header: status, optional type, blockers and one line of intent.
function explorationTicket({ id, title, status, type, blockedBy = '无', intent }) {
  return [
    `# ${id} — ${title}`,
    '',
    `**Status:** ${status}`,
    ...(type ? [`**Type:** ${type}`] : []),
    `**Blocked by:** ${blockedBy}`,
    '',
    intent,
    '',
  ].join('\n');
}

// full: one exploration map with six tickets (four standard types, one custom type, one without a type)
const fullExploration = {
  '.scratch/overdue-reminder/map.md': `# 摸清逾期提醒的触发时机

## 目标

确定逾期提醒的触发时机、渠道与文案，使上线逾期提醒可以直接拆票。

## 当前唯一下一步

完成提醒渠道的推敲，确定首发渠道。

## 决策索引

- 提醒只针对已逾期馆藏，不做到期前提醒。
- 首发渠道不超过两个。

## 尚未明确

- 短信通道的配额与到达率。
- 读者是否可以关闭提醒。
`,
  '.scratch/overdue-reminder/issues/01-research-reminder-timing.md': explorationTicket({
    id: '01',
    title: '调研逾期提醒的触发时机',
    status: 'ready',
    type: 'research',
    intent: '查清同类产品在到期前几日发送提醒，以及读者关闭提醒的比例。',
  }),
  '.scratch/overdue-reminder/issues/02-prototype-reminder-copy.md': explorationTicket({
    id: '02',
    title: '搭建提醒文案的交互原型',
    status: 'claimed',
    type: 'prototype',
    intent: '做出一条提醒的站内消息与短信文案原型。',
  }),
  '.scratch/overdue-reminder/issues/03-grilling-reminder-channels.md': explorationTicket({
    id: '03',
    title: '推敲提醒渠道的取舍',
    status: 'ready',
    type: 'grilling',
    blockedBy: '搭建提醒文案的交互原型（02）',
    intent: '逐条质询站内消息、短信与邮件三个渠道的取舍理由。',
  }),
  '.scratch/overdue-reminder/issues/04-task-reminder-permission.md': explorationTicket({
    id: '04',
    title: '申请提醒服务的发送权限',
    status: 'resolved',
    type: 'task',
    intent: '向平台申请提醒服务的模板消息发送权限。',
  }),
  '.scratch/overdue-reminder/issues/05-implementation-reminder-sdk.md': explorationTicket({
    id: '05',
    title: '接入提醒服务的开发工具包',
    status: 'ready-human',
    type: 'implementation',
    intent: '把提醒服务的开发工具包接入项目依赖。',
  }),
  '.scratch/overdue-reminder/issues/06-untyped-reminder-history.md': explorationTicket({
    id: '06',
    title: '梳理历史提醒记录的查询入口',
    status: 'open',
    intent: '列出读者与管理员各自需要的历史提醒查询入口。',
  }),
};

// full: three specs (complete template, missing test decisions and out of scope, not sectioned)
const fullSpecs = {
  '.scratch/reservation/spec.md': `# 支持图书预约

**Status:** accepted

## 问题陈述

馆藏全部借出时，读者只能反复查询可借状态，无法在归还后第一时间借到。

## 解决方案

读者可以对已借出的馆藏发起预约，馆藏归还后为首位预约读者保留一个保留期。

## 用户故事

1. 作为读者，需要对已借出的馆藏发起预约，以便在归还后第一时间借到。
2. 作为读者，需要查看自己的排队位次，以便决定继续等待或另选馆藏。
3. 作为图书管理员，需要取消长期未取的预约，以便释放保留中的馆藏。

## 实施决策

- 预约队列按发起时间排序，不区分读者等级。
- 保留期为一个闭馆日，超时自动取消并通知下一位。

## 测试决策

- 单元测试覆盖排队、取消与超时释放三条路径。
- 浏览器回归覆盖预约按钮在宽屏与窄屏下的显示。

## 范围之外

- 预约费用与违约金。
- 跨馆预约。
`,
  '.scratch/renewal/spec.md': `# 支持到期前续借

**Status:** accepted

## 问题陈述

读者到期前需要到馆或电话办理续借，高峰期经常错过续借窗口。

## 解决方案

读者在到期前可以在详情页直接续借一次，续借期限与原借阅期限相同。

## 用户故事

1. 作为读者，需要在到期前自助续借一次，以便不必到馆办理。
2. 作为图书管理员，需要看到续借次数，以便核对超限续借。

## 实施决策

- 每笔借阅只能续借一次。
- 已被预约的馆藏不允许续借。
`,
  '.scratch/return-date/spec.md': `# 归还日期按闭馆时间顺延

**Status:** accepted

应还日期落在闭馆日时，系统当前仍按开馆日计算逾期，读者在开馆首日即被计逾期。改为应还日期顺延到下一个开馆日的闭馆时间。

涉及流通模块的应还日期计算与逾期判定两处，续借与预约的期限计算不受影响。
`,
};

// full: domain config registering the three language files and the ADR directory
const fullDomainConfig = {
  'docs/agents/domain.md': `# 项目领域文档配置

\`GLOSSARY.md\` 是通用语言表，记录词义、别名与歧义。沿用的历史命名文件 \`CONTEXT.md\` 与 \`UBIQUITOUS_LANGUAGE.md\` 同样登记为通用语言表：前者按多行记录词条，后者以表格维护词条。

架构决策放在 \`docs/adr/\`。涉及难逆架构决定时读取对应 ADR。
`,
  'docs/adr/0001-reminder-channels.md': `# 提醒渠道由通知模块统一分发

逾期提醒最初由流通模块直接调用短信接口，续借与预约提醒接入时出现三处重复的发送逻辑与各自的重试策略。决定：提醒一律交给通知模块统一分发，业务模块只提交提醒事件。

## Considered Options

- 各业务模块自行调用渠道接口（否决：发送逻辑与重试策略重复三处）。
- 只保留站内消息（否决：读者离线时收不到逾期提醒）。

## Consequences

- 流通、续借与预约模块只依赖提醒事件，不再接触渠道接口。
- 新增渠道只改通知模块，业务模块不动。
`,
};

// full: three language files, one per layout (single-line, multi-line with avoid-alias lines, table);
// H2/H3 headings inside them are term categories, while the table file also holds a non-term table
const fullLanguageFiles = {
  'GLOSSARY.md': `# 通用语言表

**馆藏**：可供借阅或预约的实体或数字资源。

**借阅**：读者把馆藏带离馆并在到期前归还的行为。

**预约**：馆藏暂不可借时，读者排队等位的行为。

**续借**：在到期前延长一次借阅期限的行为。

**逾期**：超过应还日期仍未归还的状态。
`,
  'CONTEXT.md': `# 领域上下文

## Language

### 流通

**馆藏**

可供借阅或预约的实体或数字资源。

_Avoid_: 藏书、书目

**借阅**

读者把馆藏带离馆并在到期前归还的行为。

**续借**

在到期前延长一次借阅期限的行为。

_Avoid_: 延期

### 逾期

**逾期**

超过应还日期仍未归还的状态。

_Avoid_: 超期、过期

**保留期**

预约的馆藏归还后，为首位预约读者保留的时长。
`,
  'UBIQUITOUS_LANGUAGE.md': `# 通用语言

## 流通

| 术语 | 定义 | 避免使用 |
|---|---|---|
| 馆藏 | 可供借阅或预约的实体或数字资源。 | 藏书、书目 |
| 预约 | 馆藏暂不可借时，读者排队等位的行为。 | 排队、占位 |
| 保留期 | 预约的馆藏归还后，为首位预约读者保留的时长。 | 锁定 |

## 逾期

| 术语 | 定义 | 避免使用 |
|---|---|---|
| 逾期 | 超过应还日期仍未归还的状态。 | 超期、过期 |

## 修订记录

| 版本 | 日期 | 说明 |
|---|---|---|
| 1 | 2026-11-10 | 首次整理流通术语 |
`,
};

// Inbox record: optional metadata block, title, then the request.
const fullInbox = {
  '.agentic-dev/inbox/2026-11-18-offline-reservation.md': `---
title: 支持离线登记预约
created: 2026-11-18
updated: 2026-11-18
type: inbox
tags: [需求, 预约]
tier: 1
status: open
---

# 支持离线登记预约

登记人：流通组，2026-11-18。

分馆网络中断时，柜员无法为读者登记预约，恢复后补录又容易重复。

## 验收条件（草案）

- 网络中断期间可以登记预约，恢复后自动同步且不产生重复。
`,
  '.agentic-dev/inbox/2026-11-25-export-overdue-report.md': `# 导出逾期名单报表

流通组每天要把逾期名单抄进表格，希望一键导出最近三十天的逾期记录。
`,
};

// Bug record in the project's bug format; the status line sits in the body under 元信息.
function bugRecord({ number, title, status, date, report }) {
  return `---
title: ${title}
created: ${date}
updated: ${date}
type: bug
tags: [circulation]
tier: 1
status: ${status}
module: circulation
lifecycle: current
aliases: []
---

# ${title}

## 元信息

- 编号：BUG-2026-11-${number}
- 状态：${status}

## 报告

${report}
`;
}

// full: bugs across the lifecycle open -> investigating -> fixing -> fixed
const fullBugs = Object.fromEntries([
  { number: '001', title: '预约列表出现重复行', status: 'open', date: '2026-11-12', report: '并发提交两次预约请求后，预约列表出现两行相同的预约。' },
  { number: '002', title: '归还日期偏移一天', status: 'investigating', date: '2026-11-14', report: '应还日期显示为次日，逾期判定却按当日计算。' },
  { number: '003', title: '逾期提醒重复发送', status: 'fixing', date: '2026-11-21', report: '同一笔逾期借阅在一天内收到三条相同的提醒。' },
  { number: '004', title: '借阅记录导出乱码', status: 'fixed', date: '2026-11-19', report: '导出的借阅记录用表格软件打开后中文显示为乱码。' },
].map(bug => [`.agentic-dev/bugs/BUG-2026-11-${bug.number}-${bug.title}.md`, bugRecord(bug)]));

// full: task board with a status legend (not a task table) and seven task rows covering every link and
// status variant; rows without links have no progress file of their own
const fullTaskBoard = {
  '.agentic-dev/tasks/_taskboard.md': `---
title: 任务面板
created: 2026-11-10
updated: 2026-11-28
type: task_plan
tags: [meta]
tier: 0
status: active
module: meta
lifecycle: current
---

# 任务面板

> 状态：🔴待开始 / 🟡开发中 / 🟠暂停 / 🟢已完成(验证通过) / ⚫已取消
> 「开发中」注明下一步，等待验收时注明验证动作及负责人。每项工作链接到对应进度。
> 最后状态核对：2026-11-28

| 状态 | 含义 |
|------|------|
| 🔴 | 待开始 |
| 🟡 | 开发中 |
| 🟠 | 暂停 |
| 🟢 | 已完成（验证通过） |
| ⚫ | 已取消 |

| 任务 | 模块 | 状态 | 最后更新 |
|------|------|------|---------|
| **[[tasks/reservation/progress\\|支持图书预约]]** | circulation | 🔴待开始 | 2026-11-28 |
| [[renewal/progress|支持到期前续借]] | circulation | 🟡开发中（下一步：补齐续借次数校验） | 2026-11-27 |
| **上线逾期提醒**（短信渠道） | notification | 🟠暂停（[[tasks/overdue-reminder/progress\\|进度]]；等待短信通道配额确认） | 2026-11-26 |
| [归还日期按闭馆时间顺延](return-date/progress.md) | circulation | 🟢已完成（规格验收通过） | 2026-11-20 |
| 导出逾期名单报表 | report | 🟡待验收（待流通组现场确认） | 2026-11-17 |
| 借阅记录检索提速 | search | 排期中 | 2026-11-15 |
| 对账脚本接入定时任务（待运维确认） | ops | ⚫已取消 | 2026-11-12 |
`,
};

// Progress file: the project's metadata block and title, then the given body style.
function progressFile({ title, tags, module, updated, body }) {
  return `---
title: ${title}
created: 2026-11-12
updated: ${updated}
type: task_plan
tags: [${tags}]
tier: 1
status: active
module: ${module}
lifecycle: current
---

# ${title}

${body}`;
}

// full: five progress files in three body styles (list-item fields, H2 sections, free paragraphs);
// only `reservation` carries a 下一步 label. Four are linked from the task board; `card-loss` is not,
// and its task has no board row at all. The link-less board row 导出逾期名单报表 is a different task
// and has no progress file, which is the common case in registered projects.
const fullProgressFiles = {
  '.agentic-dev/tasks/reservation/progress.md': progressFile({
    title: '支持图书预约进度',
    tags: 'meta, reservation',
    module: 'circulation',
    updated: '2026-11-28',
    body: `- **当前阶段**：待拆票——规格已接受，实施票尚未发布
- **下一步**：按规格拆分实施票并核对前置依赖
`,
  }),
  '.agentic-dev/tasks/renewal/progress.md': progressFile({
    title: '支持到期前续借进度',
    tags: 'meta, renewal',
    module: 'circulation',
    updated: '2026-11-27',
    body: `## 当前阶段

开发中——续借接口与详情页入口已实现，续借次数校验未完成。

## 已完成

- 续借接口。
- 详情页续借入口。

## 卡点

已被预约的馆藏不允许续借，预约模块尚未提供查询接口。
`,
  }),
  '.agentic-dev/tasks/overdue-reminder/progress.md': progressFile({
    title: '上线逾期提醒进度',
    tags: 'meta, overdue-reminder',
    module: 'notification',
    updated: '2026-11-26',
    body: `提醒服务的发送权限已获批，交互原型在走查中。短信通道的配额尚未确认，上线时间待定。

后续工作视配额确认结果安排。
`,
  }),
  '.agentic-dev/tasks/return-date/progress.md': progressFile({
    title: '归还日期按闭馆时间顺延进度',
    tags: 'meta, return-date',
    module: 'circulation',
    updated: '2026-11-20',
    body: `- **当前阶段**：已交付——应还日期顺延规则已上线并通过回归
- **验证摘要**：闭馆日前后各三个用例通过
`,
  }),
  '.agentic-dev/tasks/card-loss/progress.md': progressFile({
    title: '支持读者证挂失进度',
    tags: 'meta, card-loss',
    module: 'circulation',
    updated: '2026-11-15',
    body: `## 当前阶段

待拆票——需求已受理，规格尚未撰写。

## 已完成

- 挂失流程的现场走访记录。
`,
  }),
};

// full: knowledge documents and deep logs, each directory holding one file with metadata and one without
const fullKnowledgeAndLogs = {
  '.agentic-dev/knowledge/2026-11-16-闭馆日顺延规则核对要点.md': `---
title: 闭馆日顺延规则核对要点
created: 2026-11-16
updated: 2026-11-16
type: knowledge
tags: [circulation, testing]
tier: 2
status: active
sources: [internal]
confidence: high
module: circulation
lifecycle: current
aliases: [闭馆日顺延, 应还日期偏移]
---

# 闭馆日顺延规则核对要点

核对应还日期时，先确认当天是否闭馆，再比较时刻。闭馆日的应还日期顺延到下一个开馆日的闭馆时间，中间不计算逾期。
`,
  '.agentic-dev/knowledge/2026-11-19-预约队列去重经验.md': `# 预约队列去重经验

预约请求携带客户端生成的去重键，服务端以去重键做唯一索引，重复提交返回已有预约而不是新建一行。
`,
  '.agentic-dev/logs/2026-11-21-提醒渠道调研.md': `---
title: 提醒渠道调研
created: 2026-11-21
updated: 2026-11-21
type: research
tags: [notification, research]
tier: 2
status: active
sources: [internal]
confidence: medium
module: notification
lifecycle: current
aliases: [提醒渠道对比]
---

# 提醒渠道调研

对比站内消息、短信与邮件三类渠道的到达率与成本。站内消息的到达率依赖读者登录频率，短信的到达率最高但按条计费。
`,
  '.agentic-dev/logs/2026-11-22-对账脚本试跑记录.md': `# 对账脚本试跑记录

对账脚本在三千条借阅记录上试跑，耗时四十秒，发现两条归还时间为空的记录。
`,
};

const fullEntryRule = `# 示例借阅系统规范

## 项目概览

示例项目采用本地 Markdown 记录规格、票据与任务进度，配置登记在 \`docs/agents/\` 下。

## Agent skills

项目内登记的技能：

- **sample-lint**（file: .agents/skills/sample-lint/SKILL.md）：提交前检查票据格式。
`;

// full: entry rules in both files, with the Agent skills section present
const fullEntryRules = {
  'AGENTS.md': fullEntryRule,
  'CLAUDE.md': fullEntryRule,
};

// Implementation ticket header in the tracker's format: category, intent, blockers and status.
function implementationTicket({ id, title, what, status, blockedBy = '无' }) {
  return `# ${id} — ${title}

**Category:** enhancement

**What to build:** ${what}

**Blocked by:** ${blockedBy}

**Status:** ${status}
`;
}

// config-defects: tracker config also declares `docs/plan`, which does not exist on disk
const defectConfigs = {
  'docs/agents/issue-tracker.md': `# 项目任务跟踪配置

默认使用本地 Markdown，不依赖 GitHub、全局技能或外部账户。

- 规格：\`.scratch/<feature>/spec.md\`。
- 票据：\`.scratch/<feature>/issues/<NN>-<slug>.md\`；一个文件一票。
- 里程碑规格：\`docs/plan/<effort>/spec.md\` 与 \`docs/plan/<effort>/issues/\`。
- 状态角色详见 [状态词配置](triage-labels.md)。
`,
  // The 待信息 role has no row, so its local status word is never mapped.
  'docs/agents/triage-labels.md': `# 任务分流状态词

| 角色 | 本地字段值 | 含义 |
|---|---|---|
| 待分流 | open | 尚未决定去向 |
| 可实施 | ready | 范围已接受且可由 Agent 实施 |
| 待人工 | ready-human | 等待负责人作决定或执行人工步骤 |
| 不受理 | wontfix | 写明理由，必要时链接 \`.out-of-scope/\` 记录 |
`,
  // Registers the default `GLOSSARY.md`, which was never created; the legacy `CONTEXT.md` is not registered.
  'docs/agents/domain.md': `# 项目领域文档配置

新项目默认一个 \`GLOSSARY.md\`（通用语言表），文件在首次形成有效内容时创建，不预填空模型。架构决策放在 \`docs/adr/\`。
`,
};

// config-defects: one feature whose tickets use local status words from the table
const defectFeature = {
  '.scratch/borrow-limit/spec.md': `# 按读者等级设置借阅上限

**Status:** accepted

## 问题陈述

所有读者共用同一个借阅上限，高频读者经常不够借。

## 解决方案

按读者等级设置借阅上限，等级来自读者档案。
`,
  '.scratch/borrow-limit/issues/01-confirm-limit-basis.md': implementationTicket({
    id: '01',
    title: '核对借阅上限的计算口径',
    what: '借阅上限按在借册数还是按预约数计算，需要向流通组确认。',
    status: 'blocked-info',
  }),
  '.scratch/borrow-limit/issues/02-add-limit-config-entry.md': implementationTicket({
    id: '02',
    title: '补齐借阅上限的配置入口',
    what: '在读者等级配置页增加借阅上限字段。',
    status: 'ready',
  }),
  '.scratch/borrow-limit/issues/03-confirm-overlimit-copy.md': implementationTicket({
    id: '03',
    title: '确认超限时的提示文案',
    what: '由流通组确认借阅超限时的提示文案。',
    status: 'ready-human',
  }),
  '.scratch/borrow-limit/issues/04-record-limit-acceptance.md': implementationTicket({
    id: '04',
    title: '登记借阅上限的验收条件',
    what: '补齐借阅上限规格的验收条件。',
    status: 'open',
  }),
};

// config-defects: the legacy-named language file exists but has no registered responsibility, plus one ADR
const defectDomainDocs = {
  'CONTEXT.md': `# 领域上下文

**借阅上限**：读者同时在借的馆藏数量上限。

**读者等级**：读者档案中决定借阅上限的分级。
`,
  'docs/adr/0001-borrow-limit-by-level.md': `# 借阅上限按读者等级配置

借阅上限最初写死为常量，调整上限需要发版。决定：借阅上限按读者等级配置，由读者档案决定等级。

## Considered Options

- 保持常量（否决：每次调整都要发版）。
- 按读者逐个配置（否决：配置量过大）。

## Consequences

- 调整上限只改读者等级配置，不发版。
- 新增等级需要同步配置上限。
`,
};

// config-defects: entry rules in both files, without the Agent skills section
const defectEntryRule = `# 示例借阅系统规范

## 项目概览

示例项目采用本地 Markdown 记录规格、票据与任务进度，配置登记在 \`docs/agents/\` 下。
`;

const defectEntryRules = {
  'AGENTS.md': defectEntryRule,
  'CLAUDE.md': defectEntryRule,
};

// unrecognized: a milestone table instead of a task table, and a glossary written as prose
const unrecognizedTree = {
  '.agentic-dev/tasks/_taskboard.md': `---
title: 任务面板
created: 2026-11-10
updated: 2026-11-24
type: task_plan
tags: [meta]
tier: 0
status: active
module: meta
lifecycle: current
---

# 任务面板

| 里程碑 | 主题 | 状态 | 权威位置 |
|--------|------|------|----------|
| M1 | 借阅流程可用 | 进行中 | specs/borrow.md |
| M2 | 逾期提醒上线 | 规划中 | specs/reminder.md |
`,
  'GLOSSARY.md': `# 通用语言表

借阅指读者把馆藏带离馆并在到期前归还的行为；馆藏指可供借阅或预约的实体或数字资源。

逾期指超过应还日期仍未归还的状态，逾期后不再允许续借与预约。
`,
};

const sampleTrees = {
  full: {
    ...fullConfigs,
    ...fullDomainConfig,
    ...fullExploration,
    ...fullSpecs,
    ...fullInbox,
    ...fullBugs,
    ...fullLanguageFiles,
    ...fullTaskBoard,
    ...fullProgressFiles,
    ...fullKnowledgeAndLogs,
    ...fullEntryRules,
  },
  'config-defects': {
    ...defectConfigs,
    ...defectFeature,
    ...defectDomainDocs,
    ...defectEntryRules,
  },
  unrecognized: unrecognizedTree,
};
