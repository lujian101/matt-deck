import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getLocale, normalizeLocale, t } from './public/i18n.mjs';

export const DEMO_PROJECT_NAME = '示例项目';
const DEMO_PROJECT_DIR_NAME = 'demo-project';
const BROWSER_DEMO_DIR_NAME = 'matt-deck-demo-project';
const DEMO_MANIFEST_FILE = '.matt-deck-demo.json';

export function demoProjectName(locale = getLocale()) {
  return t('demo.projectName', undefined, normalizeLocale(locale) || getLocale());
}

/**
 * Directory where the built-in demo project lives. The desktop main process
 * passes its app data directory explicitly; browser mode, whose config sits in
 * the repository root, falls back to the system temp directory instead of
 * writing demo files into the checkout.
 */
export function demoProjectDir({ demoRoot } = {}) {
  const override = typeof demoRoot === 'string' ? demoRoot.trim() : '';
  if (override) return path.resolve(override);
  return path.join(os.tmpdir(), BROWSER_DEMO_DIR_NAME);
}

function chineseDemoFiles() {
  return {
    'AGENTS.md': `# 示例阅读项目

## 项目概览

这是一个由 Matt 工作台内置生成并登记的只读示例项目，用来展示规格、探索地图、实施票、关键决策、通用语言表、收件箱与缺陷以及任务进度如何组织。所有页面均由工作台读取本目录的 Markdown 文件生成。

## Agent skills

示例项目不附带项目内技能，文档约定登记在 \`docs/agents/\` 下。
`,
    'docs/agents/issue-tracker.md': `# 项目任务跟踪配置

本示例项目使用本地 Markdown 记录规格与实施票，不依赖外部服务或账户。

- 规格：\`.scratch/<feature>/spec.md\`。
- 探索地图：\`.scratch/<feature>/map.md\`。
- 实施票与探索票：\`.scratch/<feature>/issues/<NN>-<slug>.md\`，一个文件一票。
- 状态角色：\`needs-triage\`（待分流）、\`needs-info\`（待信息）、\`ready-for-agent\`（可实施）、\`ready-for-human\`（待人工处理）、\`wontfix\`（不受理），详见 [状态词配置](triage-labels.md)。
`,
    'docs/agents/triage-labels.md': `# 任务分流状态词

| 角色 | 本地字段值 | 含义 |
|---|---|---|
| 待分流 | needs-triage | 尚未决定去向 |
| 待信息 | needs-info | 缺少明确问题或验收条件 |
| 可实施 | ready-for-agent | 范围已接受且可由 Agent 实施 |
| 待人工 | ready-for-human | 等待负责人作决定或执行人工步骤 |
| 不受理 | wontfix | 不受理并写明理由 |
`,
    'docs/agents/domain.md': `# 项目领域文档配置

\`GLOSSARY.md\` 是通用语言表，记录词义、别名与歧义。架构决策放在 \`docs/adr/\`，涉及难逆取舍时先读对应记录。
`,
    '.scratch/reading-list/spec.md': `# 支持个人阅读清单

**Status:** accepted

## 问题陈述

读者在多个设备之间记录想读的书目，条目分散在纸笔和聊天记录里，难以判断哪些书已经读完、哪些还在排队。

## 解决方案

在应用内提供个人阅读清单：读者可以添加书目、标记阅读状态，并按状态筛选和导出当前清单。

## 用户故事

1. 作为读者，需要把想读的书目加入清单并填写书名与作者，以便统一管理阅读计划。
2. 作为读者，需要把书目标记为在读或已读完，以便一眼看出阅读进度。
3. 作为读者，需要按状态筛选并导出阅读清单，以便在换设备后继续使用。

## 实施决策

- 阅读状态只保留「想读」「在读」「读完」三种，避免自定义状态带来筛选歧义。
- 导出格式使用纯文本 Markdown 表格，首版不引入电子表格依赖。

## 测试决策

- 单元测试覆盖清单条目的新增、状态变更与筛选。
- 浏览器回归覆盖清单页签在宽屏与窄屏下的呈现。

## 范围之外

- 多读者共享书单与借阅记录。
- 第三方图书元数据自动补全。
`,
    '.scratch/reading-list/issues/01-build-reading-item-model.md': `# 建立阅读清单条目模型

**Category:** enhancement

**What to build:** 定义阅读清单条目的字段、三种阅读状态与本地存储格式，为列表与导出提供统一的数据结构。

**Blocked by:** 无

**Status:** resolved

## 验收标准

- [x] 条目包含书名、作者、状态与添加时间四个字段。
- [x] 三种阅读状态在模型层可校验。
- [x] 本地存储读写往返保持字段完整。
`,
    '.scratch/reading-list/issues/02-render-reading-list.md': `# 实现阅读清单列表

**Category:** enhancement

**What to build:** 根据条目模型渲染阅读清单列表，支持按阅读状态筛选并显示每本书的当前进度。

**Blocked by:** 建立阅读清单条目模型（01）

**Status:** ready-for-agent

## 验收标准

- [ ] 列表按添加时间倒序显示全部书目。
- [ ] 可以按「想读」「在读」「读完」筛选。
- [ ] 状态切换后列表立即更新。
`,
    '.scratch/reading-list/issues/03-export-reading-list.md': `# 导出阅读清单为 Markdown

**Category:** enhancement

**What to build:** 将当前阅读清单导出为 Markdown 表格，按状态分组并保留书名、作者与添加时间，供读者保存或迁移。

**Blocked by:** 建立阅读清单条目模型（01）

**Status:** awaiting-human-acceptance

## 验收标准

- [x] 导出内容包含清单中的全部条目。
- [x] 表头固定为书名、作者、状态与添加时间。
- [x] 空清单导出为空表格并给出说明。

## 待人工验收

人工验收事项：在桌面版清单页执行一次导出，核对生成文件与页面清单条目一致后登记验收结论。
`,
    '.scratch/reading-list/overlays/sprint-plan.json': JSON.stringify({
      schemaVersion: 1,
      id: 'sprint-plan',
      label: '迭代排期',
      defaultEnabled: true,
      tickets: {
        'issues/02-render-reading-list.md': {
          active: { label: '本周重点', tone: 'info' },
          badges: [
            { label: 'P0', tone: 'danger' },
            { label: '预计 2h', tone: 'neutral' },
          ],
          tooltipLines: ['示例自定义附加层：直接放 JSON 即可展示，无需修改工作台代码'],
          dockSections: [
            {
              title: '迭代排期（自定义附加层样例）',
              kv: [
                { label: '优先级', value: 'P0', tone: 'danger' },
                { label: '预计耗时', value: '2 小时' },
                { label: '目标窗口', value: '本周五前', tone: 'info' },
              ],
              list: ['先验证状态筛选与空清单兜底', '确认窄屏下不出现横向滚动'],
              footnote: '由 .scratch/reading-list/overlays/sprint-plan.json 自动加载',
            },
          ],
        },
        'issues/03-export-reading-list.md': {
          badges: [
            { label: '待现场核对', tone: 'warn' },
          ],
          dockSections: [
            {
              title: '迭代排期（自定义附加层样例）',
              kv: [
                { label: '优先级', value: 'P1', tone: 'warn' },
                { label: '核对人', value: '产品负责人' },
              ],
            },
          ],
        },
      },
    }, null, 2) + '\n',
    '.scratch/library-search/map.md': `# 摸清书目搜索的交互方向

## 目标

确定书目搜索的入口位置、结果排序与空结果提示，使搜索需求可以直接拆票。

## 当前唯一下一步

完成搜索入口的交互原型，确定首页与清单页各自的入口。

## 决策索引

- 搜索范围只覆盖已进入阅读清单的书目。
- 首版只提供按书名与作者的关键词匹配。

## 尚未明确

- 是否需要保存最近搜索记录。
- 搜索结果为空时是否推荐添加新书目。
`,
    '.scratch/library-search/issues/01-research-search-paths.md': `# 调研读者检索书目的常用路径

**Status:** ready-for-agent

**Type:** research

**Blocked by:** 无

记录读者在清单中查找书目时常用的关键词类型与入口位置，形成原型前的基线。
`,
    '.scratch/library-search/issues/02-prototype-search-entry.md': `# 搭建书目搜索入口的交互原型

**Status:** ready-for-agent

**Type:** prototype

**Blocked by:** 无

做出一条覆盖首页与清单页入口的搜索原型，用于走查输入与空结果状态。
`,
    '.scratch/library-search/issues/03-grilling-search-ranking.md': `# 推敲搜索结果的排序规则

**Status:** claimed

**Type:** grilling

**Blocked by:** 搭建书目搜索入口的交互原型（02）

逐条质询按添加时间、书名匹配度与最近阅读时间排序的取舍理由。
`,
    '.scratch/library-search/issues/04-task-local-search-index.md': `# 梳理本地书目索引的构建步骤

**Status:** resolved

**Type:** task

**Blocked by:** 无

列出构建本地书目索引需要的数据来源、更新时机与验证方式。
`,
    'docs/adr/0001-keep-reading-state-local.md': `# 阅读状态保存在本地文件

## 背景

阅读清单需要离线可用，且首版没有账号体系；把状态放进远端数据库会让未登录读者无法记录。

## 决定

阅读状态保存在应用本地数据文件中，每个条目独立序列化，导出时按当前顺序生成 Markdown 表格。

## Considered Options

- 远端账号同步（否决：首版没有账号与登录流程）。
- 浏览器本地存储（否决：更换设备或清理缓存后清单丢失）。

## Consequences

- 不需要登录即可使用完整清单功能。
- 跨设备同步留待后续版本引入。
`,
    'GLOSSARY.md': `# 通用语言表

**书目**：读者希望阅读或已经读完的一本书的记录。

**阅读清单**：按添加时间排列的书目集合。

**阅读状态**：书目在阅读过程中的阶段，取值为想读、在读或读完。

## 导出

**Markdown 表格**：以管道分隔列与行的纯文本表格，便于阅读与手工编辑。

**快照**：某一时刻导出的阅读清单内容，不随后续修改自动更新。

_Avoid_: 备份、存档
`,
    '.agentic-dev/inbox/2026-12-19-reading-streak-idea.md': `# 连续阅读天数提醒想法

**Status:** needs-triage

读者希望看到自己连续记录阅读的天数，尚未确定是否纳入下一版规格。
`,
    '.agentic-dev/bugs/BUG-2026-12-001-search-empty-hint.md': `---
title: 搜索空结果时缺少添加书目的提示
created: 2026-12-18
updated: 2026-12-18
type: bug
tags: [books]
tier: 1
status: open
module: books
lifecycle: current
aliases: []
---

# 搜索空结果时缺少添加书目的提示

## 元信息

- 编号：BUG-2026-12-001
- 状态：open

## 报告

在清单中搜索不存在的书名时，页面只显示空白列表，读者不知道可以直接把该书加入清单。
`,
    '.agentic-dev/knowledge/2026-12-15-local-search-options.md': `---
title: 本地书目检索方案核对要点
created: 2026-12-15
updated: 2026-12-15
type: knowledge
tags: [books, search]
tier: 2
status: active
module: books
lifecycle: current
aliases: [本地搜索, 书目索引]
---

# 本地书目检索方案核对要点

- 清单条目量级在数千条以内时，内存索引即可满足交互延迟要求。
- 关键词匹配优先覆盖书名与作者，避免首版引入重型检索依赖。
`,
    '.agentic-dev/tasks/_taskboard.md': `---
title: 任务面板
created: 2026-12-12
updated: 2026-12-19
type: task_plan
tags: [meta]
tier: 0
status: active
module: meta
lifecycle: current
---

# 任务面板

> 状态：🔴待开始 / 🟡开发中 / 🟠暂停 / 🟢已完成(验证通过) / ⚫已取消
> 「开发中」注明下一步；等待验收时注明验证动作及负责人。
> 最后状态核对：2026-12-19

| 状态 | 含义 |
|------|------|
| 🔴 | 待开始 |
| 🟡 | 开发中 |
| 🟠 | 暂停 |
| 🟢 | 已完成（验证通过） |
| ⚫ | 已取消 |

| 任务 | 模块 | 状态 | 最后更新 |
|------|------|------|---------|
| **[[tasks/reading-list/progress\\|支持个人阅读清单]]** | books | 🟡开发中（下一步：完成阅读清单列表） | 2026-12-19 |
| [[tasks/library-search/progress\\|摸清书目搜索的交互方向]] | discovery | 🟠暂停（等待搜索原型确认） | 2026-12-18 |
`,
    '.agentic-dev/tasks/reading-list/progress.md': `---
title: 支持个人阅读清单进度
created: 2026-12-12
updated: 2026-12-19
type: task_plan
tags: [meta, reading-list]
tier: 1
status: active
module: books
lifecycle: current
---

# 支持个人阅读清单进度

- **当前阶段**：开发中——条目模型已交付，列表视图可开工，导出待人工验收。
- **下一步**：完成阅读清单列表并核对导出结果。
`,
    '.agentic-dev/tasks/library-search/progress.md': `---
title: 摸清书目搜索的交互方向进度
created: 2026-12-14
updated: 2026-12-18
type: task_plan
tags: [meta, library-search]
tier: 1
status: active
module: discovery
lifecycle: current
---

# 摸清书目搜索的交互方向进度

## 当前阶段

调研与原型票已具备可探索条件，等待推敲排序规则。

## 下一步

完成搜索入口的交互原型后再比较排序规则。
`,
  };
}

