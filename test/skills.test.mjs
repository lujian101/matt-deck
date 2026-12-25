import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getTrackedSkills,
  isStandardGlobalSkillRoot,
  parseSkillFrontmatter,
  readSkillLock,
  resolveSkillRoot,
  skillCatalog,
  standardGlobalSkillRoot,
  trackedSkillDescription,
  trackedSkillName,
} from '../skills.mjs';
import {
  attachSkillStates,
  classifyState,
  createUpstreamClient,
  describeGitHubHttpError,
  gitBlobSha,
  normalizeEol,
  parseLatestCommit,
  parseUpstreamTree,
  upstreamSummary,
} from '../skills-upstream.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
beforeEach(() => { setLocale('zh-CN'); });
afterEach(() => { setLocale(previousLocale); });

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-skills-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('parseSkillFrontmatter', () => {
  it('ignores version: in markdown body when frontmatter has no version', () => {
    const content = [
      '---',
      'name: sample-skill',
      'description: Helps inspect project workflows.',
      '---',
      '',
      '# Sample Skill',
      '',
      'Example YAML snippet:',
      '',
      '```yaml',
      'version: 9.9.9',
      '```',
      '',
      'version: 9.9.9',
      '',
    ].join('\n');

    const parsed = parseSkillFrontmatter(content);
    assert.equal(parsed.name, 'sample-skill');
    assert.equal(parsed.description, 'Helps inspect project workflows.');
    assert.equal(parsed.version, null);
  });

  it('returns null fields when leading frontmatter is missing or unclosed', () => {
    const noFrontmatter = '# Heading\n\nname: fake\ndescription: fake\nversion: 1.2.3\n---\n';
    assert.deepEqual(parseSkillFrontmatter(noFrontmatter), {
      name: null,
      description: null,
      version: null,
      userInvoked: false,
      argumentHint: null,
    });

    const unclosed = '---\nname: broken\ndescription: oops\nversion: 1.0.0\n# Body without closing fence\n';
    assert.deepEqual(parseSkillFrontmatter(unclosed), {
      name: null,
      description: null,
      version: null,
      userInvoked: false,
      argumentHint: null,
    });

    const lateFrontmatter = 'Intro paragraph\n\n---\nname: late\nversion: 2.0.0\n---\n';
    assert.deepEqual(parseSkillFrontmatter(lateFrontmatter), {
      name: null,
      description: null,
      version: null,
      userInvoked: false,
      argumentHint: null,
    });
  });

  it('parses top-level version and metadata.version with BOM and quotes', () => {
    const topLevel = '\uFEFF---\r\nname: "quoted-skill"\r\nversion: \'1.4.2\'\r\n---\r\nBody\r\n';
    assert.deepEqual(parseSkillFrontmatter(topLevel), {
      name: 'quoted-skill',
      description: null,
      version: '1.4.2',
      userInvoked: false,
      argumentHint: null,
    });

    const nestedMetadata = [
      '---',
      'name: llm-wiki',
      'description: Maintain project wiki.',
      'metadata:',
      '  version: "4.0.0"',
      '  author: someone',
      '---',
      '',
      'version: 9.9.9',
    ].join('\n');
    assert.deepEqual(parseSkillFrontmatter(nestedMetadata), {
      name: 'llm-wiki',
      description: 'Maintain project wiki.',
      version: '4.0.0',
      userInvoked: false,
      argumentHint: null,
    });

    const emptyVersion = '---\nname: blank-ver\nversion: ""\n---\n';
    assert.equal(parseSkillFrontmatter(emptyVersion).version, null);
  });

  it('parses the trigger contract (disable-model-invocation, argument-hint)', () => {
    const userInvoked = [
      '---',
      'name: handoff',
      'description: Hand the session over.',
      'disable-model-invocation: true',
      'argument-hint: "What will the next session be used for?"',
      '---',
    ].join('\n');
    const parsed = parseSkillFrontmatter(userInvoked);
    assert.equal(parsed.userInvoked, true);
    assert.equal(parsed.argumentHint, 'What will the next session be used for?');

    const modelAuto = '---\nname: tdd\ndescription: Test first.\n---\n';
    assert.equal(parseSkillFrontmatter(modelAuto).userInvoked, false);
    assert.equal(parseSkillFrontmatter(modelAuto).argumentHint, null);
  });

  it('parses single-line, block folded (>), literal (|), and plain multiline descriptions', () => {
    const folded = [
      '---',
      'name: folded-skill',
      'description: >-',
      '  First folded line',
      '  second folded line.',
      'version: 2.0',
      '---',
    ].join('\n');
    assert.deepEqual(parseSkillFrontmatter(folded), {
      name: 'folded-skill',
      description: 'First folded line second folded line.',
      version: '2.0',
      userInvoked: false,
      argumentHint: null,
    });

    const literal = [
      '---',
      'name: literal-skill',
      'description: |',
      '  Line one.',
      '  Line two.',
      '---',
    ].join('\n');
    assert.equal(parseSkillFrontmatter(literal).description, 'Line one. Line two.');

    const plainMultiline = [
      '---',
      'name: plain-skill',
      'description: Lead text',
      '  continued here.',
      '---',
    ].join('\n');
    assert.equal(parseSkillFrontmatter(plainMultiline).description, 'Lead text continued here.');
  });
});

