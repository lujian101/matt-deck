import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, rmSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  buildTerminalCandidates,
  createDesktopActions,
  launchTerminal,
  resolveAllowedTarget,
} from '../desktop/actions.mjs';
import {
  createHumanAcceptanceEditor,
  createTicketAcceptance,
  createTicketWriter,
} from '../desktop/acceptance.mjs';
import { computeWatchTargets, configContentSignature, createProjectsWatcher } from '../desktop/watcher.mjs';
import { projectCatalog } from '../catalog.mjs';
import { createProtocolHandler, isInternalUrl } from '../desktop/protocol.mjs';
import { buildRelaunchArgs, debugSwitch, isDebugActive } from '../desktop/debug.mjs';
import { buildAppMenuTemplate, buildTrayMenuTemplate, buildTrayTooltip, loginItemLaunchArgs, resolveCloseBehavior, resolveTrayIconPath, shouldStartHidden } from '../desktop/tray.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';
import {
  buildShortcutVbs,
  buildUpdatePromptVbs,
  classifyPromptFiles,
  encodeVbsFile,
  launchDetachedPrompt,
  parseCliArgs,
  parseTasklistCsv,
  resolveInstallerPath,
  shortcutPathFor,
  writeScript,
} from '../scripts/update-local.mjs';
import {
  clampWindowBounds, desktopSettingsPathFor, loadDesktopSettings, loadWindowState, migrateLegacyConfig,
  planInitialMaximize, resolveDataDir, resolveSavedMaximized, saveDesktopSettings, saveWindowState,
  saveWindowStateSync, windowStatePathFor, configPathFor,
} from '../desktop/store.mjs';

const tempDirs = [];
const previousLocale = getLocale();

beforeEach(() => {
  setLocale('zh-CN');
});

async function makeTempDir(prefix = 'matt-deck-desktop-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const canonical = await fs.realpath(dir);
  tempDirs.push(canonical);
  return canonical;
}

afterEach(async () => {
  setLocale(previousLocale);
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('desktop ticket acceptance', () => {
  const stamp = new Date('2026-12-10T03:00:00.000Z');
  async function fixture(markdown) {
    const root = await makeTempDir();
    const feature = path.join(root, '.scratch', 'verification');
    const parent = '.scratch/verification/issues/01-parent.md';
    const target = path.join(root, parent);
    const project = { id: 'sample', root, name: '样例项目' };
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(path.join(feature, 'spec.md'), '# 核对依赖放行\n');
    await fs.writeFile(target, markdown);
    await fs.writeFile(path.join(path.dirname(target), '02-child.md'),
      '# 推进后续任务\n\n**Status:** ready-for-agent\n**Blocked by:** 验证原始票（01）\n');
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [project] }), now: () => stamp });
    const sourceRevision = createHash('sha256').update(markdown).digest('hex');
    return { accept, input: { projectId: project.id, path: parent, sourceRevision }, root, project, target };
  }

  it('only updates status and appends evidence, preserving BOM, CRLF and unchecked items', async () => {
    const markdown = '\uFEFF# 验证原始票\r\n\r\n**Status:** awaiting-human-acceptance\r\n\r\n'
      + '## 验收标准\r\n\r\n- [ ] 在真机验收\r\n';
    const { accept, input, project, target } = await fixture(markdown);
    const before = (await projectCatalog(project)).features[0].issues;
    assert.deepEqual(before[1].waiting, ['1']);
    assert.deepEqual(await accept(input), { ok: true });
    assert.equal(await fs.readFile(target, 'utf8'),
      markdown.replace('awaiting-human-acceptance', 'resolved') + '\r\n'
      + '## 人工验收记录\r\n\r\n- 人工验收通过（Matt 工作台 · ' + stamp.toISOString() + '）\r\n');
    const after = (await projectCatalog(project)).features[0].issues;
    assert.equal(after[0].complete, true);
    assert.deepEqual(after[1].waiting, []);
    assert.deepEqual(await accept(input), { ok: false, code: 'stale', error: '原票已变更，请刷新后重新核对验收。' });
  });

  it('uses the project mapping for completion and can add an absent status field', async () => {
    const { accept, input, project, root, target } = await fixture(
      '# 验证原始票\n\n## 待人工验收\n\n验证保存结果。\n');
    const config = path.join(root, 'docs', 'agents');
    await fs.mkdir(config, { recursive: true });
    await fs.writeFile(path.join(config, 'triage-labels.md'), '| 已完成 | 交付通过 |\n');
    assert.deepEqual(await accept(input), { ok: true });
    assert.match(await fs.readFile(target, 'utf8'), /^# 验证原始票\n\*\*Status:\*\* 交付通过\n/);
    assert.equal((await projectCatalog(project)).features[0].issues[0].complete, true);
  });

  it('rejects an altered version, a non-ticket path and a ticket without a pending acceptance', async () => {
    const pending = '# 验证原始票\n\n**Status:** awaiting-human-acceptance\n';
    const { accept, input, root, target } = await fixture(pending);
    const other = path.join(root, 'notes.md');
    await fs.writeFile(other, pending);
    assert.equal((await accept({ ...input, path: 'notes.md' })).ok, false);
    assert.equal((await accept({ ...input, path: '../notes.md' })).ok, false);
    const ready = pending.replace('awaiting-human-acceptance', 'ready-for-agent');
    await fs.writeFile(target, ready);
    assert.equal((await accept(input)).code, 'stale');
    const currentRevision = createHash('sha256').update(ready).digest('hex');
    assert.equal((await accept({ ...input, sourceRevision: currentRevision })).ok, false);
    assert.equal(await fs.readFile(target, 'utf8'), ready);
    assert.equal(await fs.readFile(other, 'utf8'), pending);
  });

  it('records one result when acceptance is requested twice for the same revision', async () => {
    const { accept, input, target } = await fixture('# 验证原始票\n\n**Status:** awaiting-human-acceptance\n');
    const results = await Promise.all([accept(input), accept(input)]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal((await fs.readFile(target, 'utf8')).match(/人工验收通过/g)?.length, 1);
    assert.deepEqual((await fs.readdir(path.dirname(target))).sort(), ['01-parent.md', '02-child.md']);
  });

  it('rejects a ticket through a linked tracker directory and preserves the original', async () => {
    const markdown = '# 验证原始票\n\n**Status:** awaiting-human-acceptance\n';
    const { root, target, accept, input } = await fixture(markdown);
    const tracker = path.join(root, '.scratch');
    await fs.rename(tracker, path.join(root, 'other-tracker'));
    await fs.symlink(path.join(root, 'other-tracker'), tracker, 'junction');
    const result = await accept(input);
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(target, 'utf8'), markdown);
  });

  it('reject action reopens the ticket as ready-for-agent and unchecks the criteria', async () => {
    const markdown = '# 验证原始票\n\n**Status:** awaiting-human-acceptance\n\n'
      + '## 验收标准\n\n- [x] 完成开发\n- [x] 自测通过\n';
    const { accept, input, target, project } = await fixture(markdown);
    assert.deepEqual(await accept({ ...input, action: 'reject' }), { ok: true });
    const saved = await fs.readFile(target, 'utf8');
    assert.match(saved, /\*\*Status:\*\* ready-for-agent\n/);
    assert.ok(saved.includes('- 人工验收不通过（Matt 工作台 · ' + stamp.toISOString() + '）'), 'records the rejection');
    assert.equal(saved.includes('- [x]'), false, 'criteria checkboxes are unchecked');
    assert.ok(saved.includes('- [ ] 完成开发'), 'criteria text is preserved');
    const after = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(after.complete, false);
    assert.equal(after.cancelled, false);
    assert.equal(after.acceptance, false);
    assert.equal(after.status, 'ready-for-agent');
  });

  it('wontfix action marks a pending-decision ticket as cancelled with a decision record', async () => {
    const markdown = '# 验证原始票\n\n**Status:** ready-for-agent\n\n## 待拍板\n\n是否保留该能力待确认。\n';
    const { accept, input, target, project } = await fixture(markdown);
    assert.deepEqual(await accept({ ...input, action: 'wontfix' }), { ok: true });
    const saved = await fs.readFile(target, 'utf8');
    assert.match(saved, /\*\*Status:\*\* wontfix\n/);
    assert.ok(saved.includes('- 人工拍板不实施（Matt 工作台 · ' + stamp.toISOString() + '）'), 'records the decision');
    assert.ok(saved.includes('## 待拍板'), 'the original decision section is preserved');
    const after = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(after.cancelled, true);
    assert.equal(after.complete, false);
    assert.equal(after.decision, false);
  });

  it('denies reject without pending acceptance and wontfix on settled tickets', async () => {
    const ready = '# 验证原始票\n\n**Status:** ready-for-agent\n';
    const { accept, input, target } = await fixture(ready);
    const currentRevision = createHash('sha256').update(ready).digest('hex');
    const rejectResult = await accept({ ...input, sourceRevision: currentRevision, action: 'reject' });
    assert.equal(rejectResult.ok, false);
    assert.equal(rejectResult.error, '当前票据未等待人工验收。');
    assert.equal(await fs.readFile(target, 'utf8'), ready);

    for (const settled of ['# 已完成票\n\n**Status:** resolved\n', '# 已取消票\n\n**Status:** wontfix\n']) {
      await fs.writeFile(target, settled);
      const settledRevision = createHash('sha256').update(settled).digest('hex');
      const result = await accept({ ...input, sourceRevision: settledRevision, action: 'wontfix' });
      assert.equal(result.ok, false);
      assert.equal(result.error, '已完成或已取消的票据无法标为不实施。');
      assert.equal(await fs.readFile(target, 'utf8'), settled);
    }
  });

  it('wontfix marks any unfinished ticket as cancelled and appends a folded note', async () => {
    const markdown = '# 普通可开工票\n\n**Status:** in-progress\n';
    const { accept, input, target, project } = await fixture(markdown);
    const result = await accept({
      ...input,
      action: 'wontfix',
      note: '  需求已合并到\r\n  另一张规格，不再单独实施。  ',
    });
    assert.deepEqual(result, { ok: true });
    const saved = await fs.readFile(target, 'utf8');
    assert.match(saved, /\*\*Status:\*\* wontfix\n/);
    assert.ok(saved.endsWith('- 人工拍板不实施（Matt 工作台 · ' + stamp.toISOString() + '）：需求已合并到 另一张规格，不再单独实施。\n'));
    const after = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(after.cancelled, true);
    assert.equal(after.complete, false);
  });

  it('caps result notes at 500 characters and keeps the plain log line when note is blank', async () => {
    const { accept, input, target } = await fixture('# 验证原始票\n\n**Status:** ready-for-agent\n');
    assert.deepEqual(await accept({ ...input, action: 'wontfix', note: '  \n  ' }), { ok: true });
    assert.ok((await fs.readFile(target, 'utf8')).endsWith('- 人工拍板不实施（Matt 工作台 · ' + stamp.toISOString() + '）\n'));

    const longNote = '字'.repeat(600);
    await fs.writeFile(target, '# 验证原始票\n\n**Status:** ready-for-agent\n');
    const revision = createHash('sha256').update(await fs.readFile(target)).digest('hex');
    assert.deepEqual(await accept({ ...input, sourceRevision: revision, action: 'wontfix', note: longNote }), { ok: true });
    assert.ok((await fs.readFile(target, 'utf8')).endsWith('- 人工拍板不实施（Matt 工作台 · ' + stamp.toISOString() + '）：' + '字'.repeat(500) + '\n'));
  });

  it('reject appends an optional reason note while unchecking criteria', async () => {
    const markdown = '# 验证原始票\n\n**Status:** awaiting-human-acceptance\n\n## 验收标准\n\n- [x] 完成开发\n';
    const { accept, input, target } = await fixture(markdown);
    assert.deepEqual(await accept({ ...input, action: 'reject', note: '真机保存后列表未刷新' }), { ok: true });
    const saved = await fs.readFile(target, 'utf8');
    assert.ok(saved.includes('- [ ] 完成开发'));
    assert.ok(saved.endsWith('- 人工验收不通过（Matt 工作台 · ' + stamp.toISOString() + '）：真机保存后列表未刷新\n'));
  });

  it('reopen action unsets a completed or cancelled ticket and unchecks the criteria', async () => {
    const completed = '# 验证原始票\n\n**Status:** resolved\n\n'
      + '## 验收标准\n\n- [x] 已经交付\n';
    const { accept, input, target, project, root } = await fixture(completed);
    assert.deepEqual(await accept({ ...input, action: 'reopen' }), { ok: true });
    const saved = await fs.readFile(target, 'utf8');
    assert.match(saved, /\*\*Status:\*\* ready-for-agent\n/);
    assert.ok(saved.includes('- 人工重新打开（Matt 工作台 · ' + stamp.toISOString() + '）'), 'records the reopening');
    assert.equal(saved.includes('- [x]'), false, 'criteria checkboxes are unchecked');
    const after = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(after.complete, false);
    assert.equal(after.cancelled, false);
    assert.equal(after.status, 'ready-for-agent');

    const cancelledFile = path.join(root, '.scratch', 'verification', 'issues', '03-dropped.md');
    const cancelledMarkdown = '# 决定取消的票\n\n**Status:** wontfix\n';
    await fs.writeFile(cancelledFile, cancelledMarkdown);
    const catalog = await projectCatalog(project);
    const dropped = catalog.features[0].issues.find(item => item.path.endsWith('03-dropped.md'));
    const droppedRevision = createHash('sha256').update(cancelledMarkdown).digest('hex');
    assert.deepEqual(await accept({ projectId: project.id, path: dropped.path, sourceRevision: droppedRevision, action: 'reopen' }), { ok: true });
    const reopened = await fs.readFile(cancelledFile, 'utf8');
    assert.match(reopened, /\*\*Status:\*\* ready-for-agent\n/);
    assert.ok(reopened.includes('- 人工重新打开（Matt 工作台 · ' + stamp.toISOString() + '）'), 'records the reopening of a cancelled ticket');
    const reopenedRecord = (await projectCatalog(project)).features[0].issues.find(item => item.path.endsWith('03-dropped.md'));
    assert.equal(reopenedRecord.cancelled, false);
    assert.equal(reopenedRecord.status, 'ready-for-agent');
  });

  it('denies reopening a ticket that is neither complete nor cancelled', async () => {
    const ready = '# 验证原始票\n\n**Status:** ready-for-agent\n';
    const { accept, input, target } = await fixture(ready);
    const currentRevision = createHash('sha256').update(ready).digest('hex');
    const result = await accept({ ...input, sourceRevision: currentRevision, action: 'reopen' });
    assert.equal(result.ok, false);
    assert.equal(result.error, '当前票据未完成也未取消，无需重新打开。');
    const unknown = await accept({ ...input, sourceRevision: currentRevision, action: 'undo' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error, '未支持的人工结果动作。');
    assert.equal(await fs.readFile(target, 'utf8'), ready);
  });
});