function englishDemoFiles() {
  return {
    'AGENTS.md': `# Sample Reading Project

## Project overview

This is a read-only sample project generated and registered by Matt Deck to demonstrate how specs, exploration maps, implementation tickets, decisions, a glossary, inbox and bug records, and task progress fit together. Every page is built from the Markdown files in this folder.

## Agent skills

The sample project ships no project-local skills; its documentation conventions are registered under \`docs/agents/\`.
`,
    'docs/agents/issue-tracker.md': `# Project Issue Tracker

This sample project tracks specs and tickets in local Markdown files with no external service or account.

- Specs: \`.scratch/<feature>/spec.md\`.
- Exploration maps: \`.scratch/<feature>/map.md\`.
- Implementation and exploration tickets: \`.scratch/<feature>/issues/<NN>-<slug>.md\`, one file per ticket.
- Status roles: \`needs-triage\`, \`needs-info\`, \`ready-for-agent\`, \`ready-for-human\`, and \`wontfix\`; see [Triage labels](triage-labels.md).
`,
    'docs/agents/triage-labels.md': `# Triage Status Labels

| Role | Local status value | Meaning |
|---|---|---|
| needs-triage | needs-triage | Not yet triaged |
| needs-info | needs-info | Missing a clear problem statement or acceptance criteria |
| ready-for-agent | ready-for-agent | Accepted scope, ready for an agent to implement |
| ready-for-human | ready-for-human | Waiting for a person to decide or perform a manual step |
| wontfix | wontfix | Declined with a recorded reason |
`,
    'docs/agents/domain.md': `# Domain Documentation

\`GLOSSARY.md\` is the ubiquitous language glossary, recording term meanings, aliases, and ambiguities. Architecture decision records live in \`docs/adr/\`; read the relevant record before making hard-to-reverse trade-offs.
`,
    '.scratch/reading-list/spec.md': `# Personal reading list

**Status:** accepted

## Problem Statement

Readers jot down books they want to read across paper notes and chat threads, making it hard to tell what is finished and what is still queued.

## Solution

Provide a personal reading list in the app: readers can add books, mark reading status, and filter and export the current list.

## User Stories

1. As a reader, I can add a book with its title and author so that all my reading plans live in one place.
2. As a reader, I can mark a book as to-read, reading, or finished so that progress is visible at a glance.
3. As a reader, I can filter by status and export the list so that I can keep using it after switching devices.

## Implementation Decisions

- Keep only three statuses (to-read, reading, finished) to avoid custom-status filter ambiguity.
- Export as a plain Markdown table; no spreadsheet dependency in the first version.

## Testing Decisions

- Unit tests cover adding entries, changing status, and filtering.
- Browser regression checks the list view on wide and narrow screens.

## Out of Scope

- Shared lists across multiple readers and lending history.
- Automatic metadata lookup from third-party book APIs.
`,
    '.scratch/reading-list/issues/01-build-reading-item-model.md': `# Build reading list item model

**Category:** enhancement

**What to build:** Define the fields, three reading statuses, and local storage format for reading list entries so list and export share one data structure.

**Blocked by:** None

**Status:** resolved

## Acceptance Criteria

- [x] Each entry has title, author, status, and date added.
- [x] The three reading statuses are validated in the model layer.
- [x] Local storage round-trips preserve every field.
`,
    '.scratch/reading-list/issues/02-render-reading-list.md': `# Build the reading list view

**Category:** enhancement

**What to build:** Render the reading list from the item model, with status filters and per-book progress.

**Blocked by:** Build reading list item model (01)

**Status:** ready-for-agent

## Acceptance Criteria

- [ ] Lists all books newest first.
- [ ] Filters by to-read, reading, and finished.
- [ ] Updates immediately when a book's status changes.
`,
    '.scratch/reading-list/issues/03-export-reading-list.md': `# Export reading list as Markdown

**Category:** enhancement

**What to build:** Export the current reading list as a Markdown table grouped by status, keeping title, author, and date added.

**Blocked by:** Build reading list item model (01)

**Status:** awaiting-human-acceptance

## Acceptance Criteria

- [x] Exported content includes every entry in the list.
- [x] Columns are fixed to title, author, status, and date added.
- [x] An empty list exports an empty table with an explanatory note.

## Human Acceptance Required

Manual check: export once from the desktop reading list view, confirm the generated file matches the on-screen entries, and record the acceptance result.
`,
    '.scratch/reading-list/overlays/sprint-plan.json': JSON.stringify({
      schemaVersion: 1,
      id: 'sprint-plan',
      label: 'Sprint Plan',
      defaultEnabled: true,
      tickets: {
        'issues/02-render-reading-list.md': {
          active: { label: 'This week', tone: 'info' },
          badges: [
            { label: 'P0', tone: 'danger' },
            { label: 'Est. 2h', tone: 'neutral' },
          ],
          tooltipLines: ['Sample declarative overlay JSON — drop in overlays/ with zero code changes'],
          dockSections: [
            {
              title: 'Sprint Plan (Custom Overlay Sample)',
              kv: [
                { label: 'Priority', value: 'P0', tone: 'danger' },
                { label: 'Estimate', value: '2 hours' },
                { label: 'Target', value: 'Before Friday', tone: 'info' },
              ],
              list: ['Verify status filter and empty-state copy', 'Confirm zero horizontal overflow on narrow viewports'],
              footnote: 'Auto-discovered from .scratch/reading-list/overlays/sprint-plan.json',
            },
          ],
        },
        'issues/03-export-reading-list.md': {
          badges: [
            { label: 'Manual check', tone: 'warn' },
          ],
          dockSections: [
            {
              title: 'Sprint Plan (Custom Overlay Sample)',
              kv: [
                { label: 'Priority', value: 'P1', tone: 'warn' },
                { label: 'Reviewer', value: 'Product owner' },
              ],
            },
          ],
        },
      },
    }, null, 2) + '\n',
    '.scratch/library-search/map.md': `# Explore book search interaction directions

## Goal

Decide where book search lives, how results are ordered, and what an empty result says so the search work can be broken into tickets.

## Current focus

Build an interactive prototype of the search entry points for the home page and the reading list.

## Decisions so far

- Search covers only books already in the reading list.
- The first version matches keywords against title and author only.

## Open questions

- Whether to keep recent search history.
- Whether to suggest adding a new book when search returns no results.
`,
    '.scratch/library-search/issues/01-research-search-paths.md': `# Research common book lookup paths

**Status:** ready-for-agent

**Type:** research

**Blocked by:** None

Record the keyword types and entry points readers use to find books in a list, as a baseline before prototyping.
`,
    '.scratch/library-search/issues/02-prototype-search-entry.md': `# Prototype the book search entry

**Status:** ready-for-agent

**Type:** prototype

**Blocked by:** None

Build a search prototype covering home and list entry points to walk through typing and empty-result states.
`,
    '.scratch/library-search/issues/03-grilling-search-ranking.md': `# Grill search result ranking rules

**Status:** claimed

**Type:** grilling

**Blocked by:** Prototype the book search entry (02)

Question the trade-offs between date added, title match strength, and last-read time.
`,
    '.scratch/library-search/issues/04-task-local-search-index.md': `# Map out local book index build steps

**Status:** resolved

**Type:** task

**Blocked by:** None

List the data sources, update triggers, and verification approach for a local book index.
`,
    'docs/adr/0001-keep-reading-state-local.md': `# Keep reading state in local files

## Context

The reading list must work offline, and the first version has no account system; a remote database would block signed-out readers.

## Decision

Store reading state in a local application data file, serialize each entry independently, and render a Markdown table in current order on export.

## Considered Options

- Remote account sync (rejected: no account or sign-in flow in v1).
- Browser local storage (rejected: list is lost when switching devices or clearing cache).

## Consequences

- Full list features work without signing in.
- Cross-device sync is deferred to a later release.
`,
    'GLOSSARY.md': `# Glossary

**Book**: A record of a title a reader wants to read or has finished.

**Reading list**: A collection of books ordered by date added.

**Reading status**: The stage of a book in the reading list: to-read, reading, or finished.

## Export

**Markdown table**: A plain-text table with pipe-separated columns and rows, easy to read and edit by hand.

**Snapshot**: The reading list content exported at a point in time; it does not update automatically afterwards.

_Avoid_: backup, archive
`,
    '.agentic-dev/inbox/2026-12-19-reading-streak-idea.md': `# Idea: reading streak reminder

**Status:** needs-triage

A reader asked to see how many days in a row they have logged reading; not yet decided whether it belongs in the next spec.
`,
    '.agentic-dev/bugs/BUG-2026-12-001-search-empty-hint.md': `---
title: Empty search results lack an add-book hint
created: 2026-12-18
updated: 2026-12-18
type: bug
tags: [books]
tier: 1
status: open
module: books
lifecycle: current
aliases: []
---

# Empty search results lack an add-book hint

## Metadata

- ID: BUG-2026-12-001
- Status: open

## Report

Searching for a missing title shows a blank list, so readers do not realize they can add that book directly.
`,
    '.agentic-dev/knowledge/2026-12-15-local-search-options.md': `---
title: Notes on local book search options
created: 2026-12-15
updated: 2026-12-15
type: knowledge
tags: [books, search]
tier: 2
status: active
module: books
lifecycle: current
aliases: [local search, book index]
---

# Notes on local book search options

- For lists of a few thousand entries, an in-memory index meets interactive latency targets.
- Keyword matching covers title and author first, avoiding heavy search dependencies in v1.
`,
    '.agentic-dev/tasks/_taskboard.md': `---
title: Task board
created: 2026-12-12
updated: 2026-12-19
type: task_plan
tags: [meta]
tier: 0
status: active
module: meta
lifecycle: current
---

# Task board

> Status: 🔴 Not started / 🟡 In progress / 🟠 Paused / 🟢 Done (verified) / ⚫ Cancelled
> "In progress" notes the next step; when waiting for acceptance, note the verification action and owner.
> Last status check: 2026-12-19

| Dot | Meaning |
|------|------|
| 🔴 | Not started |
| 🟡 | In progress |
| 🟠 | Paused |
| 🟢 | Done (verified) |
| ⚫ | Cancelled |

| Task | Module | Status | Last Updated |
|------|------|------|---------|
| **[[tasks/reading-list/progress\\|Personal reading list]]** | books | 🟡 In progress (next: build the reading list view) | 2026-12-19 |
| [[tasks/library-search/progress\\|Explore book search interaction directions]] | discovery | 🟠 Paused (waiting for search prototype) | 2026-12-18 |
`,
    '.agentic-dev/tasks/reading-list/progress.md': `---
title: Personal reading list progress
created: 2026-12-12
updated: 2026-12-19
type: task_plan
tags: [meta, reading-list]
tier: 1
status: active
module: books
lifecycle: current
---

# Personal reading list progress

- **Stage:** In development — the item model is delivered, the list view is ready to start, and export awaits human acceptance.
- **Next step:** Build the reading list view and verify the exported file.
`,
    '.agentic-dev/tasks/library-search/progress.md': `---
title: Book search exploration progress
created: 2026-12-14
updated: 2026-12-18
type: task_plan
tags: [meta, library-search]
tier: 1
status: active
module: discovery
lifecycle: current
---

# Book search exploration progress

## Stage

Research and prototype tickets are ready to explore; ranking rules come next.

## Next step

Build the search entry prototype before comparing ranking rules.
`,
  };
}