describe('resolveSkillRoot', () => {
  const home = path.join(os.tmpdir(), 'matt-deck-home');
  const agentsRoot = path.join(home, '.agents', 'skills');
  const claudeRoot = path.join(home, '.claude', 'skills');
  const codexRoot = path.join(home, '.codex', 'skills');

  it('uses the environment override above configured and detected roots', () => {
    const result = resolveSkillRoot({
      envSkillRoot: 'D:/env/skills',
      configuredSkillRoot: 'D:/config/skills',
      homeDir: home,
      existsSyncImpl: () => true,
    });
    assert.deepEqual(result, { root: 'D:/env/skills', source: 'env' });
  });

  it('uses the configured root when no environment override is set', () => {
    const result = resolveSkillRoot({
      envSkillRoot: '  ',
      configuredSkillRoot: 'D:/config/skills',
      homeDir: home,
      existsSyncImpl: () => true,
    });
    assert.deepEqual(result, { root: 'D:/config/skills', source: 'configured' });
  });

  it('auto-detects the first existing common skill directory in priority order', () => {
    const onlyClaude = new Set([claudeRoot, codexRoot]);
    assert.deepEqual(resolveSkillRoot({
      envSkillRoot: '',
      configuredSkillRoot: '',
      homeDir: home,
      existsSyncImpl: candidate => onlyClaude.has(candidate),
    }), { root: claudeRoot, source: 'auto' });

    onlyClaude.add(agentsRoot);
    assert.deepEqual(resolveSkillRoot({
      envSkillRoot: '',
      configuredSkillRoot: '',
      homeDir: home,
      existsSyncImpl: candidate => onlyClaude.has(candidate),
    }), { root: agentsRoot, source: 'auto' });

    assert.deepEqual(resolveSkillRoot({
      envSkillRoot: '',
      configuredSkillRoot: '',
      homeDir: home,
      existsSyncImpl: candidate => candidate === codexRoot,
    }), { root: codexRoot, source: 'auto' });
  });

  it('falls back to ~/.agents/skills when no candidate directory exists', () => {
    assert.deepEqual(resolveSkillRoot({
      envSkillRoot: '',
      configuredSkillRoot: '',
      homeDir: home,
      existsSyncImpl: () => false,
    }), { root: agentsRoot, source: 'default' });
  });

  it('skips a common skill path that exists as a file instead of a directory', async () => {
    await withTempDir(async dir => {
      await fs.mkdir(path.join(dir, '.claude'), { recursive: true });
      await fs.writeFile(path.join(dir, '.claude', 'skills'), 'not a directory', 'utf8');
      await fs.mkdir(path.join(dir, '.codex', 'skills'), { recursive: true });
      assert.deepEqual(resolveSkillRoot({
        envSkillRoot: '',
        configuredSkillRoot: '',
        homeDir: dir,
      }), { root: path.join(dir, '.codex', 'skills'), source: 'auto' });
    });
  });
});