describe('desktop human acceptance editor', () => {
  async function fixture(markdown, { triageLabels = '' } = {}) {
    const root = await makeTempDir();
    const feature = path.join(root, '.scratch', 'verification');
    const relative = '.scratch/verification/issues/01-parent.md';
    const target = path.join(root, relative);
    const project = { id: 'sample', root, name: '样例项目' };
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(path.join(feature, 'spec.md'), '# 人工验收开关\n');
    await fs.writeFile(target, markdown);
    if (triageLabels) {
      const agentsDir = path.join(root, 'docs', 'agents');
      await fs.mkdir(agentsDir, { recursive: true });
      await fs.writeFile(path.join(agentsDir, 'triage-labels.md'), triageLabels);
    }
    const readConfigImpl = async () => ({ projects: [project] });
    const writer = createTicketWriter({ readConfigImpl });
    const setHumanAcceptance = createHumanAcceptanceEditor({ readConfigImpl, writer });
    const accept = createTicketAcceptance({ readConfigImpl, writer });
    const actions = createDesktopActions({
      readConfigImpl,
      shellImpl: { openPath: async () => '', showItemInFolder: () => {} },
    });
    const sourceRevision = createHash('sha256').update(markdown).digest('hex');
    return { setHumanAcceptance, accept, actions, input: { projectId: project.id, path: relative, sourceRevision }, project, target };
  }

  it('enables human acceptance after Status without a note and removes a stale section', async () => {
    const markdown = '# 待设置票\n\n**Status:** ready-for-agent\n\n## 需人工验收\n\n旧说明\n';
    const { actions, input, project, target } = await fixture(markdown);
    assert.deepEqual(await actions.setHumanAcceptance({ ...input, required: true }), { ok: true });
    assert.equal(await fs.readFile(target, 'utf8'), '# 待设置票\n\n**Status:** ready-for-agent\n**需人工验收:** 是\n');
    const issue = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(issue.requiresHumanAcceptance, true);
    assert.equal(issue.acceptanceRequest, '');
  });

  it('enables human acceptance with a multi-line note, preserving BOM/CRLF and inserting before history sections', async () => {
    const markdown = '\uFEFF# 待设置票\r\n\r\n**Status:** ready-for-agent\r\n\r\n## 人工验收记录\r\n\r\n- 历史记录\r\n';
    const { setHumanAcceptance, input, project, target } = await fixture(markdown);
    assert.deepEqual(await setHumanAcceptance({
      ...input,
      required: true,
      note: '  核对真机窗口\r\n并验证保存结果  ',
    }), { ok: true });
    assert.equal(
      await fs.readFile(target, 'utf8'),
      '\uFEFF# 待设置票\r\n\r\n**Status:** ready-for-agent\r\n**需人工验收:** 是\r\n\r\n'
      + '## 需人工验收\r\n\r\n核对真机窗口\r\n并验证保存结果\r\n\r\n## 人工验收记录\r\n\r\n- 历史记录\r\n',
    );
    const issue = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(issue.requiresHumanAcceptance, true);
    assert.equal(issue.acceptanceRequest, '核对真机窗口\r\n并验证保存结果');
  });

  it('replaces an existing Human Acceptance field and section in place, or inserts after H1 without Status', async () => {
    const english = '# Ticket\n\n**Status:** in-progress\n**Human Acceptance:** no\n\n## Human Acceptance\n\nOld note\n\n## 进展\n\n正文\n';
    const { setHumanAcceptance, input, target } = await fixture(english);
    assert.deepEqual(await setHumanAcceptance({ ...input, required: true, note: 'New note' }), { ok: true });
    assert.equal(
      await fs.readFile(target, 'utf8'),
      '# Ticket\n\n**Status:** in-progress\n**需人工验收:** 是\n\n## 需人工验收\n\nNew note\n\n## 进展\n\n正文\n',
    );

    await fs.writeFile(target, '# 无状态票\n\n正文\n');
    const revision = createHash('sha256').update(await fs.readFile(target)).digest('hex');
    assert.deepEqual(await setHumanAcceptance({ ...input, sourceRevision: revision, required: true, note: '检查输出' }), { ok: true });
    assert.equal(
      await fs.readFile(target, 'utf8'),
      '# 无状态票\n**需人工验收:** 是\n\n正文\n\n## 需人工验收\n\n检查输出\n',
    );
  });

  it('disables human acceptance, removes markers and rolls back review statuses to the mapped ready status', async () => {
    const markdown = '\uFEFF# 待验收票\r\n\r\n**Status:** awaiting-human-acceptance\r\n**需人工验收:** 是\r\n\r\n## 需人工验收\r\n\r\n核对界面\r\n';
    const { setHumanAcceptance, input, project, target } = await fixture(markdown);
    assert.deepEqual(await setHumanAcceptance({ ...input, required: false, note: 'ignored' }), { ok: true });
    assert.equal(await fs.readFile(target, 'utf8'), '\uFEFF# 待验收票\r\n\r\n**Status:** ready-for-agent\r\n');
    const after = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(after.requiresHumanAcceptance, false);
    assert.equal(after.status, 'ready-for-agent');
    assert.equal(after.ready, true);

    for (const status of ['pending-acceptance', 'needs-human-acceptance', '待人工验收']) {
      const localized = '# 待验收票\n\n**Status:** ' + status + '\n**Human Acceptance:** 是\n\n## Human Acceptance\n\n核对\n';
      await fs.writeFile(target, localized);
      const revision = createHash('sha256').update(localized).digest('hex');
      assert.deepEqual(await setHumanAcceptance({ ...input, sourceRevision: revision, required: false }), { ok: true });
      const saved = await fs.readFile(target, 'utf8');
      assert.equal(saved, '# 待验收票\n\n**Status:** ready-for-agent\n');
      const mapped = (await projectCatalog(project)).features[0].issues[0];
      assert.equal(mapped.requiresHumanAcceptance, false);
      assert.equal(mapped.status, 'ready-for-agent');
      assert.equal(mapped.canonicalStatus, undefined);
    }
  });

  it('uses a configured ready-for-agent status word when rolling back a review status', async () => {
    const markdown = '# 待验收票\n\n**Status:** awaiting-human-acceptance\n\n## 需人工验收\n\n核对\n';
    const { setHumanAcceptance, input, project, target } = await fixture(markdown, {
      triageLabels: '| 角色 | 本地字段值 |\n| --- | --- |\n| 可实施 | 待开工 |\n',
    });
    assert.deepEqual(await setHumanAcceptance({ ...input, required: false }), { ok: true });
    assert.equal(await fs.readFile(target, 'utf8'), '# 待验收票\n\n**Status:** 待开工\n');
    const after = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(after.requiresHumanAcceptance, false);
    assert.equal(after.canonicalStatus, 'ready-for-agent');
  });

  it('returns a clear error without writing when a legacy waiting marker still locks the ticket', async () => {
    const markdown = '# 待验收票\n\n**Status:** ready-for-agent\n**需人工验收:** 是\n**待人工验收:** 仍需核对\n';
    const { setHumanAcceptance, input, target } = await fixture(markdown);
    const result = await setHumanAcceptance({ ...input, required: false });
    assert.equal(result.ok, false);
    assert.match(result.error, /待人工验收/);
    assert.equal(await fs.readFile(target, 'utf8'), markdown);
  });

  it('rejects stale revisions, completed or cancelled tickets, and non-boolean required', async () => {
    const { setHumanAcceptance, accept, input, target } = await fixture('# 待设置票\n\n**Status:** ready-for-agent\n');
    assert.deepEqual(await setHumanAcceptance({ ...input, sourceRevision: '0'.repeat(64), required: true }), {
      ok: false,
      code: 'stale',
      error: '原票已变更，请刷新后重新核对验收。',
    });
    const invalid = await setHumanAcceptance({ ...input, required: 'yes' });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error, '人工验收开关必须为布尔值。');

    for (const settled of ['# 已完成票\n\n**Status:** resolved\n', '# 已取消票\n\n**Status:** wontfix\n']) {
      await fs.writeFile(target, settled);
      const revision = createHash('sha256').update(settled).digest('hex');
      const result = await setHumanAcceptance({ ...input, sourceRevision: revision, required: true });
      assert.equal(result.ok, false);
      assert.equal(result.error, '已完成或已取消的票据无法修改人工验收设置。');
      assert.equal(await fs.readFile(target, 'utf8'), settled);
    }

    const pending = '# 待设置票\n\n**Status:** ready-for-agent\n';
    await fs.writeFile(target, pending);
    const revision = createHash('sha256').update(pending).digest('hex');
    const [accepted, toggled] = await Promise.all([
      accept({ ...input, sourceRevision: revision, action: 'wontfix' }),
      setHumanAcceptance({ ...input, sourceRevision: revision, required: true }),
    ]);
    assert.equal([accepted, toggled].filter(result => result.ok).length, 1);
  });
});

describe('project watch targets', () => {
  async function makeTree(root, dirs) {
    for (const dir of dirs) await fs.mkdir(path.join(root, dir), { recursive: true });
  }

  const isExistingDirectory = target => {
    try {
      return statSync(target).isDirectory();
    } catch {
      return false;
    }
  };

  it('selects root documentation, tracker, docs and side-channel directories while ignoring legacy dirs', async () => {
    const root = await makeTempDir();
    await makeTree(root, [
      '.scratch/feat/issues',
      'docs/adr',
      'docs/agents',
      '.agentic-dev/inbox',
      '.agentic-dev/bugs',
      '.agentic-dev/tasks',
      '.agentic-dev/knowledge',
      'custom-tracker/feat/issues',
      'custom-inbox',
      'custom-knowledge',
      'node_modules/pkg',
      '.git',
      'dist',
      'build',
    ]);
    const result = computeWatchTargets({
      root,
      project: {
        dirs: {
          inbox: 'custom-inbox',
          bugs: 'custom-inbox',
          tasks: '.agentic-dev/tasks',
          knowledge: ['custom-knowledge'],
        },
      },
      trackerDoc: '- 实施票：`custom-tracker/<feature>/issues/`',
      isDirectory: isExistingDirectory,
    });
    const relative = result.directories.map(dir => path.relative(root, dir).split(path.sep).join('/'));
    assert.equal(result.root, path.resolve(root));
    for (const expected of [
      '.scratch',
      'custom-tracker',
      'docs',
      '.agentic-dev/inbox',
      '.agentic-dev/bugs',
      '.agentic-dev/knowledge',
    ]) {
      assert.ok(relative.includes(expected), expected + ' is watched');
    }
    assert.ok(!relative.includes('docs/adr'), 'nested docs/adr collapses into docs');
    assert.ok(!relative.includes('.agentic-dev'), 'the whole .agentic-dev tree is not watched blindly');
    for (const retired of ['.agentic-dev/tasks', 'custom-inbox', 'custom-knowledge']) {
      assert.ok(!relative.includes(retired), retired + ' is not watched (project.dirs and task dirs are retired)');
    }
    for (const ignored of ['node_modules', '.git', 'dist', 'build']) {
      assert.ok(!relative.some(dir => dir === ignored || dir.startsWith(ignored + '/')), ignored + ' is never watched');
    }
  });

  it('resolves declared tracker roots and side directories alongside configured tracker roots', async () => {
    const root = await makeTempDir();
    await makeTree(root, ['.scratch', 'plans', '.work', 'notes/knowledge', 'inbox', 'docs/research', 'node_modules/pkg']);
    const trackerDoc = [
      '- 实施票：`.work/<feature>/issues/`',
      '- 知识库：`notes/knowledge`',
    ].join('\n');

    const declared = computeWatchTargets({
      root,
      trackerDoc,
      isDirectory: isExistingDirectory,
    });
    const declaredRel = declared.directories.map(dir => path.relative(root, dir).split(path.sep).join('/'));
    assert.ok(declaredRel.includes('.scratch'));
    assert.ok(declaredRel.includes('.work'));
    assert.ok(declaredRel.includes('notes/knowledge'));
    assert.ok(declaredRel.includes('inbox'));
    assert.ok(declaredRel.includes('docs'));
    assert.ok(!declaredRel.some(dir => dir.startsWith('node_modules')));

    const configured = computeWatchTargets({
      root,
      project: { trackerRoots: ['plans'] },
      trackerDoc,
      isDirectory: isExistingDirectory,
    });
    const configuredRel = configured.directories.map(dir => path.relative(root, dir).split(path.sep).join('/'));
    assert.ok(configuredRel.includes('plans'));
    assert.ok(!configuredRel.includes('.scratch'), 'configured tracker roots replace the default .scratch root');
    assert.ok(!configuredRel.includes('.work'), 'configured tracker roots replace declared tracker roots');
  });

  it('skips missing declared directories and ignores retired project.dirs mappings', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, 'inbox'));
    const result = computeWatchTargets({
      root,
      project: { dirs: { inbox: 'missing-inbox' } },
      trackerDoc: '- 知识库：`missing/knowledge`',
      isDirectory: isExistingDirectory,
    });
    const relative = result.directories.map(dir => path.relative(root, dir).split(path.sep).join('/'));
    assert.deepEqual(relative, ['inbox'], 'default inbox candidate is watched and missing knowledge is skipped');
  });
});