export function demoProjectFiles(locale = getLocale()) {
  return (normalizeLocale(locale) || getLocale()) === 'en' ? englishDemoFiles() : chineseDemoFiles();
}

async function readDemoManifest(target) {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(target, DEMO_MANIFEST_FILE), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const locale = normalizeLocale(parsed.locale);
    const files = Array.isArray(parsed.files) ? parsed.files.filter(item => typeof item === 'string' && item.trim()) : [];
    return locale ? { locale, files } : null;
  } catch {
    return null;
  }
}

/**
 * Materialize the built-in demo project in the requested language (`'en'` or
 * `'zh-CN'`). Both locales emit the exact same relative file tree so the
 * catalog parses every tab in either language.
 *
 * Idempotency & language switching:
 * - Same locale as the recorded manifest (or legacy zh-CN calls without a
 *   manifest): existing files are left untouched and only missing files are
 *   restored, respecting the read-only boundary.
 * - Switching locale: demo-owned files are regenerated in the new language and
 *   any stale manifest files no longer in the tree are removed, so no
 *   old-language documents linger to confuse the catalog.
 *
 * Accepts either `materializeDemoProject(root, { locale })` or
 * `materializeDemoProject({ root, locale })`.
 */
export async function materializeDemoProject(rootOrOptions, options = {}) {
  const input = rootOrOptions && typeof rootOrOptions === 'object' && !Array.isArray(rootOrOptions)
    ? rootOrOptions
    : { ...options, root: rootOrOptions };
  const root = input.root;
  if (typeof root !== 'string' || !root.trim()) throw new Error(t('backend.errors.invalidPayload'));
  const target = path.resolve(root);
  await fs.mkdir(target, { recursive: true });

  const manifest = await readDemoManifest(target);
  const explicitLocale = normalizeLocale(input.locale);
  const locale = explicitLocale || manifest?.locale || getLocale();
  const files = demoProjectFiles(locale);
  const paths = Object.keys(files).sort();
  const switchingLocale = Boolean(manifest && manifest.locale !== locale);
  const pruneLegacy = !manifest && locale === 'en';

  if (switchingLocale || pruneLegacy) {
    const stale = new Set([...(manifest?.files ?? []), ...Object.keys(chineseDemoFiles()), ...Object.keys(englishDemoFiles())]);
    for (const relative of stale) {
      if (Object.prototype.hasOwnProperty.call(files, relative)) continue;
      await fs.rm(path.join(target, relative), { force: true });
    }
  }

  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(target, relative);
    if (!switchingLocale && !pruneLegacy) {
      try {
        await fs.access(file);
        continue;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf8');
  }

  await fs.writeFile(
    path.join(target, DEMO_MANIFEST_FILE),
    JSON.stringify({ version: 1, locale, files: paths }, null, 2) + '\n',
    'utf8',
  );
  return fs.realpath(target);
}