describe('skillCatalog', () => {
  it('degrades to installed + extra by the local roster when no upstream is given', async () => {
    await withTempDir(async dir => {
      const globalRoot = path.join(dir, 'global-skills');
      await fs.mkdir(path.join(globalRoot, 'to-spec'), { recursive: true });
      await fs.writeFile(
        path.join(globalRoot, 'to-spec', 'SKILL.md'),
        [
          '---',
          'name: to-spec',
          'description: Turn ideas into specs.',
          '---',
          '',
          'Example:',
          'version: 9.9.9',
        ].join('\n'),
        'utf8',
      );
      await fs.mkdir(path.join(globalRoot, 'custom-tool'), { recursive: true });
      await fs.writeFile(
        path.join(globalRoot, 'custom-tool', 'SKILL.md'),
        '---\nname: Custom Tool\ndescription: Extra local skill.\n---\n',
        'utf8',
      );
      try {
        await fs.symlink(
          path.join(globalRoot, 'to-spec'),
          path.join(globalRoot, 'linked-skill'),
        );
      } catch (err) {
        if (err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
      }

      const skills = await skillCatalog({ skillRoot: globalRoot });
      const toSpec = skills.find(s => s.id === 'to-spec');
      assert.ok(toSpec);
      assert.equal(toSpec.presence, 'installed');
      assert.equal(toSpec.installed, true);
      assert.equal(toSpec.name, '整理交付规格');
      assert.equal(toSpec.description, 'Turn ideas into specs.');
      assert.equal(toSpec.version, null);
      assert.equal(typeof toSpec.sha, 'string');
      assert.equal(toSpec.sha.length, 40);

      const custom = skills.find(s => s.id === 'custom-tool');
      assert.ok(custom);
      assert.equal(custom.presence, 'extra');
      assert.equal(custom.name, 'Custom Tool');

      // Tracked-but-absent skills hide in degrade mode; symlinks are skipped.
      assert.equal(skills.some(s => s.id === 'triage'), false);
      assert.equal(skills.some(s => s.id === 'linked-skill'), false);
    });
  });

  it('classifies installed, missing and extra against the upstream roster', async () => {
    await withTempDir(async dir => {
      const globalRoot = path.join(dir, 'global-skills');
      await fs.mkdir(path.join(globalRoot, 'triage'), { recursive: true });
      await fs.writeFile(
        path.join(globalRoot, 'triage', 'SKILL.md'),
        '---\nname: triage\ndescription: Triage issues.\n---\n',
        'utf8',
      );
      await fs.mkdir(path.join(globalRoot, 'leftover'), { recursive: true });
      await fs.writeFile(
        path.join(globalRoot, 'leftover', 'SKILL.md'),
        '---\nname: leftover\ndescription: Historical residue.\n---\n',
        'utf8',
      );

      const upstream = {
        skills: [
          { id: 'triage', skillPath: 'engineering/triage', sha: 'aaa111' },
          { id: 'wizard', skillPath: 'engineering/wizard', sha: 'bbb222' },
        ],
      };
      const skills = await skillCatalog({ skillRoot: globalRoot, upstream });

      const triage = skills.find(s => s.id === 'triage');
      assert.ok(triage);
      assert.equal(triage.presence, 'installed');
      assert.equal(triage.name, '分流外部问题');
      assert.equal(triage.upstreamPath, 'engineering/triage');
      assert.equal(triage.upstreamSha, 'aaa111');

      const wizard = skills.find(s => s.id === 'wizard');
      assert.ok(wizard);
      assert.equal(wizard.presence, 'missing');
      assert.equal(wizard.installed, false);
      assert.equal(wizard.file, null);
      assert.equal(wizard.name, '运行向导式问答');
      assert.equal(wizard.upstreamPath, 'engineering/wizard');

      const leftover = skills.find(s => s.id === 'leftover');
      assert.ok(leftover);
      assert.equal(leftover.presence, 'extra');

      // Roster skills sort ahead of extras regardless of provider order.
      assert.deepEqual(skills.map(s => s.id), ['triage', 'wizard', 'leftover']);
    });
  });
});

describe('skills-upstream', () => {
  it('computes git blob shas matching git hash-object', () => {
    assert.equal(gitBlobSha(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    assert.equal(gitBlobSha('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
    assert.notEqual(gitBlobSha('hello'), gitBlobSha('hello\n'));
  });

  it('normalises CRLF and lone CR to LF for upstream comparison', () => {
    assert.equal(normalizeEol('a\r\nb\r\nc'), 'a\nb\nc');
    assert.equal(normalizeEol('a\rb'), 'a\nb');
    assert.equal(normalizeEol('a\nb'), 'a\nb');
    assert.equal(normalizeEol(null), '');
    assert.equal(gitBlobSha(normalizeEol('---\r\nname: t\r\n---\r\n')), gitBlobSha('---\nname: t\n---\n'));
  });

  it('treats a CRLF local copy as current when content matches upstream LF blob', async () => {
    await withTempDir(async dir => {
      const globalRoot = path.join(dir, 'global-skills');
      await fs.mkdir(path.join(globalRoot, 'triage'), { recursive: true });
      await fs.writeFile(
        path.join(globalRoot, 'triage', 'SKILL.md'),
        '---\r\nname: triage\r\ndescription: Triage issues.\r\n---\r\n',
        'utf8',
      );
      const upstream = {
        skills: [{ id: 'triage', skillPath: 'engineering/triage', sha: gitBlobSha('---\nname: triage\ndescription: Triage issues.\n---\n') }],
      };
      const skills = await skillCatalog({ skillRoot: globalRoot, upstream });
      attachSkillStates(skills, { ok: true, ...upstream }, { skills: { triage: upstream.skills[0].sha } });
      assert.equal(skills.find(s => s.id === 'triage').state, 'current');
    });
  });

  it('parses the upstream tree into a roster of skill entries', () => {
    const skills = parseUpstreamTree({
      tree: [
        { type: 'blob', path: 'skills/engineering/triage/SKILL.md', sha: 'sha-triage' },
        { type: 'blob', path: 'skills/productivity/grilling/SKILL.md', sha: 'sha-grilling' },
        { type: 'blob', path: 'README.md', sha: 'sha-readme' },
        { type: 'tree', path: 'skills/engineering/triage', sha: 'sha-dir' },
        { type: 'blob', path: 'skills/engineering/triage/references/AGENT-BRIEF.md', sha: 'sha-ref' },
        { type: 'blob', path: 'deep/nested/dir/SKILL.md', sha: 'sha-deep' },
      ],
    });
    assert.deepEqual(skills, [
      { id: 'grilling', skillPath: 'productivity/grilling', sha: 'sha-grilling' },
      { id: 'triage', skillPath: 'engineering/triage', sha: 'sha-triage' },
    ]);
    assert.deepEqual(parseUpstreamTree({}), []);
  });

  it('parses the latest commit sha and date', () => {
    assert.deepEqual(
      parseLatestCommit([{ sha: 'abc123', commit: { committer: { date: '2026-12-01T00:00:00Z' } } }]),
      { commit: 'abc123', committedAt: '2026-12-01T00:00:00Z' },
    );
    assert.deepEqual(
      parseLatestCommit({ sha: 'solo456', commit: { author: { date: '2026-12-02T00:00:00Z' } } }),
      { commit: 'solo456', committedAt: '2026-12-02T00:00:00Z' },
      'single-object proxy shape is accepted',
    );
    assert.equal(parseLatestCommit([]), null);
    assert.equal(parseLatestCommit({}), null);
  });

  it('classifies the three-way state across all branches', () => {
    assert.equal(classifyState({ localSha: 'a', upstreamSha: 'a', baselineSha: 'b' }), 'current');
    assert.equal(classifyState({ localSha: 'a', upstreamSha: 'b', baselineSha: 'a' }), 'update-available');
    assert.equal(classifyState({ localSha: 'c', upstreamSha: 'b', baselineSha: 'a' }), 'local-modified');
    assert.equal(classifyState({ localSha: 'c', upstreamSha: 'b', baselineSha: null }), 'unknown-baseline');
    assert.equal(classifyState({ localSha: 'c', upstreamSha: 'b' }), 'unknown-baseline');
    assert.equal(classifyState({ localSha: null, upstreamSha: 'b', baselineSha: 'a' }), null);
    assert.equal(classifyState({ localSha: 'c', upstreamSha: null, baselineSha: 'a' }), null);
  });

  it('attaches states to installed skills and leaves the rest untouched', () => {
    const skills = [
      { id: 'triage', presence: 'installed', sha: 'local-1' },
      { id: 'wizard', presence: 'installed', sha: 'local-2' },
      { id: 'perfect-docs', presence: 'missing' },
      { id: 'leftover', presence: 'extra' },
    ];
    const snapshot = { ok: true, skills: [
      { id: 'triage', skillPath: 'engineering/triage', sha: 'local-1' },
      { id: 'wizard', skillPath: 'engineering/wizard', sha: 'upstream-2' },
    ] };
    attachSkillStates(skills, snapshot, { skills: { wizard: 'local-2' } });
    assert.equal(skills[0].state, 'current');
    assert.equal(skills[1].state, 'update-available');
    assert.equal(skills[2].state, undefined);
    assert.equal(skills[3].state, undefined);
  });

  it('summarises reachability, staleness and baseline metadata', () => {
    const fresh = upstreamSummary(
      { ok: true, commit: 'abc123def', committedAt: '2026-12-01T00:00:00Z', fetchedAt: '2026-12-10T00:00:00Z' },
      { recordedAt: '2026-12-09T00:00:00Z', commit: 'abc123def' },
    );
    assert.equal(fresh.reachable, true);
    assert.equal(fresh.stale, false);
    assert.equal(fresh.commit, 'abc123def');
    assert.equal(fresh.baselineAt, '2026-12-09T00:00:00Z');

    const stale = upstreamSummary({ ok: false, error: 'boom', cache: { commit: 'old', fetchedAt: '2026-12-08T00:00:00Z' } }, null);
    assert.equal(stale.reachable, false);
    assert.equal(stale.stale, true);
    assert.equal(stale.commit, 'old');

    const down = upstreamSummary({ ok: false, error: 'boom' }, null);
    assert.equal(down.reachable, false);
    assert.equal(down.stale, false);
    assert.equal(down.commit, null);
  });

  it('caches the snapshot, serves last-good on failure and honours force refresh', async () => {
    const tree = { tree: [{ type: 'blob', path: 'skills/engineering/triage/SKILL.md', sha: 'sha-1' }] };
    const commit = [{ sha: 'commit-1', commit: { committer: { date: '2026-12-01T00:00:00Z' } } }];
    let calls = 0;
    let fail = false;
    const fetchImpl = async url => {
      calls += 1;
      if (fail) return { ok: false, status: 503 };
      const payload = String(url).includes('trees') ? tree : commit;
      return { ok: true, json: async () => payload };
    };
    let clock = 1_000_000;
    const client = createUpstreamClient({ fetchImpl, ttlMs: 60_000, now: () => clock });

    const first = await client({});
    assert.equal(first.ok, true);
    assert.equal(first.skills.length, 1);
    assert.equal(first.commit, 'commit-1');
    assert.equal(calls, 2);

    const cached = await client({});
    assert.equal(cached.ok, true);
    assert.equal(calls, 2, 'TTL cache avoids refetching');

    clock += 120_000;
    fail = true;
    const stale = await client({});
    assert.equal(stale.ok, false);
    assert.equal(stale.cache.commit, 'commit-1', 'last-good snapshot served on failure');

    fail = false;
    const forced = await client({ refresh: true });
    assert.equal(forced.ok, true);
    assert.equal(forced.commit, 'commit-1');
    assert.ok(calls > 2, 'force refresh refetches');
  });

  it('sends the injected GitHub token as a bearer authorization header', async () => {
    const seenHeaders = [];
    const fetchImpl = async (url, options) => {
      seenHeaders.push(options.headers);
      const payload = String(url).includes('trees')
        ? { tree: [{ type: 'blob', path: 'skills/engineering/triage/SKILL.md', sha: 'sha-1' }] }
        : [{ sha: 'commit-1', commit: { committer: { date: '2026-12-01T00:00:00Z' } } }];
      return { ok: true, json: async () => payload };
    };
    const client = createUpstreamClient({ fetchImpl, token: 'secret-token' });
    const result = await client({});
    assert.equal(result.ok, true);
    assert.equal(seenHeaders.length, 2);
    for (const headers of seenHeaders) {
      assert.equal(headers.Authorization, 'Bearer secret-token');
      assert.equal(headers.Accept, 'application/vnd.github+json');
    }
  });

  it('reads GITHUB_TOKEN as the default client token', async () => {
    const previous = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'env-token';
    try {
      const seenHeaders = [];
      const fetchImpl = async (url, options) => {
        seenHeaders.push(options.headers);
        const payload = String(url).includes('trees')
          ? { tree: [{ type: 'blob', path: 'skills/engineering/triage/SKILL.md', sha: 'sha-1' }] }
          : [{ sha: 'commit-1', commit: { committer: { date: '2026-12-01T00:00:00Z' } } }];
        return { ok: true, json: async () => payload };
      };
      const result = await createUpstreamClient({ fetchImpl })({});
      assert.equal(result.ok, true);
      assert.ok(seenHeaders.every(headers => headers.Authorization === 'Bearer env-token'));
    } finally {
      if (previous === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previous;
    }
  });

  it('reports a readable rate-limit message for 403 with an exhausted quota header', async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 403,
      headers: { get: name => name.toLowerCase() === 'x-ratelimit-remaining' ? '0' : null },
      text: async () => JSON.stringify({ message: 'Forbidden' }),
    });
    const result = await createUpstreamClient({ fetchImpl, token: '' })({});
    assert.equal(result.ok, false);
    assert.match(result.error, /限流/);
    assert.match(result.error, /403/);
    assert.match(result.error, /GITHUB_TOKEN/);
  });

  it('reports a readable rate-limit message for 403 mentioning rate limits in the body', async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 403,
      headers: { get: () => null },
      text: async () => JSON.stringify({ message: 'API rate limit exceeded for 127.0.0.1' }),
    });
    const result = await createUpstreamClient({ fetchImpl, token: 'secret' })({});
    assert.equal(result.ok, false);
    assert.match(result.error, /限流/);
    assert.doesNotMatch(result.error, /GITHUB_TOKEN/, 'authenticated requests do not suggest setting a token');
  });

  it('reports a readable rate-limit message for 429 responses', async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      text: async () => '',
    });
    const result = await createUpstreamClient({ fetchImpl })({});
    assert.equal(result.ok, false);
    assert.match(result.error, /限流/);
    assert.match(result.error, /429/);
  });

  it('keeps the generic HTTP error for non-rate-limit 403 responses', async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 403,
      headers: { get: () => null },
      text: async () => JSON.stringify({ message: 'Resource not accessible' }),
    });
    const result = await createUpstreamClient({ fetchImpl })({});
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.error, /限流/);
    assert.match(result.error, /403/);
  });

  it('fails without a cache when the first refresh errors', async () => {
    const fetchImpl = async () => ({ ok: false, status: 500 });
    const client = createUpstreamClient({ fetchImpl });
    const result = await client({});
    assert.equal(result.ok, false);
    assert.equal(result.cache, undefined);
    assert.match(result.error, /500/);
  });
});