describe('desktop projects watcher', () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function waitUntil(predicate, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(15);
    }
    assert.ok(predicate(), 'condition not met within ' + timeoutMs + 'ms');
  }

  function createFakeWatch({ failOn = [] } = {}) {
    const watchers = [];
    const watchImpl = (target, options, listener) => {
      const opts = typeof options === 'function' ? {} : options;
      const callback = typeof options === 'function' ? options : listener;
      if (failOn.some(fragment => target.includes(fragment))) throw new Error('unreadable directory');
      const watcher = new EventEmitter();
      watcher.target = target;
      watcher.options = opts;
      watcher.closed = false;
      watcher.close = () => { watcher.closed = true; };
      watcher.emitChange = (filename, eventType = 'change') => callback(eventType, filename);
      watchers.push(watcher);
      return watcher;
    };
    return { watchers, watchImpl };
  }

  async function watcherFixture(projects, options = {}) {
    const base = await makeTempDir();
    const configDir = path.join(base, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const configPath = path.join(configDir, 'deck.json');
    const calls = [];
    const fake = createFakeWatch(options);
    const state = { projects };
    const watcher = createProjectsWatcher({
      configPath,
      appRoot: base,
      defaultProjectsEnv: '[]',
      userOverlaysDir: options.userOverlaysDir ?? '',
      debounceMs: 40,
      readConfigImpl: async () => ({ projects: state.projects }),
      watchImpl: fake.watchImpl,
      onProjectsChanged: () => calls.push(Date.now()),
    });
    await watcher.ready;
    return { base, configDir, configPath, calls, state, watcher, ...fake };
  }

  it('attaches a watcher when the catalog discovers a new spec inside an existing parent', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, 'plans'));
    const { watcher, watchers } = await watcherFixture([{ id: 'p1', root }]);
    try {
      await watcher.observeCatalog([{ id: 'p1', features: [] }]);
      const dir = path.join(root, 'plans', 'added');
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'spec.md'), '# Added');
      await watcher.observeCatalog([{ id: 'p1', features: [{ id: 'plans/added' }] }]);
      assert.ok(watchers.some(w => w.target === dir && w.options.recursive && !w.closed));
    } finally { watcher.close(); }
  });

  it('watches wildcard tracker roots after expanding one directory level', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, '.scratch'));
    await fs.mkdir(path.join(root, 'skill-a', '.scratch'), { recursive: true });
    await fs.mkdir(path.join(root, 'skill-b', '.scratch'), { recursive: true });
    const { watcher, watchers } = await watcherFixture([{ id: 'p1', root, trackerRoots: ['*/.scratch'] }]);
    try {
      assert.ok(watchers.some(w => w.target === path.join(root, 'skill-a', '.scratch') && w.options.recursive));
      assert.ok(watchers.some(w => w.target === path.join(root, 'skill-b', '.scratch') && w.options.recursive));
      assert.equal(watchers.some(w => w.target === path.join(root, '.scratch')), false);
    } finally { watcher.close(); }
  });

  it('notifies when independently changing an assessment or a ticket of a root or discovered specification', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, 'issues'), { recursive: true });
    await fs.mkdir(path.join(root, 'plans', 'nested', 'issues'), { recursive: true });
    await fs.writeFile(path.join(root, 'spec.md'), '# Root');
    await fs.writeFile(path.join(root, 'plans', 'nested', 'spec.md'), '# Nested');
    const { watchers, calls, watcher } = await watcherFixture([{ id: 'p1', root }]);
    try {
      const rootWatch = watchers.find(item => item.target === root);
      const rootIssues = watchers.find(item => item.target === path.join(root, 'issues'));
      const nested = watchers.find(item => item.target === path.join(root, 'plans', 'nested'));
      assert.ok(rootIssues?.options.recursive);
      assert.ok(nested?.options.recursive);
      rootWatch.emitChange('assessment.json', 'rename');
      await sleep(75);
      assert.equal(calls.length, 1);
      rootIssues.emitChange('01-ticket.md');
      await sleep(75);
      assert.equal(calls.length, 2);
      nested.emitChange('assessment.json');
      await sleep(75);
      assert.equal(calls.length, 3);
    } finally { watcher.close(); }
  });

  it('watches only project root shallowly and doc directories recursively, then debounces bursts', async () => {
    const projectRoot = await makeTempDir();
    for (const dir of [
      '.scratch/feat/issues',
      'docs/adr',
      'docs/agents',
      '.agentic-dev/inbox',
      'node_modules/pkg',
      '.git',
      'dist',
      'build',
    ]) {
      await fs.mkdir(path.join(projectRoot, dir), { recursive: true });
    }
    const { calls, watchers, watcher } = await watcherFixture([{ id: 'p1', root: projectRoot }]);
    const rootWatcher = watchers.find(item => item.target === projectRoot);
    const scratchWatcher = watchers.find(item => item.target === path.join(projectRoot, '.scratch'));
    const docsWatcher = watchers.find(item => item.target === path.join(projectRoot, 'docs'));
    const inboxWatcher = watchers.find(item => item.target === path.join(projectRoot, '.agentic-dev', 'inbox'));
    assert.ok(rootWatcher, 'project root is watched shallowly');
    assert.equal(rootWatcher.options.recursive, false);
    assert.ok(scratchWatcher && scratchWatcher.options.recursive === true);
    assert.ok(docsWatcher && docsWatcher.options.recursive === true);
    assert.ok(inboxWatcher && inboxWatcher.options.recursive === true);
    assert.equal(watchers.some(item => item.target === path.join(projectRoot, '.agentic-dev')), false);
    for (const ignored of ['node_modules', '.git', 'dist', 'build']) {
      assert.ok(!watchers.some(item => {
        const rel = path.relative(projectRoot, item.target).split(path.sep).join('/');
        return rel === ignored || rel.startsWith(ignored + '/');
      }), ignored + ' has no watcher');
    }

    for (const ignored of [
      '.matt-accept-9f8e.tmp',
      'node_modules',
      'build',
      '.desktop-data',
      'release',
      'docs',
      '.scratch',
    ]) {
      rootWatcher.emitChange(ignored);
    }
    scratchWatcher.emitChange('feat/issues/.matt-accept-9f8e.tmp');
    docsWatcher.emitChange('adr/.matt-accept-9f8e.tmp');
    inboxWatcher.emitChange('.matt-accept-9f8e.tmp');
    await sleep(80);
    assert.equal(calls.length, 0, 'ignored paths never notify');

    rootWatcher.emitChange('GLOSSARY.md');
    await sleep(10);
    scratchWatcher.emitChange('feat/issues/01-a.md');
    await sleep(10);
    docsWatcher.emitChange('adr/0001-record.md', 'rename');
    await sleep(10);
    inboxWatcher.emitChange('item.md');
    assert.equal(calls.length, 0, 'waits for the debounce window');
    await sleep(70);
    assert.equal(calls.length, 1, 'burst collapses into one notification');
    watcher.close();
  });

  it('hot-swaps watched projects only when the config filename changes', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();
    await fs.mkdir(path.join(rootA, 'docs'));
    await fs.mkdir(path.join(rootB, 'docs'));
    const { calls, configDir, watchers, state, watcher } = await watcherFixture([{ id: 'a', root: rootA }]);
    const configWatcher = watchers.find(item => item.target === configDir);
    assert.ok(configWatcher, 'watches the config directory');
    assert.notEqual(configWatcher.options.recursive, true);
    const watcherA = watchers.find(item => item.target === rootA);
    const docsA = watchers.find(item => item.target === path.join(rootA, 'docs'));

    configWatcher.emitChange('other.json');
    await sleep(70);
    assert.equal(calls.length, 0);
    assert.equal(watchers.length, 3);

    state.projects = [{ id: 'b', root: rootB }];
    configWatcher.emitChange('deck.json');
    await sleep(70);
    assert.equal(calls.length, 1);
    assert.equal(watcherA.closed, true, 'removed project root watcher is closed');
    assert.equal(docsA.closed, true, 'removed project doc watcher is closed');
    const watcherB = watchers.find(item => item.target === rootB);
    assert.ok(watcherB && !watcherB.closed, 'added project root watcher is active');

    watcherA.emitChange('docs/old.md');
    await sleep(70);
    assert.equal(calls.length, 1, 'closed project no longer notifies');
    watcherB.emitChange('GLOSSARY.md');
    await sleep(70);
    assert.equal(calls.length, 2);
    watcher.close();
  });

  it('syncs tracker roots on config change and closes old handles', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, 'plans-a'));
    await fs.mkdir(path.join(root, 'plans-b'));
    const { calls, configDir, watchers, state, watcher } = await watcherFixture([
      { id: 'a', root, trackerRoots: ['plans-a'] },
    ]);
    try {
      const configWatcher = watchers.find(item => item.target === configDir);
      const rootWatcher = watchers.find(item => item.target === root);
      const plansA = watchers.find(item => item.target === path.join(root, 'plans-a'));
      assert.ok(plansA && !plansA.closed);
      assert.equal(watchers.some(item => item.target === path.join(root, 'plans-b')), false);

      state.projects = [{ id: 'a', root, trackerRoots: ['plans-b'] }];
      configWatcher.emitChange('deck.json');
      await waitUntil(() => {
        const nextB = watchers.find(item => item.target === path.join(root, 'plans-b'));
        return calls.length === 1 && plansA.closed && nextB && !nextB.closed;
      });
      assert.equal(rootWatcher.closed, false, 'unchanged root watcher is reused');

      const plansB = watchers.find(item => item.target === path.join(root, 'plans-b'));
      plansB.emitChange('item.md');
      await waitUntil(() => calls.length === 2);
    } finally {
      watcher.close();
    }
  });

  it('attaches directories created after startup and re-resolves when tracker docs change', async () => {
    const root = await makeTempDir();
    const { calls, watchers, watcher } = await watcherFixture([{ id: 'a', root }]);
    const rootWatcher = watchers.find(item => item.target === root);
    assert.equal(watchers.some(item => item.target === path.join(root, 'docs')), false);

    await fs.mkdir(path.join(root, 'docs', 'agents'), { recursive: true });
    await fs.mkdir(path.join(root, '.work'), { recursive: true });
    await fs.writeFile(path.join(root, 'docs', 'agents', 'issue-tracker.md'), '- 实施票：`.work/<feature>/issues/`\n');
    rootWatcher.emitChange('docs', 'rename');
    await sleep(70);
    assert.equal(calls.length, 1);
    const docsWatcher = watchers.find(item => item.target === path.join(root, 'docs'));
    const workWatcher = watchers.find(item => item.target === path.join(root, '.work'));
    assert.ok(docsWatcher && !docsWatcher.closed, 'newly created docs directory is watched');
    assert.ok(workWatcher && !workWatcher.closed, 'declared tracker root is watched after re-resolution');

    await fs.mkdir(path.join(root, 'notes', 'knowledge'), { recursive: true });
    await fs.writeFile(path.join(root, 'docs', 'agents', 'issue-tracker.md'), [
      '- 实施票：`.work/<feature>/issues/`',
      '- 知识库：`notes/knowledge`',
    ].join('\n'));
    docsWatcher.emitChange('agents/issue-tracker.md');
    await sleep(70);
    const knowledgeWatcher = watchers.find(item => item.target === path.join(root, 'notes', 'knowledge'));
    assert.ok(knowledgeWatcher && !knowledgeWatcher.closed, 'tracker doc change re-resolves knowledge directories');
    watcher.close();
  });

  it('tolerates missing or failing directories and watcher errors, and close cancels pending timers', async () => {
    const missing = path.join(await makeTempDir(), 'missing');
    const broken = path.join(await makeTempDir(), 'broken-dir');
    await fs.mkdir(broken);
    const healthy = await makeTempDir();
    const { calls, watchers, watcher } = await watcherFixture(
      [{ id: 'missing', root: missing }, { id: 'broken', root: broken }, { id: 'healthy', root: healthy }],
      { failOn: ['broken-dir'] },
    );
    assert.equal(watchers.length, 2, 'config dir and healthy project root are watched despite missing/broken roots');
    const healthyWatcher = watchers.find(item => item.target === healthy);

    healthyWatcher.emitChange('docs/pending.md');
    watcher.close();
    await sleep(80);
    assert.equal(calls.length, 0, 'close cancels a pending debounce timer');
    assert.ok(watchers.every(item => item.closed), 'close closes every watcher');

    healthyWatcher.emitChange('docs/after-close.md');
    await sleep(80);
    assert.equal(calls.length, 0);
    watcher.close();
  });

  it('recovers from a watcher error event without throwing', async () => {
    const projectRoot = await makeTempDir();
    const { calls, watchers, watcher } = await watcherFixture([{ id: 'p1', root: projectRoot }]);
    const projectWatcher = watchers.find(item => item.target === projectRoot);
    projectWatcher.emit('error', new Error('EPERM'));
    assert.equal(projectWatcher.closed, true);
    await sleep(60);
    assert.equal(calls.length, 0);
    watcher.close();
  });

  it('watches real project writes and config updates on disk', async () => {
    const base = await makeTempDir();
    const rootA = path.join(base, 'project-a');
    const rootB = path.join(base, 'project-b');
    await fs.mkdir(path.join(rootA, '.scratch', 'feat', 'issues'), { recursive: true });
    await fs.mkdir(path.join(rootA, 'docs', 'adr'), { recursive: true });
    await fs.mkdir(rootB, { recursive: true });
    const configPath = path.join(base, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [{ id: 'a', root: rootA }] }));

    let calls = 0;
    const watcher = createProjectsWatcher({
      configPath,
      appRoot: base,
      defaultProjectsEnv: '[]',
      debounceMs: 60,
      onProjectsChanged: () => { calls += 1; },
    });
    const waitFor = async (predicate, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await sleep(20);
      }
    };
    try {
      await watcher.ready;
      // Let macOS FSEvents flush setup mkdir/writeFile events before asserting idle behavior.
      await sleep(250);
      calls = 0;
      await fs.writeFile(path.join(rootA, '.scratch', 'feat', 'issues', '.matt-accept-tmp.tmp'), 'tmp');
      await sleep(200);
      assert.equal(calls, 0, 'real temp write is ignored');

      await fs.writeFile(path.join(rootA, '.scratch', 'feat', 'issues', '01-real.md'), '# 真实票据\n');
      await waitFor(() => calls >= 1);
      assert.ok(calls >= 1, 'real markdown write in .scratch triggers notification');

      const afterScratch = calls;
      await fs.writeFile(path.join(rootA, 'GLOSSARY.md'), '# 术语\n');
      await waitFor(() => calls > afterScratch);
      assert.ok(calls > afterScratch, 'root markdown write triggers notification');

      const afterProject = calls;
      await fs.writeFile(path.join(rootB, 'note.md'), '# B\n');
      await sleep(200);
      assert.equal(calls, afterProject, 'unregistered project is not watched yet');

      await fs.writeFile(configPath, JSON.stringify({ projects: [{ id: 'a', root: rootA }, { id: 'b', root: rootB }] }));
      await waitFor(() => calls > afterProject);
      assert.ok(calls > afterProject, 'config change notifies');
      const afterConfig = calls;
      await fs.writeFile(path.join(rootB, 'note.md'), '# B updated\n');
      await waitFor(() => calls > afterConfig);
      assert.ok(calls > afterConfig, 'newly registered project is watched without restart');
    } finally {
      watcher.close();
    }
  });

  it('configContentSignature ignores project array order only', () => {
    const base = {
      projects: [{ id: 'a', name: '甲', root: '/a' }, { id: 'b', name: '乙', root: '/b' }],
      handoffs: [{ id: 'h1' }],
    };
    assert.equal(
      configContentSignature(base),
      configContentSignature({ ...base, projects: [base.projects[1], base.projects[0]] }),
    );
    assert.notEqual(
      configContentSignature(base),
      configContentSignature({ ...base, projects: [{ ...base.projects[1], name: '改名' }, base.projects[0]] }),
    );
    assert.notEqual(configContentSignature(base), configContentSignature({ ...base, handoffs: [] }));
    assert.notEqual(configContentSignature(base), configContentSignature({ projects: [base.projects[0]] }));
    assert.equal(configContentSignature(null), '');
    assert.equal(configContentSignature([]), '');
  });

  it('skips refresh notification for pure project reorder writes but still notifies on real config edits', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();
    const fixture = await watcherFixture([
      { id: 'a', name: 'Alpha', root: rootA },
      { id: 'b', name: 'Beta', root: rootB },
    ]);
    const { watcher, watchers, configDir, state, calls } = fixture;
    try {
      const configWatch = watchers.find(item => item.target === configDir);
      assert.ok(configWatch, 'config directory is watched');

      state.projects = state.projects.map(p => p.id === 'a' ? { ...p, name: 'Alpha renamed' } : p);
      configWatch.emitChange('deck.json', 'rename');
      await sleep(140);
      assert.equal(calls.length, 1, 'positive control: renaming a project still notifies');

      state.projects = [...state.projects].reverse();
      configWatch.emitChange('deck.json', 'rename');
      await sleep(150);
      assert.equal(calls.length, 1, 'pure reorder write does not trigger a full refresh notification');

      state.projects = [...state.projects].reverse();
      configWatch.emitChange('deck.json', 'rename');
      await sleep(150);
      assert.equal(calls.length, 1, 'repeated reorders stay silent');

      state.projects = [...state.projects, { id: 'c', name: 'Gamma', root: rootA }];
      configWatch.emitChange('deck.json', 'rename');
      await sleep(150);
      assert.ok(calls.length > 1, 'adding a registration still notifies');
    } finally {
      watcher.close();
    }
  });

  it('detects first user overlay creation starting from an empty home', async () => {
    const home = await makeTempDir();
    const meta = path.join(home, '.matt-deck');
    const dir = path.join(meta, 'overlays');
    const { watchers, watcher, calls } = await watcherFixture([], { userOverlaysDir: dir });
    try {
      const active = target => watchers.find(w => w.target === target && !w.closed);
      await assert.rejects(fs.access(meta));
      assert.ok(active(home));
      await fs.mkdir(meta);
      active(home).emitChange('.matt-deck', 'rename');
      await waitUntil(() => active(meta));
      await fs.mkdir(dir);
      active(meta).emitChange('overlays', 'rename');
      await waitUntil(() => active(dir) && calls.length > 0);
      assert.ok(!active(home) && !active(meta));
    } finally {
      watcher.close();
    }
  });

  it('watches project .matt-deck/overlays and userOverlaysDir including delayed creation without creating directories', async () => {
    const projectRoot = await makeTempDir();
    const userMeta = await makeTempDir();
    const userOverlaysDir = path.join(userMeta, 'overlays');
    await fs.mkdir(path.join(projectRoot, '.matt-deck', 'overlays'), { recursive: true });

    const { calls, watchers, watcher } = await watcherFixture(
      [{ id: 'a', root: projectRoot }],
      { userOverlaysDir },
    );
    try {
      const metaWatcher = watchers.find(item => item.target === path.join(projectRoot, '.matt-deck'));
      assert.ok(metaWatcher && metaWatcher.options.recursive === true, 'project .matt-deck is watched recursively');

      // User overlays directory does not exist yet: must NOT be created, parent is watched non-recursively.
      await assert.rejects(fs.access(userOverlaysDir));
      const parentWatcher = watchers.find(item => item.target === userMeta);
      assert.ok(parentWatcher, 'existing user .matt-deck parent is watched for delayed overlays creation');

      metaWatcher.emitChange('overlays/focus.json', 'change');
      await sleep(90);
      assert.equal(calls.length, 1, 'project overlay definition edits notify');

      // Creating user overlays dir transitions watcher to recursive userOverlaysDir watch.
      await fs.mkdir(userOverlaysDir, { recursive: true });
      parentWatcher.emitChange('overlays', 'rename');
      await waitUntil(() => watchers.some(item => item.target === userOverlaysDir && item.options.recursive === true && !item.closed));
      assert.equal(parentWatcher.closed, true, 'parent watcher closes once overlays dir watcher attaches');

      const userWatcher = watchers.find(item => item.target === userOverlaysDir && !item.closed);
      const before = calls.length;
      userWatcher.emitChange('focus.json', 'change');
      await waitUntil(() => calls.length > before);
    } finally {
      watcher.close();
    }
  });
});

