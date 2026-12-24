import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const SKILL_FILE = new URL('../.agents/skills/project-manager-dispatch/SKILL.md', import.meta.url);

test('project-manager-dispatch skill carries a valid frontmatter and the full ticket loop', async t => {
  try {
    await fs.access(SKILL_FILE);
  } catch {
    t.skip('local maintainer skill under .agents/skills is not part of the public export');
    return;
  }
  const source = await fs.readFile(SKILL_FILE, 'utf8');
  const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(frontmatter, 'the skill declares frontmatter');
  assert.match(frontmatter[1], /^name: project-manager-dispatch$/m, 'the skill names itself');
  assert.match(frontmatter[1], /^description: >$/m, 'the skill exposes a description for routing');

  // The loop must cover every step the acceptance criteria demand: locate, list,
  // detail, claim, dispatch, verify, accept, re-query, report.
  for (const marker of [
    'node query.mjs tickets',       // list candidates within the authorized spec
    'node query.mjs ticket --ref',  // handoff context for one ticket
    '--type implementation --action actionable', // auto-dispatch limited to actionable implementation tickets
    '同一时刻只推进一张',
    '登记领取',
    '验收条件逐条满足',
    '重新查询，看下游是否解锁',
    '待人工验收',
    '先查原派发任务、领取记录和已有改动',
    '已验收的工作',
  ]) {
    assert.ok(source.includes(marker), 'missing skill step: ' + marker);
  }

  // The skill must stay read-only on the workbench side: state writes go through
  // the target project's tracker convention, never through query.mjs.
  assert.ok(!/query\.mjs\s+\S*\s*(--write|--set|--update)/.test(source), 'the skill never asks the query command to write');
});