describe('bilingual skills catalog and upstream errors', () => {
  it('shows original Matt Pocock names and English descriptions in en mode even for translated local copies', async () => {
    await withTempDir(async dir => {
      const root = path.join(dir, 'skills');
      await fs.mkdir(path.join(root, 'to-spec'), { recursive: true });
      await fs.writeFile(path.join(root, 'to-spec', 'SKILL.md'), '---\nname: to-spec\ndescription: 整理交付规格的中文简介。\n---\n', 'utf8');
      await fs.mkdir(path.join(root, 'triage'), { recursive: true });
      await fs.writeFile(path.join(root, 'triage', 'SKILL.md'), '---\nname: triage\ndescription: Triage issues and external PRs.\n---\n', 'utf8');
      const upstream = {
        skills: [
          { id: 'to-spec', skillPath: 'engineering/to-spec', sha: 'a' },
          { id: 'triage', skillPath: 'engineering/triage', sha: 'b' },
          { id: 'wizard', skillPath: 'engineering/wizard', sha: 'c' },
        ],
      };

      const en = await skillCatalog({ skillRoot: root, upstream, locale: 'en' });
      assert.deepEqual(en.map(s => [s.id, s.name]), [
        ['to-spec', 'to-spec'],
        ['triage', 'triage'],
        ['wizard', 'wizard'],
      ]);
      assert.equal(en[0].description, trackedSkillDescription('to-spec', 'en'));
      assert.doesNotMatch(en[0].description, /[\u4e00-\u9fff]/);
      assert.equal(en[1].description, 'Triage issues and external PRs.');
      assert.equal(en[2].description, null, 'missing skills keep description empty for on-demand upstream fetch');

      const zh = await skillCatalog({ skillRoot: root, upstream, locale: 'zh-CN' });
      assert.deepEqual(zh.map(s => [s.id, s.name]), [
        ['to-spec', '整理交付规格'],
        ['triage', '分流外部问题'],
        ['wizard', '运行向导式问答'],
      ]);
      assert.equal(zh[0].description, '整理交付规格的中文简介。');

      // Degrade mode (no upstream snapshot) also honors locale.
      const degradedEn = await skillCatalog({ skillRoot: root, locale: 'en' });
      assert.deepEqual(degradedEn.map(s => s.name), ['to-spec', 'triage']);

      assert.equal(trackedSkillName('implement-spec', 'en'), 'implement-spec');
      assert.equal(trackedSkillName('implement-spec', 'zh-CN'), '逐票实施规格');
      assert.equal(getTrackedSkills('en').length, 40);
    });
  });

  it('formats 403/429 rate-limit and generic HTTP errors in both English and Chinese', async () => {
    const resetSeconds = 1_800_000_000;
    const quotaResponse = {
      status: 403,
      headers: { get: name => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetSeconds) }[name.toLowerCase()] ?? null) },
      text: async () => '{"message":"Forbidden"}',
    };
    const enQuota = await describeGitHubHttpError(quotaResponse, { hasToken: false, locale: 'en' });
    assert.match(enQuota, /^GitHub API rate limit exceeded \(HTTP 403\); resets at /);
    assert.match(enQuota, /set the GITHUB_TOKEN environment variable/);
    assert.doesNotMatch(enQuota, /[\u4e00-\u9fff]/);

    const zhQuota = await describeGitHubHttpError(quotaResponse, { hasToken: false, locale: 'zh-CN' });
    assert.match(zhQuota, /^GitHub API 限流（HTTP 403），预计 /);
    assert.match(zhQuota, /可设置 GITHUB_TOKEN 环境变量/);

    const enAuthed = await describeGitHubHttpError({ status: 429, headers: {}, text: async () => '' }, { hasToken: true, locale: 'en-US' });
    assert.equal(enAuthed, 'GitHub API rate limit exceeded (HTTP 429)');

    const zhBodyLimit = await describeGitHubHttpError({
      status: 403,
      headers: {},
      text: async () => '{"message":"API rate limit exceeded"}',
    }, { hasToken: true, locale: 'zh-CN' });
    assert.equal(zhBodyLimit, 'GitHub API 限流（HTTP 403）');

    assert.equal(await describeGitHubHttpError({ status: 403, headers: {}, text: async () => 'Forbidden' }, { locale: 'en' }), 'GitHub responded 403');
    assert.equal(await describeGitHubHttpError({ status: 503 }, { locale: 'zh-CN' }), 'GitHub 返回 HTTP 503');
  });

  it('re-localizes upstream failures against the active locale at call time', async () => {
    const prev = getLocale();
    let current = 'zh-CN';
    try {
      setLocale('zh-CN');
      const client = createUpstreamClient({
        fetchImpl: async () => ({ ok: false, status: 429, headers: {}, text: async () => '' }),
        token: 'test-token',
        getLocale: () => current,
      });
      const zh = await client({ refresh: true });
      assert.equal(zh.error, 'GitHub API 限流（HTTP 429）');
      current = 'en';
      const en = await client({ refresh: true });
      assert.equal(en.error, 'GitHub API rate limit exceeded (HTTP 429)');

      const anonymous = createUpstreamClient({
        fetchImpl: async () => ({ ok: false, status: 429, headers: {}, text: async () => '' }),
        token: '',
        getLocale: () => current,
      });
      assert.equal((await anonymous({})).error, 'GitHub API rate limit exceeded (HTTP 429); set the GITHUB_TOKEN environment variable to increase quota');
    } finally {
      setLocale(prev);
    }
  });
});