describe('desktop data directory', () => {
  it('uses the env override first, packaged userData next, and a repo folder in development', () => {
    assert.equal(resolveDataDir({ packaged: true, userDataPath: '/appdata', repoRoot: '/repo', envDir: '/custom' }), path.resolve('/custom'));
    assert.equal(resolveDataDir({ packaged: true, userDataPath: '/appdata', repoRoot: '/repo', envDir: '' }), '/appdata');
    assert.equal(resolveDataDir({ packaged: false, repoRoot: 'D:/repo', envDir: '' }), path.join('D:/repo', '.desktop-data'));
    assert.equal(configPathFor('/data'), path.join('/data', 'deck.json'));
    assert.equal(windowStatePathFor('/data'), path.join('/data', 'window-state.json'));
  });
});

describe('legacy deck import', () => {
  it('copies the first readable object candidate when the target is missing', async () => {
    const root = await makeTempDir();
    const legacy = path.join(root, 'deck.local.json');
    const broken = path.join(root, 'broken.json');
    const configPath = path.join(root, 'data', 'deck.json');
    await fs.writeFile(legacy, JSON.stringify({ projects: [{ id: 'legacy', root: '/tmp' }], handoffs: [] }, null, 2), 'utf8');
    await fs.writeFile(broken, '[1,2,3]', 'utf8');
    const result = await migrateLegacyConfig({ configPath, candidates: [broken, path.join(root, 'missing.json'), legacy] });
    assert.equal(result.migrated, true);
    assert.equal(result.source, legacy);
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.equal(saved.projects[0].id, 'legacy');
  });

  it('never overwrites an existing desktop config', async () => {
    const root = await makeTempDir();
    const legacy = path.join(root, 'deck.local.json');
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(legacy, JSON.stringify({ projects: [{ id: 'legacy' }] }), 'utf8');
    await fs.writeFile(configPath, JSON.stringify({ projects: [{ id: 'current' }] }), 'utf8');
    const result = await migrateLegacyConfig({ configPath, candidates: [legacy] });
    assert.equal(result.migrated, false);
    assert.equal(JSON.parse(await fs.readFile(configPath, 'utf8')).projects[0].id, 'current');
  });

  it('returns a no-op result when no candidate is usable', async () => {
    const root = await makeTempDir();
    const configPath = path.join(root, 'deck.json');
    const result = await migrateLegacyConfig({ configPath, candidates: [path.join(root, 'missing.json')] });
    assert.equal(result.migrated, false);
    assert.equal(result.source, null);
    await assert.rejects(fs.access(configPath));
  });
});

describe('window state bounds', () => {
  const workAreas = [{ x: 0, y: 0, width: 1920, height: 1040 }];

  it('restores visible bounds and the maximized flag', () => {
    const bounds = clampWindowBounds({ x: 200, y: 100, width: 1280, height: 800, maximized: true }, workAreas);
    assert.deepEqual(bounds, { x: 200, y: 100, width: 1280, height: 800, maximized: true });
  });

  it('centers an off-screen window on the primary display', () => {
    const bounds = clampWindowBounds({ x: -3000, y: 500, width: 1280, height: 800 }, workAreas);
    assert.equal(bounds.x, Math.round((1920 - 1280) / 2));
    assert.equal(bounds.y, Math.round((1040 - 800) / 2));
  });

  it('falls back to defaults for unusable sizes and clamps oversized windows', () => {
    const defaults = clampWindowBounds({}, workAreas);
    assert.equal(defaults.width, 1280);
    assert.equal(defaults.height, 820);
    assert.equal(defaults.x, Math.round((1920 - 1280) / 2));
    const oversized = clampWindowBounds({ width: 4000, height: 3000 }, workAreas);
    assert.equal(oversized.width, 1920);
    assert.equal(oversized.height, 1040);
  });

  it('keeps only the requested size when display information is unavailable', () => {
    const bounds = clampWindowBounds({ width: 900, height: 700, x: 10, y: 10 }, []);
    assert.deepEqual(bounds, { width: 900, height: 700, maximized: false });
  });

  it('defers the saved maximized state when a window starts hidden', () => {
    assert.deepEqual(planInitialMaximize({ maximized: true, reveal: false }), { applyNow: false, deferUntilShow: true });
    assert.deepEqual(planInitialMaximize({ maximized: true, reveal: true }), { applyNow: true, deferUntilShow: false });
    assert.deepEqual(planInitialMaximize({ maximized: false, reveal: true }), { applyNow: false, deferUntilShow: false });
  });

  it('keeps a deferred maximize when saving state before the window is shown', () => {
    assert.equal(resolveSavedMaximized({ isMaximized: false, pendingMaximize: true }), true);
    assert.equal(resolveSavedMaximized({ isMaximized: true, pendingMaximize: false }), true);
    assert.equal(resolveSavedMaximized({ isMaximized: false, pendingMaximize: false }), false);
  });

  it('writes identical state through the async and sync savers', async () => {
    const root = await makeTempDir();
    const asyncPath = path.join(root, 'async', 'window-state.json');
    const syncPath = path.join(root, 'sync', 'window-state.json');
    const state = { x: 10, y: 20, width: 1280, height: 800, maximized: true };
    await saveWindowState(asyncPath, state);
    saveWindowStateSync(syncPath, state);
    assert.deepEqual(await loadWindowState(syncPath), state);
    assert.equal(await fs.readFile(syncPath, 'utf8'), await fs.readFile(asyncPath, 'utf8'));
  });
});