describe('skill lock classification and standard global root detection', () => {
  it('reads .skill-lock.json and degrades cleanly when missing or malformed', async () => {
    await withTempDir(async home => {
      const skillsDir = path.join(home, '.agents', 'skills');
      await fs.mkdir(skillsDir, { recursive: true });
      assert.deepEqual(await readSkillLock(skillsDir), { exists: false, skills: {}, lastSelectedAgents: [] });

      const lockPath = path.join(home, '.agents', '.skill-lock.json');
      await fs.writeFile(lockPath, '{bad-json', 'utf8');
      assert.deepEqual(await readSkillLock(skillsDir), { exists: false, skills: {}, lastSelectedAgents: [] });

      await fs.writeFile(lockPath, JSON.stringify({
        version: 3,
        skills: { triage: { source: 'mattpocock/skills' } },
        lastSelectedAgents: ['codex', '', 42, 'claude-code'],
      }), 'utf8');
      const parsed = await readSkillLock(skillsDir);
      assert.equal(parsed.exists, true);
      assert.equal(parsed.skills.triage.source, 'mattpocock/skills');
      assert.deepEqual(parsed.lastSelectedAgents, ['codex', 'claude-code']);
    });
  });

  it('matches standardGlobalSkillRoot with Windows case-insensitivity', () => {
    const home = path.join('C:', 'Users', 'Tester');
    assert.equal(standardGlobalSkillRoot(home), path.join(home, '.agents', 'skills'));
    assert.equal(
      isStandardGlobalSkillRoot(path.join('c:', 'users', 'tester', '.agents', 'skills') + path.sep, home, { platform: 'win32' }),
      true,
    );
    assert.equal(
      isStandardGlobalSkillRoot(path.join(home, '.claude', 'skills'), home, { platform: 'win32' }),
      false,
    );
    assert.equal(
      isStandardGlobalSkillRoot('/home/tester/.agents/skills/', '/home/tester', { platform: 'linux' }),
      true,
    );
    assert.equal(
      isStandardGlobalSkillRoot('/home/Tester/.agents/skills', '/home/tester', { platform: 'linux' }),
      false,
    );
  });

  it('labels installed Matt skills as skills-cli, other-source, or untracked', async () => {
    await withTempDir(async home => {
      const skillsDir = path.join(home, '.agents', 'skills');
      for (const id of ['triage', 'wizard', 'research']) {
        await fs.mkdir(path.join(skillsDir, id), { recursive: true });
        await fs.writeFile(path.join(skillsDir, id, 'SKILL.md'), `---\nname: ${id}\ndescription: Desc for ${id}.\n---\n`, 'utf8');
      }
      await fs.writeFile(path.join(home, '.agents', '.skill-lock.json'), JSON.stringify({
        version: 3,
        skills: {
          triage: { source: 'mattpocock/skills' },
          wizard: { source: 'someone/else' },
        },
      }), 'utf8');
      const catalog = await skillCatalog({
        skillRoot: skillsDir,
        upstream: {
          skills: [
            { id: 'triage', skillPath: 'engineering/triage', sha: 'a' },
            { id: 'wizard', skillPath: 'engineering/wizard', sha: 'b' },
            { id: 'research', skillPath: 'engineering/research', sha: 'c' },
            { id: 'tdd', skillPath: 'engineering/tdd', sha: 'd' },
          ],
        },
      });
      const byId = new Map(catalog.map(item => [item.id, item]));
      assert.equal(byId.get('triage').managedBy, 'skills-cli');
      assert.equal(byId.get('triage').lockSource, 'mattpocock/skills');
      assert.equal(byId.get('wizard').managedBy, 'other-source');
      assert.equal(byId.get('wizard').lockSource, 'someone/else');
      assert.equal(byId.get('research').managedBy, 'untracked');
      assert.equal(byId.get('research').lockSource, null);
      assert.equal(byId.get('tdd').managedBy, null);
      assert.equal(byId.get('tdd').lockSource, null);
    });
  });
});