describe('tray and autostart helpers', () => {
  it('detects the autostart launch flag', () => {
    assert.equal(shouldStartHidden(['MattDeck.exe', '--autostart']), true);
    assert.equal(shouldStartHidden(['MattDeck.exe']), false);
  });

  it('wires the macOS activate event, the Windows-only app id and the resolved close behavior into the main process', async () => {
    const source = await fs.readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
    assert.match(source, /app\.on\('activate', \(\) => showWindow\(\)\)/, 'the macOS Dock icon brings the window back');
    assert.match(source, /process\.platform === 'win32'\) app\.setAppUserModelId\(/, 'the app id is a guarded Windows-only call');
    assert.doesNotMatch(source, /^\s*app\.setAppUserModelId\(/m, 'no unguarded app id call remains');
    assert.match(source, /resolveCloseBehavior\(\{ closeToTray: desktopSettings\.closeToTray \}\)/, 'closing follows the saved choice and platform default');
    assert.match(source, /closeBehavior\(\) !== 'hide'[\s\S]*?app\.quit\(\)/, 'closing without a tray quits instead of hiding the window');
    assert.match(source, /onToggleCloseToTray: checked => \{ void patchDesktopSettings\(\{ closeToTray: checked \}\); \}/, 'the tray toggle persists the choice');
  });

  it('builds login item launch args for packaged and development runs', () => {
    assert.deepEqual(loginItemLaunchArgs({ packaged: true, repoRoot: 'D:/repo' }), ['--autostart']);
    assert.deepEqual(loginItemLaunchArgs({ packaged: false, repoRoot: 'D:/repo' }), ['D:/repo', '--autostart']);
  });

  it('resolves the macOS template tray icon on darwin and the colored app icon elsewhere', async () => {
    const appRoot = path.join('D:', 'repo');
    assert.equal(resolveTrayIconPath({ platform: 'darwin', appRoot }), path.join(appRoot, 'build', 'trayTemplate.png'));
    assert.equal(resolveTrayIconPath({ platform: 'win32', appRoot }), path.join(appRoot, 'build', 'icon.png'));
    assert.equal(resolveTrayIconPath({ platform: 'linux', appRoot }), path.join(appRoot, 'build', 'icon.png'));

    const source = await fs.readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
    assert.match(source, /resolveTrayIconPath\(\{ platform: process\.platform, appRoot \}\)/, 'the tray icon path follows the platform');
    assert.match(source, /setTemplateImage\(true\)/, 'macOS marks the tray image as a template icon');
  });

  it('builds the tray menu with open, autostart toggle, close-to-tray toggle, and quit wiring', () => {
    const calls = [];
    const template = buildTrayMenuTemplate({
      platform: 'win32',
      openAtLogin: true,
      closeToTray: true,
      onOpen: () => calls.push(['open']),
      onToggleAutostart: checked => calls.push(['autostart', checked]),
      onToggleCloseToTray: checked => calls.push(['closeToTray', checked]),
      onCheckForUpdates: () => calls.push(['checkUpdates']),
      onToggleAutoCheckUpdates: checked => calls.push(['autoCheckUpdates', checked]),
      onQuit: () => calls.push(['quit']),
    });
    assert.deepEqual(template.map(item => item.label ?? item.type), [
      '打开工作台', '开机自动启动', '关闭窗口时最小化到托盘', '调试模式（允许 Agent 接管界面）',
      'separator', '检查更新…', '自动检查更新', 'separator', '退出',
    ]);
    assert.equal(template[1].type, 'checkbox');
    assert.equal(template[1].checked, true);
    assert.equal(template[2].type, 'checkbox');
    assert.equal(template[2].checked, true);
    assert.equal(template[6].type, 'checkbox');
    assert.equal(template[6].checked, true);
    template[0].click();
    template[1].click({ checked: false });
    template[2].click({ checked: false });
    template[5].click();
    template[6].click({ checked: false });
    template[8].click();
    assert.deepEqual(calls, [['open'], ['autostart', false], ['closeToTray', false], ['checkUpdates'], ['autoCheckUpdates', false], ['quit']]);
  });

  it('wires the debug toggle and only shows the pending hint while intent and session disagree', () => {
    const calls = [];
    const pending = buildTrayMenuTemplate({
      platform: 'win32',
      openAtLogin: false,
      debugMode: true,
      debugPending: true,
      onToggleDebug: checked => calls.push(['debug', checked]),
    });
    assert.equal(pending[3].type, 'checkbox');
    assert.equal(pending[3].checked, true);
    assert.equal(pending[4].label, '调试模式将在重启后切换');
    assert.equal(pending[4].enabled, false);
    pending[3].click({ checked: true });
    assert.deepEqual(calls, [['debug', true]]);

    const settled = buildTrayMenuTemplate({ platform: 'win32', openAtLogin: false, debugMode: true, debugPending: false });
    assert.deepEqual(settled.map(item => item.label ?? item.type), [
      '打开工作台', '开机自动启动', '关闭窗口时最小化到托盘', '调试模式（允许 Agent 接管界面）',
      'separator', '检查更新…', '自动检查更新', 'separator', '退出',
    ]);
  });

  it('offers close-to-tray on every platform, hides the login item toggle where it cannot work, and defaults closing safely', () => {
    const calls = [];
    const linux = buildTrayMenuTemplate({
      platform: 'linux',
      locale: 'en',
      openAtLogin: true,
      closeToTray: false,
      onToggleAutostart: () => calls.push('autostart'),
      onToggleCloseToTray: checked => calls.push(['closeToTray', checked]),
      onQuit: () => calls.push('quit'),
    });
    assert.deepEqual(linux.map(item => item.label ?? item.type), [
      'Open Matt Deck',
      'Minimize to tray when the window is closed',
      'Debug mode (allow agents to control the UI)',
      'separator',
      'Check for updates…',
      'Automatically check for updates',
      'separator',
      'Quit',
    ]);
    assert.equal(linux[1].type, 'checkbox');
    assert.equal(linux[1].checked, false, 'Linux starts with closing = quit because its trays are not guaranteed');
    linux[1].click({ checked: true });
    linux[7].click();
    assert.deepEqual(calls, [['closeToTray', true], 'quit']);

    const mac = buildTrayMenuTemplate({ platform: 'darwin', locale: 'en', openAtLogin: true, closeToTray: true });
    assert.deepEqual(mac.map(item => item.label ?? item.type), [
      'Open Matt Deck',
      'Launch at login',
      'Minimize to tray when the window is closed',
      'Debug mode (allow agents to control the UI)',
      'separator',
      'Check for updates…',
      'Automatically check for updates',
      'separator',
      'Quit',
    ]);
    assert.equal(mac[2].checked, true, 'macOS closes to the tray: the Dock always offers a way back');
    // Omitting the flag falls back to the same default the close policy uses.
    assert.equal(buildTrayMenuTemplate({ platform: 'win32', locale: 'en' })[2].checked, true, 'the toggle default matches the Windows close default');
    assert.equal(buildTrayMenuTemplate({ platform: 'linux', locale: 'en' })[1].checked, false, 'the toggle default matches the Linux close default');

    assert.equal(resolveCloseBehavior({ platform: 'win32' }), 'hide');
    assert.equal(resolveCloseBehavior({ platform: 'darwin' }), 'hide');
    assert.equal(resolveCloseBehavior({ platform: 'linux' }), 'quit');
    assert.equal(resolveCloseBehavior({ platform: 'linux', closeToTray: true }), 'hide');
    assert.equal(resolveCloseBehavior({ platform: 'win32', closeToTray: false }), 'quit');
    assert.equal(resolveCloseBehavior({ platform: 'darwin', closeToTray: false }), 'quit');
    assert.equal(resolveCloseBehavior({ platform: 'win32', closeToTray: 'yes' }), 'hide', 'a non-boolean setting falls back to the platform default');
  });

  it('renders English and Chinese tray menus, app menus, and tray tooltips on demand', () => {
    const calls = [];
    const enTray = buildTrayMenuTemplate({
      locale: 'en',
      platform: 'win32',
      openAtLogin: true,
      closeToTray: true,
      debugMode: true,
      debugPending: true,
      onOpen: () => calls.push('open'),
      onToggleAutostart: checked => calls.push(['autostart', checked]),
      onToggleCloseToTray: checked => calls.push(['closeToTray', checked]),
      onToggleDebug: checked => calls.push(['debug', checked]),
      onQuit: () => calls.push('quit'),
    });
    assert.deepEqual(enTray.map(item => item.label ?? item.type), [
      'Open Matt Deck',
      'Launch at login',
      'Minimize to tray when the window is closed',
      'Debug mode (allow agents to control the UI)',
      'Debug mode changes after restart',
      'separator',
      'Check for updates…',
      'Automatically check for updates',
      'separator',
      'Quit',
    ]);
    enTray[0].click();
    enTray[1].click({ checked: false });
    enTray[2].click({ checked: false });
    enTray[3].click({ checked: true });
    enTray[9].click();
    assert.deepEqual(calls, ['open', ['autostart', false], ['closeToTray', false], ['debug', true], 'quit']);

    const zhTray = buildTrayMenuTemplate({ locale: 'zh-CN', platform: 'win32', openAtLogin: false });
    assert.deepEqual(zhTray.map(item => item.label ?? item.type), [
      '打开工作台', '开机自动启动', '关闭窗口时最小化到托盘', '调试模式（允许 Agent 接管界面）',
      'separator', '检查更新…', '自动检查更新', 'separator', '退出',
    ]);

    const availableTray = buildTrayMenuTemplate({ locale: 'en', platform: 'win32', updateVersion: '0.2.0', updateStatus: 'available', autoCheckUpdates: false });
    assert.equal(availableTray[5].label, 'Update available v0.2.0 (Download)');
    assert.equal(availableTray[6].checked, false);
    const downloadedTray = buildTrayMenuTemplate({ locale: 'zh-CN', platform: 'win32', updateVersion: '0.2.0', updateStatus: 'downloaded' });
    assert.equal(downloadedTray[5].label, '安装更新 v0.2.0');

    const enApp = buildAppMenuTemplate({ locale: 'en', packaged: false, platform: 'win32' });
    assert.deepEqual(enApp.map(item => item.label), ['File', 'Edit', 'View']);
    assert.deepEqual(enApp[0].submenu.map(item => item.label ?? item.type), ['Reload', 'separator', 'Quit']);
    assert.deepEqual(enApp[1].submenu.map(item => item.label ?? item.type), ['Undo', 'Redo', 'separator', 'Cut', 'Copy', 'Paste', 'Delete', 'separator', 'Select All']);
    assert.deepEqual(enApp[1].submenu.map(item => item.role ?? item.type), ['undo', 'redo', 'separator', 'cut', 'copy', 'paste', 'delete', 'separator', 'selectAll']);
    assert.deepEqual(enApp[2].submenu.map(item => item.label ?? item.type), ['Actual Size', 'Zoom In', 'Zoom Out', 'separator', 'Toggle Full Screen', 'Developer Tools']);

    const zhApp = buildAppMenuTemplate({ locale: 'zh-CN', packaged: true, platform: 'linux' });
    assert.deepEqual(zhApp.map(item => item.label), ['文件', '编辑', '视图']);
    assert.deepEqual(zhApp[1].submenu.map(item => item.label ?? item.type), ['撤销', '重做', 'separator', '剪切', '复制', '粘贴', '删除', 'separator', '全选']);
    assert.deepEqual(zhApp[2].submenu.map(item => item.label ?? item.type), ['实际大小', '放大', '缩小', 'separator', '全屏']);

    assert.equal(
      buildTrayTooltip({ locale: 'en', version: '0.1.0', buildStamp: '2026-12-21 10:00', debugActive: true, debugPort: 9222 }),
      'Matt Deck v0.1.0 · built 2026-12-21 10:00 · debugging :9222',
    );
    assert.equal(
      buildTrayTooltip({ locale: 'zh-CN', version: '0.1.0', buildStamp: '2026-12-21 10:00', debugActive: true, debugPort: 9222 }),
      'Matt 工作台 v0.1.0 · 构建 2026-12-21 10:00 · 调试中 :9222',
    );
    assert.equal(buildTrayTooltip({ locale: 'en', version: '0.1.0' }), 'Matt Deck v0.1.0');
  });

  it('builds platform-aware app menus: CmdOrCtrl shortcuts, an Edit menu with standard roles, and the macOS app menu', () => {
    const calls = [];
    for (const platform of ['win32', 'darwin', 'linux']) {
      const template = buildAppMenuTemplate({ locale: 'en', platform, onReload: () => calls.push('reload') });
      const file = template[platform === 'darwin' ? 1 : 0];
      assert.equal(file.label, 'File', platform);
      assert.equal(file.submenu[0].accelerator, 'CmdOrCtrl+R', platform);
      file.submenu[0].click();
      const edit = template.find(item => item.label === 'Edit');
      assert.deepEqual(edit.submenu.filter(item => item.role).map(item => item.role), platform === 'darwin'
        ? ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']
        : ['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll'], platform);
      // Role items carry no explicit accelerator so Electron's Cmd/Ctrl defaults apply.
      assert.ok(edit.submenu.every(item => item.type === 'separator' || item.accelerator === undefined), platform);
    }
    const windows = buildAppMenuTemplate({ locale: 'en', platform: 'win32', onQuit: () => calls.push('quit') });
    assert.equal(windows[0].submenu.at(-1).accelerator, 'CmdOrCtrl+Q');
    windows[0].submenu.at(-1).click();
    const mac = buildAppMenuTemplate({ locale: 'en', platform: 'darwin' });
    assert.equal(mac[0].role, 'appMenu', 'macOS leads with the system app menu, which owns Quit');
    assert.deepEqual(mac[1].submenu.map(item => item.label), ['Reload'], 'File must not duplicate the app menu Quit');
    assert.deepEqual(buildAppMenuTemplate({ locale: 'en', platform: 'linux' })[0].submenu.at(-1).accelerator, 'CmdOrCtrl+Q');
    assert.deepEqual(calls, ['reload', 'reload', 'reload', 'quit']);
  });
});

describe('debug mode helpers', () => {
  it('reads the session truth from the parsed command line', () => {
    const commandLine = switches => ({ hasSwitch: name => switches.includes(name) });
    assert.equal(isDebugActive(commandLine(['--remote-debugging-port'])), true);
    assert.equal(isDebugActive(commandLine([])), false);
    assert.equal(isDebugActive(null), false);
  });

  it('rebuilds relaunch args by adding or removing the debug switch only', () => {
    assert.deepEqual(buildRelaunchArgs(['D:/repo', '--autostart'], true), ['D:/repo', '--autostart', debugSwitch()]);
    assert.deepEqual(buildRelaunchArgs(['--autostart', debugSwitch()], false), ['--autostart']);
    assert.deepEqual(buildRelaunchArgs(['--remote-debugging-port=9999'], true), [debugSwitch()]);
    assert.deepEqual(buildRelaunchArgs(undefined, false), []);
  });
});

describe('desktop settings store', () => {
  it('round-trips debug mode and falls back to defaults on missing or broken files', async () => {
    const dir = await makeTempDir();
    const file = desktopSettingsPathFor(dir);
    assert.equal(file, path.join(dir, 'desktop-settings.json'));
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false });

    await fs.writeFile(file, 'not json', 'utf8');
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false });

    await saveDesktopSettings(file, { debugMode: true });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: true });
    const onDisk = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(onDisk.debugMode, true);

    await saveDesktopSettings(file, { debugMode: false, locale: 'en' });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false, locale: 'en' });

    await saveDesktopSettings(file, { debugMode: false, locale: 'zh-CN' });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false, locale: 'zh-CN' });

    await saveDesktopSettings(file, { debugMode: false, locale: 'invalid-locale' });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false });
  });

  it('keeps an explicit close-to-tray choice and drops a malformed one so the platform default applies', async () => {
    const file = desktopSettingsPathFor(await makeTempDir());
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false }, 'an unset choice follows the platform default');
    await saveDesktopSettings(file, { debugMode: false, closeToTray: false });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false, closeToTray: false });
    await saveDesktopSettings(file, { debugMode: false, closeToTray: true });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false, closeToTray: true });
    await fs.writeFile(file, '{"debugMode": false, "closeToTray": "yes"}', 'utf8');
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false });
  });

  it('normalizes autoCheckUpdates and skippedUpdateVersion without polluting defaults', async () => {
    const file = desktopSettingsPathFor(await makeTempDir());
    await saveDesktopSettings(file, { debugMode: false, autoCheckUpdates: false, skippedUpdateVersion: '0.2.0' });
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false, autoCheckUpdates: false, skippedUpdateVersion: '0.2.0' });
    await fs.writeFile(file, '{"debugMode": false, "autoCheckUpdates": "no", "skippedUpdateVersion": "   "}', 'utf8');
    assert.deepEqual(await loadDesktopSettings(file), { debugMode: false });
  });
});

describe('desktop protocol handler', () => {
  const route = async input => ({ status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ echoed: input.pathname, method: input.method }) });
  const handler = createProtocolHandler(route);

  function fakeRequest(url, { method = 'GET', body = '', initiatorOrigin } = {}) {
    return { url, method, headers: new Headers(), initiatorOrigin, text: async () => body };
  }

  it('accepts app://matt requests and forwards the decoded path', async () => {
    assert.equal(isInternalUrl('app://matt/project/abc'), true);
    assert.equal(isInternalUrl('https://matt'), false);
    const response = await handler(fakeRequest('app://matt/api/deck', { initiatorOrigin: 'app://matt' }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).echoed, '/api/deck');
  });

  it('rejects foreign origins and foreign schemes', async () => {
    const foreignOrigin = await handler(fakeRequest('app://matt/api/deck', { initiatorOrigin: 'https://evil.example' }));
    assert.equal(foreignOrigin.status, 403);
    const foreignScheme = await handler(fakeRequest('https://matt/api/deck'));
    assert.equal(foreignScheme.status, 404);
  });

  it('forwards POST bodies to the router', async () => {
    const response = await handler(fakeRequest('app://matt/api/projects', { method: 'POST', body: '{"root":"D:/x"}' }));
    const payload = await response.json();
    assert.equal(payload.method, 'POST');
  });

  it('forwards Accept-Language to the router and localizes foreign-origin errors', async () => {
    const seen = [];
    const localizedHandler = createProtocolHandler(async input => {
      seen.push(input);
      return { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true }) };
    }, { getDefaultLocale: () => 'zh-CN' });
    const enReq = fakeRequest('app://matt/api/deck', { initiatorOrigin: 'app://matt' });
    enReq.headers.set('accept-language', 'en-US,en;q=0.9');
    assert.equal((await localizedHandler(enReq)).status, 200);
    assert.equal(seen[0].acceptLanguage, 'en-US,en;q=0.9');

    const zhForbidden = await localizedHandler(fakeRequest('app://matt/api/deck', { initiatorOrigin: 'https://evil.example' }));
    assert.equal(zhForbidden.status, 403);
    assert.deepEqual(await zhForbidden.json(), { error: '仅接受工作台自身访问' });

    const enForbidden = await localizedHandler(fakeRequest('app://matt/api/deck', { initiatorOrigin: 'https://evil.example' }));
    assert.equal(enForbidden.status, 403);
    assert.deepEqual(await enForbidden.json(), { error: '仅接受工作台自身访问' });

    const enHeaderReq = fakeRequest('app://matt/api/deck', { initiatorOrigin: 'https://evil.example' });
    enHeaderReq.headers.set('accept-language', 'en');
    assert.deepEqual(await (await localizedHandler(enHeaderReq)).json(), { error: 'Only requests from Matt Deck are accepted' });
  });
});

describe('desktop actions security and terminal fallback', () => {
  it('authorizes registered project directories, project markdown files, and handoffs while rejecting outside/non-md targets', async () => {
    const root = await makeTempDir();
    const projectDir = path.join(root, 'proj');
    const outsideDir = path.join(root, 'outside');
    await fs.mkdir(path.join(projectDir, 'docs'), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const insideMd = path.join(projectDir, 'docs', 'spec.md');
    const insideTxt = path.join(projectDir, 'docs', 'note.txt');
    const outsideMd = path.join(outsideDir, 'secret.md');
    const handoffMd = path.join(outsideDir, 'handoff.md');
    await fs.writeFile(insideMd, '# spec\n', 'utf8');
    await fs.writeFile(insideTxt, 'plain text\n', 'utf8');
    await fs.writeFile(outsideMd, '# outside\n', 'utf8');
    await fs.writeFile(handoffMd, '# handoff\n', 'utf8');

    const config = {
      projects: [{ id: 'p1', root: projectDir }],
      handoffs: [{ id: 'h1', file: handoffMd }],
    };

    assert.equal(await resolveAllowedTarget(config, projectDir, 'folder'), projectDir);
    assert.equal(await resolveAllowedTarget(config, path.join(projectDir, 'docs'), 'terminal'), path.join(projectDir, 'docs'));
    assert.equal(await resolveAllowedTarget(config, insideMd, 'reveal'), insideMd);
    assert.equal(await resolveAllowedTarget(config, insideMd, 'open-markdown'), insideMd);
    assert.equal(await resolveAllowedTarget(config, handoffMd, 'open-markdown'), handoffMd);

    await assert.rejects(() => resolveAllowedTarget(config, outsideDir, 'folder'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(config, outsideMd, 'reveal'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(config, insideTxt, 'open-markdown'), /仅允许打开 Markdown 文档/);
    await assert.rejects(() => resolveAllowedTarget(config, insideMd, 'folder'), /有效目录/);

    const escapeLink = path.join(projectDir, 'docs', 'escape.md');
    let symlinkCreated = false;
    try {
      await fs.symlink(outsideMd, escapeLink);
      symlinkCreated = true;
    } catch {}
    if (symlinkCreated) {
      await assert.rejects(() => resolveAllowedTarget(config, escapeLink, 'open-markdown'), /超出已登记项目范围/);
    }
  });

  it('allows revealing and opening markdown inside the system skill root while keeping other modes restricted', async () => {
    const root = await makeTempDir();
    const skillRoot = path.join(root, 'skills');
    const skillDir = path.join(skillRoot, 'tdd');
    const outsideDir = path.join(root, 'outside');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const skillMd = path.join(skillDir, 'SKILL.md');
    const outsideMd = path.join(outsideDir, 'note.md');
    await fs.writeFile(skillMd, '---\nname: tdd\n---\n', 'utf8');
    await fs.writeFile(outsideMd, '# outside\n', 'utf8');

    const config = { projects: [], handoffs: [] };

    assert.equal(await resolveAllowedTarget(config, skillMd, 'open-markdown', { skillRoot }), skillMd, 'skill markdown opens without a registered project');
    assert.equal(await resolveAllowedTarget(config, skillMd, 'reveal', { skillRoot }), skillMd, 'skill file reveals without a registered project');
    await assert.rejects(() => resolveAllowedTarget(config, skillDir, 'folder', { skillRoot }), /超出已登记项目范围/, 'skill directories still refuse folder actions');
    await assert.rejects(() => resolveAllowedTarget(config, outsideMd, 'open-markdown', { skillRoot }), /超出已登记项目范围/, 'outside markdown stays rejected');
    await assert.rejects(() => resolveAllowedTarget(config, skillMd, 'open-markdown', { skillRoot: path.join(root, 'no-such-dir') }), /超出已登记项目范围/, 'missing skill root grants nothing');
  });

  it('authorizes handoff files discovered directly in the OS temp directory without registration', async () => {
    const direct = path.join(os.tmpdir(), 'auto-' + randomUUID() + '-交接.md');
    const notes = path.join(os.tmpdir(), 'notes-auto-' + randomUUID() + '.md');
    await fs.writeFile(direct, '# 临时交接文档\n', 'utf8');
    await fs.writeFile(notes, '# 普通笔记\n\n正文提到 handoff 和交接。\n', 'utf8');
    try {
      const config = { projects: [], handoffs: [] };
      const expectedDirect = await fs.realpath(direct);
      assert.equal(await resolveAllowedTarget(config, direct, 'open-markdown'), expectedDirect);
      assert.equal(await resolveAllowedTarget(config, direct, 'reveal'), expectedDirect);
      await assert.rejects(() => resolveAllowedTarget(config, notes, 'open-markdown'), /超出已登记项目范围/);
      await assert.rejects(() => resolveAllowedTarget(config, notes, 'reveal'), /超出已登记项目范围/);
    } finally {
      await fs.rm(direct, { force: true });
      await fs.rm(notes, { force: true });
    }
  });

  it('builds Windows terminal candidates with escaped single quotes and spaces', () => {
    const dir = "D:\\Local Dev\\Bob's Project";
    const candidates = buildTerminalCandidates(dir, 'win32');
    assert.equal(candidates[0].command, 'wt.exe');
    assert.deepEqual(candidates[0].args, ['-d', dir]);
    assert.equal(candidates[1].command, 'powershell.exe');
    assert.equal(candidates[1].args[2], "Set-Location -LiteralPath 'D:\\Local Dev\\Bob''s Project'");
    assert.equal(candidates[2].command, 'cmd.exe');
    assert.deepEqual(candidates[2].args, ['/K', 'cd', '/d', dir]);
    assert.deepEqual(buildTerminalCandidates(dir, 'freebsd'), []);
  });

  it('builds macOS terminal candidates through `open`, preferring iTerm2 and verified by exit code', () => {
    const dir = '/Users/dev/My Project';
    // `open` itself always starts, so only its exit code tells whether the app existed.
    assert.deepEqual(buildTerminalCandidates(dir, 'darwin'), [
      { command: 'open', args: ['-a', 'iTerm', dir], verifyExit: true },
      { command: 'open', args: ['-a', 'Terminal', dir], verifyExit: true },
    ]);
  });

  it('builds Linux terminal candidates from the distro default down to xterm, each pinned to the directory', () => {
    const dir = '/home/dev/my project';
    const candidates = buildTerminalCandidates(dir, 'linux');
    // Missing binaries fail at spawn, so the chain walks until one exists.
    assert.deepEqual(candidates.map(candidate => candidate.command), [
      'x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'alacritty', 'kitty', 'xterm',
    ]);
    assert.deepEqual(candidates.map(candidate => candidate.args), [
      // The alternatives symlink targets an unknown terminal and xterm rejects
      // unknown long options; both inherit the spawn cwd instead.
      [],
      ['--working-directory', dir],
      ['--workdir', dir],
      [`--working-directory=${dir}`],
      ['--working-directory', dir],
      ['--directory', dir],
      [],
    ]);
    assert.ok(candidates.every(candidate => !candidate.verifyExit));
  });

  it('falls back from wt.exe error to powershell.exe without throwing', async () => {
    const attempted = [];
    let unrefCalled = false;
    const fakeSpawn = command => {
      attempted.push(command);
      const child = new EventEmitter();
      child.unref = () => { unrefCalled = true; };
      queueMicrotask(() => {
        if (command === 'wt.exe') child.emit('error', new Error('ENOENT'));
        else child.emit('spawn');
      });
      return child;
    };

    const result = await launchTerminal('C:/Projects/matt-deck', { platform: 'win32', spawnImpl: fakeSpawn });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(attempted, ['wt.exe', 'powershell.exe']);
    assert.equal(unrefCalled, true);
  });

  it('walks the Linux chain past missing binaries and reports failure when none launch', async () => {
    const attempted = [];
    const fakeSpawn = command => {
      attempted.push(command);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => {
        if (command === 'x-terminal-emulator' || command === 'gnome-terminal') child.emit('error', new Error('ENOENT'));
        else child.emit('spawn');
      });
      return child;
    };
    const result = await launchTerminal('/home/dev/proj', { platform: 'linux', spawnImpl: fakeSpawn });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(attempted, ['x-terminal-emulator', 'gnome-terminal', 'konsole']);

    const none = () => {
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('error', new Error('ENOENT')));
      return child;
    };
    assert.deepEqual(
      await launchTerminal('/home/dev/proj', { platform: 'linux', spawnImpl: none, locale: 'en' }),
      { ok: false, error: 'Unable to launch a local terminal' },
    );
  });

  it('falls from a missing iTerm2 to Terminal by checking the `open` exit code on macOS', async () => {
    const attempted = [];
    const fakeSpawn = (command, args) => {
      attempted.push(args[1]);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => {
        child.emit('spawn');
        // `open` starts fine but exits non-zero when the target app is not installed.
        child.emit('exit', args[1] === 'iTerm' ? 1 : 0);
      });
      return child;
    };
    const result = await launchTerminal('/Users/dev/proj', { platform: 'darwin', spawnImpl: fakeSpawn });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(attempted, ['iTerm', 'Terminal']);
  });

  it('wraps shell actions safely via createDesktopActions', async () => {
    const root = await makeTempDir();
    const mdFile = path.join(root, 'README.md');
    await fs.writeFile(mdFile, '# readme\n', 'utf8');
    const calls = [];
    const actions = createDesktopActions({
      readConfigImpl: async () => ({ projects: [{ id: 'p1', root }], handoffs: [] }),
      shellImpl: {
        openPath: async target => {
          calls.push(['openPath', target]);
          return '';
        },
        showItemInFolder: target => {
          calls.push(['showItemInFolder', target]);
        },
      },
      launchTerminalImpl: async target => {
        calls.push(['terminal', target]);
        return { ok: true };
      },
    });

    assert.deepEqual(await actions.openFolder(root), { ok: true });
    assert.deepEqual(await actions.openTerminal(root), { ok: true });
    assert.deepEqual(await actions.revealFile(mdFile), { ok: true });
    assert.deepEqual(await actions.openFile(mdFile), { ok: true });
    assert.deepEqual(calls, [
      ['openPath', root],
      ['terminal', root],
      ['showItemInFolder', mdFile],
      ['openPath', mdFile],
    ]);

    const denied = await actions.openFile(path.join(root, 'package.json'));
    assert.equal(denied.ok, false);
  });

  it('resolves the skill root dynamically for shell actions as config or getSkillRoot changes', async () => {
    const root = await makeTempDir();
    const skillsA = path.join(root, 'skills-a');
    const skillsB = path.join(root, 'skills-b');
    await fs.mkdir(path.join(skillsA, 'tdd'), { recursive: true });
    await fs.mkdir(path.join(skillsB, 'tdd'), { recursive: true });
    const skillA = path.join(skillsA, 'tdd', 'SKILL.md');
    const skillB = path.join(skillsB, 'tdd', 'SKILL.md');
    await fs.writeFile(skillA, '---\nname: tdd-a\n---\n', 'utf8');
    await fs.writeFile(skillB, '---\nname: tdd-b\n---\n', 'utf8');

    const config = { projects: [], handoffs: [], skillRoot: skillsA };
    const actions = createDesktopActions({
      readConfigImpl: async () => config,
      shellImpl: { openPath: async () => '', showItemInFolder: () => {} },
    });

    assert.deepEqual(await actions.openFile(skillA), { ok: true }, 'current configured skill root is allowed');
    assert.equal((await actions.openFile(skillB)).ok, false, 'another skill root stays out of bounds');

    config.skillRoot = skillsB;
    assert.deepEqual(await actions.openFile(skillB), { ok: true }, 'switching config updates the whitelist');
    assert.equal((await actions.openFile(skillA)).ok, false, 'the previous skill root is revoked');

    const seenConfigs = [];
    const withGetter = createDesktopActions({
      readConfigImpl: async () => config,
      shellImpl: { openPath: async () => '', showItemInFolder: () => {} },
      getSkillRoot: async current => {
        seenConfigs.push(current);
        return skillsA;
      },
    });
    assert.deepEqual(await withGetter.openFile(skillA), { ok: true }, 'getSkillRoot overrides the config lookup');
    assert.equal((await withGetter.openFile(skillB)).ok, false);
    assert.equal(seenConfigs.length, 2);
    assert.equal(seenConfigs[0].skillRoot, skillsB);
  });
});

describe('desktop bilingual shell actions and acceptance errors', () => {
  it('returns English target validation and terminal errors on demand', async () => {
    const root = await makeTempDir();
    const projectDir = path.join(root, 'proj');
    const outsideDir = path.join(root, 'outside');
    await fs.mkdir(projectDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const txt = path.join(projectDir, 'note.txt');
    await fs.writeFile(txt, 'plain', 'utf8');
    const config = { projects: [{ id: 'p1', root: projectDir }], handoffs: [] };

    await assert.rejects(() => resolveAllowedTarget(config, '', 'folder', { locale: 'en' }), /Target path must not be empty/);
    await assert.rejects(() => resolveAllowedTarget(config, path.join(root, 'missing'), 'folder', { locale: 'en' }), /Target does not exist/);
    await assert.rejects(() => resolveAllowedTarget(config, outsideDir, 'folder', { locale: 'en' }), /Path is outside registered projects/);
    await assert.rejects(() => resolveAllowedTarget(config, txt, 'open-markdown', { locale: 'en' }), /Only Markdown documents can be opened/);
    await assert.rejects(() => resolveAllowedTarget(config, projectDir, 'open-markdown', { locale: 'en' }), /Target is not a valid file/);
    await assert.rejects(() => resolveAllowedTarget(config, projectDir, 'bogus', { locale: 'en' }), /Unsupported action type/);

    const unsupported = await launchTerminal(root, { platform: 'freebsd', locale: 'en' });
    assert.deepEqual(unsupported, { ok: false, error: 'Quick terminal launch is not supported on this system yet' });
    const failingSpawn = () => { throw new Error('ENOENT'); };
    const failed = await launchTerminal(root, { platform: 'win32', spawnImpl: failingSpawn, locale: 'en' });
    assert.deepEqual(failed, { ok: false, error: 'Unable to launch a local terminal' });
  });

  it('follows getLocale dynamically for shell actions and keeps acceptance file records canonical in English mode', async () => {
    const root = await makeTempDir();
    const projectDir = path.join(root, 'proj');
    const outsideDir = path.join(root, 'outside');
    const ticketDir = path.join(projectDir, '.scratch', 'feat', 'issues');
    await fs.mkdir(ticketDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const ticketRel = '.scratch/feat/issues/01-review.md';
    const ticketAbs = path.join(projectDir, ticketRel);
    const original = '# Review export\n\n**Status:** awaiting-human-acceptance\n\n## Acceptance Criteria\n\n- [x] Matches UI\n';
    await fs.writeFile(ticketAbs, original, 'utf8');
    let current = 'en';
    const actions = createDesktopActions({
      readConfigImpl: async () => ({ projects: [{ id: 'p1', root: projectDir }], handoffs: [] }),
      shellImpl: { openPath: async () => '', showItemInFolder: () => {} },
      getLocale: () => current,
    });

    const denied = await actions.openFolder(outsideDir);
    assert.deepEqual(denied, { ok: false, error: 'Path is outside registered projects' });
    current = 'zh-CN';
    assert.deepEqual(await actions.openFolder(outsideDir), { ok: false, error: '路径超出已登记项目范围' });

    current = 'en';
    const stale = await actions.acceptTicket({ projectId: 'p1', path: ticketRel, sourceRevision: '0'.repeat(64) });
    assert.deepEqual(stale, { ok: false, code: 'stale', error: 'Ticket changed on disk; refresh and review acceptance again.' });

    const revision = createHash('sha256').update(original).digest('hex');
    assert.deepEqual(await actions.acceptTicket({ projectId: 'p1', path: ticketRel, sourceRevision: revision, note: 'Verified' }), { ok: true });
    const saved = await fs.readFile(ticketAbs, 'utf8');
    assert.match(saved, /## 人工验收记录\r?\n\r?\n- 人工验收通过（Matt 工作台 · \d{4}-\d{2}-\d{2}T[\d:.]+Z）：Verified\r?\n$/, 'Markdown record markers stay canonical');
    const catalog = await projectCatalog({ id: 'p1', root: projectDir });
    assert.equal(catalog.features[0].issues[0].complete, true, 'catalog parses the accepted ticket written in en mode');
  });
});

describe('desktop local update script helpers', () => {
  it('resolves the expected NSIS installer path under release/', () => {
    const installer = resolveInstallerPath({ repoRoot: 'C:/Projects/matt-deck', version: '0.1.0' });
    assert.equal(installer, path.join('C:/Projects/matt-deck', 'release', 'MattDeck Setup 0.1.0.exe'));
  });

  it('parses Windows tasklist CSV output and ignores localized empty notices', () => {
    const csv = [
      '"MattDeck.exe","46576","Console","1","45,120 K"',
      '"Other.exe","1234","Console","1","10,000 K"',
      '"MattDeck.exe","48664","Console","1","80,000 K"',
    ].join('\r\n');
    assert.deepEqual(parseTasklistCsv(csv, 'MattDeck.exe'), [46576, 48664]);
    assert.deepEqual(parseTasklistCsv('信息: 没有运行的任务匹配指定标准。', 'MattDeck.exe'), []);
    assert.deepEqual(parseTasklistCsv('INFO: No tasks are running which match the specified criteria.', 'MattDeck.exe'), []);
  });

  it('parses CLI flags for skip-build, auto-close, and the prompt modes', () => {
    const quiet = { openDir: false, waitPrompt: false };
    assert.deepEqual(parseCliArgs([]), { skipBuild: false, autoClose: false, noPrompt: false, ...quiet });
    assert.deepEqual(parseCliArgs(['--skip-build', '--auto-close']), { skipBuild: true, autoClose: true, noPrompt: false, ...quiet });
    assert.deepEqual(parseCliArgs(['--no-prompt']), { skipBuild: false, autoClose: false, noPrompt: true, ...quiet });
    assert.deepEqual(parseCliArgs(['--open-dir']), { skipBuild: false, autoClose: false, noPrompt: false, openDir: true, waitPrompt: false });
    assert.deepEqual(parseCliArgs(['--wait-prompt']), { skipBuild: false, autoClose: false, noPrompt: false, openDir: false, waitPrompt: true });
  });

  it('builds VBScript prompt/launch scripts across running/idle/autoClose modes', () => {
    const installerPath = "C:\\Projects\\matt-deck\\release\\MattDeck Setup 0.1.0.exe";
    const promptScript = buildUpdatePromptVbs({
      installerPath,
      version: '0.1.0',
      builtAt: '2026-12-07 15:40',
      runningCount: 2,
      autoClose: false,
    });
    assert.match(promptScript, /MsgBox/);
    assert.match(promptScript, /构建于 2026-12-07 15:40/);
    assert.match(promptScript, /taskkill \/F \/IM MattDeck\.exe/);
    assert.match(promptScript, /shell\.Run """" & installer & """"/);
    assert.match(promptScript, /explorer\.exe \/select,/);

    const autoScript = buildUpdatePromptVbs({
      installerPath,
      version: '0.1.0',
      runningCount: 2,
      autoClose: true,
    });
    assert.doesNotMatch(autoScript, /MsgBox/);
    assert.match(autoScript, /taskkill \/F \/IM MattDeck\.exe/);

    const idleScript = buildUpdatePromptVbs({
      installerPath,
      version: '0.1.0',
      runningCount: 0,
      autoClose: false,
    });
    assert.doesNotMatch(idleScript, /MsgBox/);
    assert.doesNotMatch(idleScript, /taskkill/);
    assert.match(idleScript, /shell\.Run """" & installer & """"/);
  });

  it('has the prompt clean up after itself on every answer, since nothing waits on it', () => {
    const installerPath = 'C:\\Projects\\matt-deck\\release\\MattDeck Setup 0.1.0.exe';
    const shortcut = 'C:\\Temp\\mattdeck-update-prompt-1-2.lnk';
    for (const runningCount of [0, 2]) {
      const script = buildUpdatePromptVbs({ installerPath, version: '0.1.0', runningCount, cleanupFiles: [shortcut] });
      // Answered "not now" falls through to the cleanup instead of quitting early.
      assert.doesNotMatch(script, /WScript\.Quit/);
      assert.match(script, /fso\.DeleteFile WScript\.ScriptFullName, True/);
      assert.match(script, /fso\.DeleteFile "C:\\Temp\\mattdeck-update-prompt-1-2\.lnk", True/);
      const cleanup = script.indexOf('fso.DeleteFile');
      const start = script.indexOf('shell.Run """" & installer & """"');
      const branch = script.indexOf('End If', script.indexOf('If choice <> vbYes Then'));
      assert.ok(cleanup > start && cleanup > branch, 'cleanup comes after the installer start and the whole question branch');
      // A failed start is handled inside the script: the caller no longer sees an exit code.
      assert.match(script, /On Error Resume Next\r?\n\s*shell\.Run """" & installer & """"/);
      assert.match(script, /If Err\.Number <> 0 Then\r?\n\s*Err\.Clear\r?\n\s*shell\.Run "explorer\.exe \/select,/);
    }
    assert.equal(buildShortcutVbs({
      shortcutPath: 'C:\\Temp\\a.lnk', targetPath: 'C:\\Windows\\System32\\wscript.exe',
      arguments: '"C:\\Temp\\a.vbs"', workingDirectory: 'C:\\Temp',
    }).includes('shortcut.TargetPath = "C:\\Windows\\System32\\wscript.exe"'), true);
    assert.equal(shortcutPathFor('C:\\Temp\\mattdeck-update-prompt-1-2.vbs'), 'C:\\Temp\\mattdeck-update-prompt-1-2.lnk');
  });

  it('tells a dialog still waiting from one whose host died', () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 1_000_000_000_000;
    const entries = [
      { name: 'mattdeck-update-prompt-1-1.vbs', isFile: true, mtimeMs: now - 60_000 },
      { name: 'mattdeck-update-prompt-2-2.vbs', isFile: true, mtimeMs: now - day - 1 },
      { name: 'mattdeck-update-prompt-3-3.lnk', isFile: true, mtimeMs: now - day - 1 },
      { name: 'mattdeck-update-prompt-4-4.vbs', isFile: false, mtimeMs: now },
      { name: 'mattdeck-update-launch-5-5.vbs', isFile: true, mtimeMs: now - day - 1 },
      { name: 'other.vbs', isFile: true, mtimeMs: now },
    ];
    assert.deepEqual(classifyPromptFiles(entries, now), {
      stale: ['mattdeck-update-prompt-2-2.vbs'],
      pending: ['mattdeck-update-prompt-1-1.vbs'],
    });
  });

  it('starts a script through Explorer, outside this process tree', { skip: process.platform !== 'win32' }, async () => {
    // Stands in for the prompt: no window, just proof that Explorer ran it.
    const marker = path.join(os.tmpdir(), `mattdeck-launch-test-${process.pid}-${Date.now()}.txt`);
    const vbsPath = writeScript('mattdeck-update-launch-test-',
      `Dim fso: Set fso = CreateObject("Scripting.FileSystemObject")\r\nfso.CreateTextFile("${marker.replaceAll('"', '""')}", True).Close\r\n`);
    try {
      assert.deepEqual(launchDetachedPrompt(vbsPath), { ok: true });
      const until = Date.now() + 15000;
      while (!existsSync(marker) && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.ok(existsSync(marker), 'Explorer started the script');
    } finally {
      // The host that ran the script lets go of its files a moment after it writes them.
      for (const file of [vbsPath, shortcutPathFor(vbsPath), marker]) {
        for (let attempt = 0; attempt < 30; attempt++) {
          try {
            rmSync(file, { force: true });
            break;
          } catch (error) {
            if (!['EBUSY', 'EPERM'].includes(error.code) || attempt === 29) throw error;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
      }
    }
  });

  it('encodes VBScript files with a UTF-16 LE BOM so WSH reads Chinese correctly', () => {
    const buffer = encodeVbsFile('Dim x: x = "调试"');
    assert.equal(buffer[0], 0xff);
    assert.equal(buffer[1], 0xfe);
    assert.equal(buffer.subarray(2).toString('utf16le'), 'Dim x: x = "调试"');
  });
});

describe('authorized mounts: desktop actions and project watching', () => {
  const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitFor = async (predicate, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(20);
    }
  };

  // A project whose docs and tracker root are directory links to a tree
  // outside it, next to a sibling link to the same target, a code link and
  // second-level escapes inside the mounts. Mirrors a multi-root mounted
  // workspace layout.
  async function mountedFixture() {
    const base = await makeTempDir('matt-deck-desktop-mounts-');
    const root = path.join(base, 'root');
    const outside = path.join(base, 'external-target');
    const write = async (relative, content) => {
      await fs.mkdir(path.dirname(path.join(outside, relative)), { recursive: true });
      await fs.writeFile(path.join(outside, relative), content, 'utf8');
    };
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(path.join(root, 'team-inbox'));
    await fs.writeFile(path.join(root, 'README.md'), '# 项目说明\n', 'utf8');

    await write('docs/agents/issue-tracker.md', '# 任务跟踪配置\n\n- 收件箱：`team-inbox`\n');
    await write('docs/agents/domain.md', '# 领域文档配置\n');
    await write('docs/research/r.md', '---\ntitle: 调研\ntype: research\n---\n# 调研\n');
    await write('docs/plain.txt', 'plain text\n');
    await write('scratch/feat/spec.md', '# 挂载内特性\n');
    await write('scratch/feat/issues/01-a.md', '# 票甲\n');
    await write('code/Engine.cs', 'class Engine {}\n');
    await write('secret/escape.md', '# 逃逸目标\n');
    await fs.mkdir(path.join(outside, 'secret', 'escape'), { recursive: true });
    // Second-level escapes inside the mounts: a directory link in the tracker
    // root and a file link in docs, both pointing outside the mount real root.
    await fs.symlink(path.join(outside, 'secret', 'escape'), path.join(outside, 'scratch', 'escaped'), dirLink);
    let fileLeakCreated = false;
    try {
      await fs.symlink(path.join(outside, 'secret', 'escape.md'), path.join(outside, 'docs', 'leak.md'), 'file');
      fileLeakCreated = true;
    } catch {
      // Windows file symlinks need privileges; junctions cover the boundary.
    }

    await fs.symlink(path.join(outside, 'docs'), path.join(root, 'docs'), dirLink);
    await fs.symlink(path.join(outside, 'scratch'), path.join(root, '.scratch'), dirLink);
    await fs.symlink(path.join(outside, 'docs'), path.join(root, 'other'), dirLink);
    await fs.symlink(path.join(outside, 'code'), path.join(root, 'CodeRepo'), dirLink);
    return { base, root, outside, fileLeakCreated };
  }

  it('authorizes all four action modes inside registered mounts for logical and real inputs, and keeps every reverse rule', async () => {
    const { root, outside, fileLeakCreated } = await mountedFixture();
    const docsReal = await fs.realpath(path.join(outside, 'docs'));
    const trackerLogical = path.join(root, 'docs', 'agents', 'issue-tracker.md');
    const trackerReal = await fs.realpath(trackerLogical);
    const config = { projects: [{ id: 'p1', root, allowedLinks: ['docs', '.scratch'] }], handoffs: [] };

    // Logical project-relative inputs resolve to the real target.
    assert.equal(await resolveAllowedTarget(config, path.join(root, 'docs'), 'folder'), docsReal);
    assert.equal(await resolveAllowedTarget(config, path.join(root, 'docs'), 'terminal'), docsReal);
    assert.equal(await resolveAllowedTarget(config, path.join(root, 'docs', 'agents'), 'reveal'), await fs.realpath(path.join(root, 'docs', 'agents')));
    assert.equal(await resolveAllowedTarget(config, trackerLogical, 'reveal'), trackerReal);
    assert.equal(await resolveAllowedTarget(config, trackerLogical, 'open-markdown'), trackerReal);
    assert.equal(await resolveAllowedTarget(config, path.join(root, '.scratch', 'feat'), 'folder'), await fs.realpath(path.join(outside, 'scratch', 'feat')));

    // Real-path inputs (an already-resolved caller) are admitted too.
    assert.equal(await resolveAllowedTarget(config, docsReal, 'folder'), docsReal);
    assert.equal(await resolveAllowedTarget(config, trackerReal, 'open-markdown'), trackerReal);

    // A sibling link to the same target, and an unrelated code link, stay out.
    await assert.rejects(() => resolveAllowedTarget(config, path.join(root, 'other'), 'folder'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(config, path.join(root, 'other', 'plain.txt'), 'reveal'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(config, path.join(root, 'CodeRepo'), 'folder'), /超出已登记项目范围/);

    // Second-level escapes out of a mount real root are refused.
    await assert.rejects(() => resolveAllowedTarget(config, path.join(root, '.scratch', 'escaped'), 'folder'), /超出已登记项目范围/);
    if (fileLeakCreated) {
      await assert.rejects(() => resolveAllowedTarget(config, path.join(root, 'docs', 'leak.md'), 'open-markdown'), /超出已登记项目范围/);
    }

    // Mode and type checks are unchanged inside mounts.
    const plain = path.join(root, 'docs', 'plain.txt');
    assert.equal(await resolveAllowedTarget(config, plain, 'reveal'), await fs.realpath(plain), 'non-markdown file reveals');
    await assert.rejects(() => resolveAllowedTarget(config, plain, 'open-markdown'), /仅允许打开 Markdown 文档/);
    await assert.rejects(() => resolveAllowedTarget(config, trackerLogical, 'folder'), /有效目录/);
    await assert.rejects(() => resolveAllowedTarget(config, path.join(root, 'docs', 'missing.md'), 'open-markdown'), /不存在/);
  });

  it('admits a logical mount input whose casing differs from the registration and the disk', { skip: process.platform !== 'win32' }, async () => {
    const { root, outside } = await mountedFixture();
    const docsReal = await fs.realpath(path.join(outside, 'docs'));
    const config = { projects: [{ id: 'p1', root, allowedLinks: ['docs', '.scratch'] }], handoffs: [] };
    const flipped = root.replace(/[A-Za-z]/g, ch => ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase());
    assert.notEqual(flipped, root);
    assert.equal(await resolveAllowedTarget(config, path.join(flipped, 'docs'), 'folder'), docsReal);
    assert.equal(await resolveAllowedTarget(config, path.join(flipped, 'docs', 'agents'), 'reveal'), await fs.realpath(path.join(docsReal, 'agents')));
  });

  it('keeps the unresolved registration behavior identical to before mounts existed', async () => {
    const { root, outside } = await mountedFixture();
    const docsReal = await fs.realpath(path.join(outside, 'docs'));
    const trackerReal = await fs.realpath(path.join(outside, 'docs', 'agents', 'issue-tracker.md'));
    const bare = { projects: [{ id: 'p1', root }], handoffs: [] };

    await assert.rejects(() => resolveAllowedTarget(bare, path.join(root, 'docs'), 'folder'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(bare, path.join(root, '.scratch', 'feat'), 'terminal'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(bare, docsReal, 'folder'), /超出已登记项目范围/);
    await assert.rejects(() => resolveAllowedTarget(bare, trackerReal, 'open-markdown'), /超出已登记项目范围/);

    // Plain project content is untouched.
    assert.equal(await resolveAllowedTarget(bare, path.join(root, 'README.md'), 'open-markdown'), path.join(root, 'README.md'));
    assert.equal(await resolveAllowedTarget(bare, path.join(root, 'team-inbox'), 'folder'), path.join(root, 'team-inbox'));
  });

  function createRecordingWatch() {
    const watchers = [];
    const watchImpl = (target, options, listener) => {
      const opts = typeof options === 'function' ? {} : options;
      const callback = typeof options === 'function' ? options : listener;
      const watcher = new EventEmitter();
      watcher.target = target;
      watcher.options = opts;
      watcher.closed = false;
      watcher.close = () => { watcher.closed = true; };
      watcher.emitChange = (filename, eventType = 'change') => callback(eventType, filename);
      watchers.push(watcher);
      return watcher;
    };
    return { watchers, watchImpl };
  }

  async function mountWatcherFixture(getProjects) {
    const base = await makeTempDir();
    const configDir = path.join(base, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const configPath = path.join(configDir, 'deck.json');
    const fake = createRecordingWatch();
    const watcher = createProjectsWatcher({
      configPath,
      appRoot: base,
      defaultProjectsEnv: '[]',
      debounceMs: 40,
      readConfigImpl: async () => ({ projects: getProjects() }),
      watchImpl: fake.watchImpl,
      onProjectsChanged: () => {},
    });
    await watcher.ready;
    return { configDir, watcher, ...fake };
  }

  it('watches registered mounts and their config declarations, excludes sibling and code links, and closes mounts when authorization is revoked', async () => {
    const { root } = await mountedFixture();
    let projects = [{ id: 'p1', root }];
    const { configDir, watchers, watcher } = await mountWatcherFixture(() => projects);
    const configWatcher = () => watchers.find(item => item.target === configDir);
    const target = rel => watchers.find(item => item.target === path.join(root, rel));
    try {
      // Unregistered: the external config declaration is not adopted and no
      // link directory earns a handle.
      assert.ok(!target('docs'), 'unregistered docs link is not watched');
      assert.ok(!target('.scratch'), 'unregistered tracker link is not watched');
      assert.ok(!target('team-inbox'), 'a declaration inside an unreadable external config is not adopted');
      assert.ok(!target('other') && !target('CodeRepo'), 'sibling and code links never earn handles');

      projects = [{ id: 'p1', root, allowedLinks: ['docs', '.scratch'] }];
      configWatcher().emitChange('deck.json');
      await waitFor(() => target('docs') && target('.scratch') && target('team-inbox'));
      const docsWatcher = target('docs');
      const scratchWatcher = target('.scratch');
      assert.ok(docsWatcher && docsWatcher.options.recursive === true, 'registered docs mount is watched recursively');
      assert.ok(scratchWatcher && scratchWatcher.options.recursive === true, 'registered tracker mount is watched recursively, covering feature dirs inside it');
      assert.ok(target('team-inbox') && !target('team-inbox').closed, 'the config declaration read through the mount is adopted');
      assert.ok(!target('other') && !target('CodeRepo'), 'sibling and code links stay unwatched after authorization');

      projects = [{ id: 'p1', root }];
      configWatcher().emitChange('deck.json');
      await waitFor(() => docsWatcher.closed && scratchWatcher.closed && target('team-inbox').closed);
      assert.ok(docsWatcher.closed, 'revoked docs mount watcher is closed on the next sync');
      assert.ok(scratchWatcher.closed, 'revoked tracker mount watcher is closed on the next sync');
      assert.ok(target('team-inbox').closed, 'adopted declaration directory watcher is closed again');
    } finally {
      watcher.close();
    }
  });

  it('notifies on real writes inside an authorized junction mount and closes without leaving handles', async () => {
    const { base, root } = await mountedFixture();
    const pad = await makeTempDir();
    const configPath = path.join(base, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [{ id: 'p1', root, allowedLinks: ['docs', '.scratch'] }] }));
    let calls = 0;
    const watcher = createProjectsWatcher({
      configPath,
      appRoot: base,
      defaultProjectsEnv: '[]',
      debounceMs: 60,
      onProjectsChanged: () => { calls += 1; },
    });
    try {
      await watcher.ready;
      await fs.writeFile(path.join(root, '.scratch', 'feat', 'issues', '02-real.md'), '# 真实写入\n');
      await waitFor(() => calls >= 1);
      assert.ok(calls >= 1, 'a real write inside the authorized junction mount triggers the debounced refresh');

      const soFar = calls;
      await fs.writeFile(path.join(pad, 'unrelated.md'), '# 无关写入\n');
      await sleep(200);
      assert.equal(calls, soFar, 'writes outside every watched tree do not notify');
    } finally {
      watcher.close();
    }
  });
});

describe('authorized mounts: ticket acceptance writeback', () => {
  const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
  const fileLink = 'file';
  const stamp = new Date('2026-12-10T03:00:00.000Z');

  // A project whose docs and tracker root are directory links to an external
  // tree, mirroring a mounted workspace layout: the status-word table and the
  // pending ticket live outside the project root. `base` stays registered in
  // tempDirs so afterEach wipes the whole tree including the junctions.
  async function writebackFixture({ bom = false, crlf = true } = {}) {
    const base = await makeTempDir('matt-deck-desktop-accept-mounts-');
    const root = path.join(base, 'root');
    const outside = path.join(base, 'external-target');
    const writeOutside = async (relative, content) => {
      await fs.mkdir(path.dirname(path.join(outside, relative)), { recursive: true });
      await fs.writeFile(path.join(outside, relative), content, 'utf8');
    };
    await fs.mkdir(root, { recursive: true });
    await writeOutside('docs/agents/issue-tracker.md', '# 任务跟踪配置\n');
    // Custom status word: the done role maps to 交付通过 inside the mount.
    await writeOutside('docs/agents/triage-labels.md', '| 已完成 | 交付通过 |\n');
    const newline = crlf ? '\r\n' : '\n';
    const ticket = (bom ? '\uFEFF' : '') + '# 挂载内票' + newline + newline
      + '**Status:** awaiting-human-acceptance' + newline;
    await writeOutside('scratch/feat/spec.md', '# 挂载内特性' + newline);
    await writeOutside('scratch/feat/issues/01-a.md', ticket);
    await fs.symlink(path.join(outside, 'docs'), path.join(root, 'docs'), dirLink);
    await fs.symlink(path.join(outside, 'scratch'), path.join(root, '.scratch'), dirLink);
    const project = { id: 'mounted', name: '挂载项目', root, allowedLinks: ['docs', '.scratch'] };
    const sourceRevision = createHash('sha256').update(ticket, 'utf8').digest('hex');
    const input = { projectId: project.id, path: '.scratch/feat/issues/01-a.md', sourceRevision };
    return { base, root, outside, project, ticket, newline, sourceRevision, input };
  }

  const realTicket = outside => path.join(outside, 'scratch', 'feat', 'issues', '01-a.md');
  const tempLeftovers = async outside => (await fs.readdir(path.dirname(realTicket(outside))))
    .filter(name => name.includes('.matt-accept-'));

  it('accepts a ticket through registered mounts, applies the mounted status-word table and preserves BOM/CRLF', async () => {
    const { outside, project, ticket, newline, input } = await writebackFixture({ bom: true, crlf: true });
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [project] }), now: () => stamp });
    assert.deepEqual(await accept(input), { ok: true });
    assert.equal(await fs.readFile(realTicket(outside), 'utf8'),
      ticket.replace('awaiting-human-acceptance', '交付通过') + newline
      + '## 人工验收记录' + newline + newline
      + '- 人工验收通过（Matt 工作台 · ' + stamp.toISOString() + '）' + newline);
    // The mount-internal status-word table drove both the write and the
    // re-parse: the custom completion word derives the ticket to complete.
    const issue = (await projectCatalog(project)).features[0].issues[0];
    assert.equal(issue.status, '交付通过');
    assert.equal(issue.complete, true);
    assert.deepEqual(await tempLeftovers(outside), [], 'no temporary file leaks into the external target directory');
    assert.deepEqual(await accept(input), { ok: false, code: 'stale', error: '原票已变更，请刷新后重新核对验收。' });
  });

  it('records a single result when two accepts race for the same mounted ticket', async () => {
    const { outside, project, input } = await writebackFixture();
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [project] }), now: () => stamp });
    const results = await Promise.all([accept(input), accept(input)]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal((await fs.readFile(realTicket(outside), 'utf8')).match(/人工验收通过/g)?.length, 1);
    assert.deepEqual(await tempLeftovers(outside), []);
  });

  it('registers and clears human acceptance through registered mounts, preserving CRLF', async () => {
    const { outside, project, newline, input } = await writebackFixture({ crlf: true });
    await fs.writeFile(realTicket(outside), '# 挂载内票' + newline + newline + '**Status:** ready-for-agent' + newline);
    const readyRevision = createHash('sha256').update(await fs.readFile(realTicket(outside))).digest('hex');
    const editor = createHumanAcceptanceEditor({ readConfigImpl: async () => ({ projects: [project] }) });
    const enable = { ...input, sourceRevision: readyRevision, required: true, note: '核对挂载写回' };
    assert.deepEqual(await editor(enable), { ok: true });
    let saved = await fs.readFile(realTicket(outside), 'utf8');
    assert.ok(saved.includes('**需人工验收:** 是'), 'the acceptance marker is written into the mounted ticket');
    assert.ok(saved.includes('## 需人工验收'), 'the note section is written into the mounted ticket');
    assert.ok(saved.includes('核对挂载写回'), 'the note content survives the round trip');
    assert.ok(!/[^\r]\n/.test(saved) && saved.includes('\r\n'), 'CRLF line endings are preserved with no bare LF');
    assert.equal((await projectCatalog(project)).features[0].issues[0].requiresHumanAcceptance, true);

    const enabledRevision = createHash('sha256').update(await fs.readFile(realTicket(outside))).digest('hex');
    assert.deepEqual(await editor({ ...input, sourceRevision: enabledRevision, required: false }), { ok: true });
    saved = await fs.readFile(realTicket(outside), 'utf8');
    assert.ok(!saved.includes('**需人工验收:** 是'), 'the marker is removed again');
    assert.equal((await projectCatalog(project)).features[0].issues[0].requiresHumanAcceptance, false);
    assert.deepEqual(await tempLeftovers(outside), []);
  });

  it('refuses writeback when the tracker mount is not registered, leaving the external bytes untouched', async () => {
    const { outside, project, ticket, input } = await writebackFixture();
    const docsOnly = { ...project, allowedLinks: ['docs'] };
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [docsOnly] }), now: () => stamp });
    const result = await accept(input);
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(realTicket(outside), 'utf8'), ticket);
    assert.deepEqual(await tempLeftovers(outside), [], 'a refused write leaves no temporary file behind');
  });

  it('refuses a ticket whose directory inside the mount is a second-level link to a further external tree', async () => {
    const { base, outside, project, input } = await writebackFixture();
    const escaped = path.join(base, 'escape-target', 'issues');
    await fs.mkdir(escaped, { recursive: true });
    const original = await fs.readFile(realTicket(outside));
    await fs.writeFile(path.join(escaped, '01-a.md'), original);
    await fs.rm(path.join(outside, 'scratch', 'feat', 'issues'), { recursive: true, force: true });
    await fs.symlink(escaped, path.join(outside, 'scratch', 'feat', 'issues'), dirLink);
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [project] }), now: () => stamp });
    assert.equal((await accept(input)).ok, false);
    assert.ok((await fs.readFile(path.join(escaped, '01-a.md'))).equals(original), 'the escaped file keeps its bytes');
    assert.deepEqual(await tempLeftovers(outside), []);
  });

  it('refuses a ticket file that is a link borrowing another tree outside the mount', async () => {
    const { base, outside, project, input } = await writebackFixture();
    const borrowed = path.join(base, 'borrowed-target');
    await fs.mkdir(borrowed, { recursive: true });
    const original = await fs.readFile(realTicket(outside));
    await fs.writeFile(path.join(borrowed, '01-a.md'), original);
    await fs.rm(realTicket(outside));
    let linkCreated = true;
    try {
      await fs.symlink(path.join(borrowed, '01-a.md'), realTicket(outside), fileLink);
    } catch {
      linkCreated = false; // Windows file symlinks need privileges; junctions cover the boundary.
    }
    if (!linkCreated) return;
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [project] }), now: () => stamp });
    assert.equal((await accept(input)).ok, false);
    assert.ok((await fs.readFile(path.join(borrowed, '01-a.md'))).equals(original), 'the borrowed file keeps its bytes');
    assert.deepEqual(await tempLeftovers(outside), []);
  });

  it('still refuses non-ticket paths and foreign projects inside authorized mounts', async () => {
    const { project, input } = await writebackFixture();
    const accept = createTicketAcceptance({ readConfigImpl: async () => ({ projects: [project] }), now: () => stamp });
    assert.equal((await accept({ ...input, path: 'docs/agents/triage-labels.md' })).ok, false, 'a config file is not a ticket');
    assert.equal((await accept({ ...input, projectId: 'someone-else' })).ok, false, 'another project id finds no registration');
    assert.equal((await accept({ ...input, path: 'CodeRepo/Engine.cs' })).ok, false, 'a path outside the ticket list is refused');
  });
});
