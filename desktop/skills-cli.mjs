import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isStandardGlobalSkillRoot, TRACKED_SKILLS, UPSTREAM_SKILL_SOURCE } from '../skills.mjs';
import { getLocale, t } from '../public/i18n.mjs';

const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const SAFE_CMD_ARG_PATTERN = /^[a-zA-Z0-9._/@:-]+$/;
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
const MAX_LOG_LINES = 400;
const MAX_LOG_BYTES = 64 * 1024;
const DEFAULT_FALLBACK_IDS = new Set(TRACKED_SKILLS.map(([id]) => id));

/** Strip ANSI color/cursor escape sequences from CLI output lines. */
export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_ESCAPE_PATTERN, '').replace(/\r/g, '');
}

/** Deduplicate and validate requested skill ids against syntax and optional allowlist. */
export function normalizeSkillIds(skillIds, allowedIds = null) {
  if (!Array.isArray(skillIds)) return { ok: false, error: 'Skill list must be an array' };
  const unique = [];
  const seen = new Set();
  for (const raw of skillIds) {
    if (typeof raw !== 'string') return { ok: false, error: 'Invalid skill id' };
    const id = raw.trim();
    if (!id || !SKILL_ID_PATTERN.test(id)) return { ok: false, error: `Invalid skill id: ${id || '(empty)'}` };
    if (allowedIds && !allowedIds.has(id)) return { ok: false, error: `Skill not in ${UPSTREAM_SKILL_SOURCE}: ${id}` };
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  if (!unique.length) return { ok: false, error: 'No skills selected' };
  return { ok: true, skillIds: unique };
}

/**
 * Build safe argv array for `npx --yes skills@latest ...`.
 * Never produces an unscoped `update` without `--source mattpocock/skills`.
 */
export function buildSkillsCliArgs({ action, skillIds, adopt = false } = {}) {
  const mode = action === 'install' || (action === 'update' && adopt) ? 'add' : action === 'update' ? 'update' : null;
  if (!mode) throw new Error(`Unsupported skills CLI action: ${String(action)}`);
  const checked = normalizeSkillIds(skillIds);
  if (!checked.ok) throw new Error(checked.error);
  if (mode === 'add') {
    return ['--yes', 'skills@latest', 'add', UPSTREAM_SKILL_SOURCE, '-g', '-s', ...checked.skillIds, '-y', '--json', '--no-telemetry'];
  }
  return ['--yes', 'skills@latest', 'update', ...checked.skillIds, '-g', '-y', '--source', UPSTREAM_SKILL_SOURCE, '--json'];
}

/** Human-readable command string for display and clipboard fallback. */
export function formatSkillsCliCommand({ action, skillIds, adopt = false } = {}) {
  const mode = action === 'install' || (action === 'update' && adopt) ? 'add' : action === 'update' ? 'update' : null;
  if (!mode) throw new Error(`Unsupported skills CLI action: ${String(action)}`);
  const checked = normalizeSkillIds(skillIds);
  if (!checked.ok) throw new Error(checked.error);
  if (mode === 'add') {
    return `npx skills@latest add ${UPSTREAM_SKILL_SOURCE} -g -s ${checked.skillIds.join(' ')} -y`;
  }
  return `npx skills@latest update ${checked.skillIds.join(' ')} -g -y --source ${UPSTREAM_SKILL_SOURCE}`;
}

function candidateNpxPaths({ platform = process.platform, env = process.env } = {}) {
  const sep = platform === 'win32' ? ';' : ':';
  const rawPath = env.PATH || env.Path || '';
  const pathDirs = rawPath.split(sep).map(item => item.trim()).filter(Boolean);
  const candidates = [];
  const names = platform === 'win32' ? ['npx.cmd', 'npx'] : ['npx'];
  for (const dir of pathDirs) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const userProfile = env.USERPROFILE || os.homedir();
    const appData = env.APPDATA || '';
    const extraDirs = [
      path.join(programFiles, 'nodejs'),
      path.join(userProfile, 'nodejs'),
      appData ? path.join(appData, 'npm') : '',
    ].filter(Boolean);
    for (const dir of extraDirs) {
      candidates.push(path.join(dir, 'npx.cmd'));
      candidates.push(path.join(dir, 'npx'));
    }
  } else {
    for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
      candidates.push(path.join(dir, 'npx'));
    }
  }
  return [...new Set(candidates)];
}

/**
 * Resolve how to invoke `npx` without `shell: true`.
 * On Windows (Node 22+), spawning `.cmd` directly with `shell: false` throws
 * `EINVAL`, so prefer sibling `node.exe` + `node_modules/npm/bin/npx-cli.js`.
 * Only fall back to `cmd.exe /d /c` for shim-only installs when every arg
 * satisfies `SAFE_CMD_ARG_PATTERN`.
 */
export function resolveNpxInvocation({
  args = [],
  platform = process.platform,
  env = process.env,
  existsSyncImpl = existsSync,
} = {}) {
  const candidates = candidateNpxPaths({ platform, env });
  const npxPath = candidates.find(candidate => {
    try {
      return existsSyncImpl(candidate);
    } catch {
      return false;
    }
  }) || null;
  if (!npxPath) return { available: false, npxPath: null, command: null, args: [], viaCmd: false };

  if (platform === 'win32' && /\.(cmd|bat)$/i.test(npxPath)) {
    const dir = path.dirname(npxPath);
    const nodeExe = path.join(dir, 'node.exe');
    const npxCliJs = path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (existsSyncImpl(nodeExe) && existsSyncImpl(npxCliJs)) {
      return { available: true, npxPath, command: nodeExe, args: [npxCliJs, ...args], viaCmd: false };
    }
    const allSafe = args.every(arg => SAFE_CMD_ARG_PATTERN.test(String(arg)));
    if (!allSafe) {
      return { available: false, npxPath, command: null, args: [], viaCmd: false, reason: 'unsafe-cmd-args' };
    }
    const cmdExe = env.ComSpec || 'cmd.exe';
    return { available: true, npxPath, command: cmdExe, args: ['/d', '/c', npxPath, ...args], viaCmd: true };
  }

  return { available: true, npxPath, command: npxPath, args: [...args], viaCmd: false };
}

function tryParseJsonSummary(stdoutText) {
  const trimmed = String(stdoutText ?? '').trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf('[');
  const objStart = trimmed.indexOf('{');
  const candidates = [trimmed];
  if (start >= 0) candidates.push(trimmed.slice(start));
  if (objStart >= 0) candidates.push(trimmed.slice(objStart));
  for (const snippet of candidates) {
    try {
      const parsed = JSON.parse(snippet);
      if (Array.isArray(parsed)) return { count: parsed.length, raw: parsed };
      if (parsed && typeof parsed === 'object') return { raw: parsed };
    } catch {}
  }
  return null;
}

function terminateChild(child, { platform = process.platform, spawnImpl = spawn } = {}) {
  if (!child) return;
  const pid = child.pid;
  if (platform === 'win32' && Number.isInteger(pid) && pid > 0) {
    try {
      const killer = spawnImpl('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        shell: false,
      });
      killer?.on?.('error', () => {
        try { child.kill?.(); } catch {}
      });
      killer?.unref?.();
      return;
    } catch {}
  }
  try {
    child.kill?.('SIGTERM');
    const timer = setTimeout(() => {
      try { child.kill?.('SIGKILL'); } catch {}
    }, 3000);
    timer?.unref?.();
  } catch {}
}

/**
 * Stateful single-job runner for desktop-integrated `npx skills` operations.
 * Guarantees serial execution, bounded ANSI-stripped log streaming, tree
 * cancellation, and strict scope enforcement.
 */
export function createSkillsCliManager({
  getSkillRoot,
  getAllowedSkillIds,
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  existsSyncImpl = existsSync,
  onEvent = () => {},
  getLocale: getLocaleImpl = getLocale,
} = {}) {
  let active = null;
  let lastStdout = '';
  const activeLocale = () => getLocaleImpl?.() || getLocale();

  function emit(event) {
    try {
      onEvent(event);
    } catch {}
  }

  function snapshotJob(job) {
    if (!job) return null;
    return {
      jobId: job.jobId,
      action: job.action,
      adopt: job.adopt,
      skillIds: [...job.skillIds],
      command: job.command,
      running: true,
      startedAt: job.startedAt,
      logs: job.logs.slice(-MAX_LOG_LINES),
    };
  }

  function probeEnvironment() {
    const resolved = resolveNpxInvocation({ platform, env, existsSyncImpl });
    return {
      available: resolved.available,
      npxPath: resolved.npxPath,
      running: Boolean(active),
      activeJob: snapshotJob(active),
    };
  }

  function appendLog(job, stream, rawChunk) {
    if (!rawChunk) return;
    const cleaned = stripAnsi(rawChunk);
    if (stream === 'stdout') lastStdout += cleaned;
    const parts = cleaned.split('\n');
    const lastIndex = parts.length - 1;
    job.buffers[stream] += parts[0];
    for (let i = 1; i <= lastIndex; i += 1) {
      const line = job.buffers[stream];
      job.buffers[stream] = parts[i];
      pushLine(job, stream, line);
    }
  }

  function flushBuffers(job) {
    for (const stream of ['stdout', 'stderr']) {
      if (job.buffers[stream]) {
        pushLine(job, stream, job.buffers[stream]);
        job.buffers[stream] = '';
      }
    }
  }

  function pushLine(job, stream, line) {
    if (!line && stream === 'stderr') return;
    const entry = { stream, line, ts: Date.now() };
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    job.logs.push(entry);
    job.logBytes += lineBytes;
    while (job.logs.length > MAX_LOG_LINES || job.logBytes > MAX_LOG_BYTES) {
      const dropped = job.logs.shift();
      job.logBytes = Math.max(0, job.logBytes - (Buffer.byteLength(dropped.line, 'utf8') + 1));
    }
    emit({ jobId: job.jobId, type: 'log', stream, line, ts: entry.ts });
  }

  async function resolveAllowedSet() {
    if (typeof getAllowedSkillIds !== 'function') return DEFAULT_FALLBACK_IDS;
    try {
      const result = await getAllowedSkillIds();
      if (result instanceof Set && result.size) return result;
      if (Array.isArray(result) && result.length) return new Set(result);
    } catch {}
    return DEFAULT_FALLBACK_IDS;
  }

  async function run({ action, skillIds, adopt = false } = {}) {
    const locale = activeLocale();
    if (active) {
      return { ok: false, code: 'busy', error: t('desktop.skillsCli.busy', undefined, locale) };
    }
    if (action !== 'install' && action !== 'update') {
      return { ok: false, code: 'invalid-action', error: t('desktop.skillsCli.invalidAction', undefined, locale) };
    }
    const currentRoot = typeof getSkillRoot === 'function' ? await getSkillRoot() : '';
    if (!isStandardGlobalSkillRoot(currentRoot, homeDir, { platform })) {
      return { ok: false, code: 'non-standard-root', error: t('desktop.skillsCli.nonStandardRoot', undefined, locale) };
    }
    const allowedIds = await resolveAllowedSet();
    const checked = normalizeSkillIds(skillIds, allowedIds);
    if (!checked.ok) {
      return { ok: false, code: 'invalid-skill', error: checked.error };
    }
    const cliArgs = buildSkillsCliArgs({ action, skillIds: checked.skillIds, adopt: Boolean(adopt) });
    const displayCommand = formatSkillsCliCommand({ action, skillIds: checked.skillIds, adopt: Boolean(adopt) });
    const invocation = resolveNpxInvocation({ args: cliArgs, platform, env, existsSyncImpl });
    if (!invocation.available) {
      return { ok: false, code: 'npx-missing', error: t('desktop.skillsCli.npxMissing', undefined, locale), command: displayCommand };
    }

    const jobId = randomUUID();
    const job = {
      jobId,
      action,
      adopt: Boolean(adopt),
      skillIds: checked.skillIds,
      command: displayCommand,
      startedAt: new Date().toISOString(),
      cancelled: false,
      child: null,
      logs: [],
      logBytes: 0,
      buffers: { stdout: '', stderr: '' },
    };
    active = job;
    lastStdout = '';
    emit({ jobId, type: 'start', action, adopt: job.adopt, skillIds: [...checked.skillIds], command: displayCommand, startedAt: job.startedAt });

    return new Promise(resolve => {
      let settled = false;
      const finish = result => {
        if (settled) return;
        settled = true;
        flushBuffers(job);
        if (active === job) active = null;
        emit({ jobId, type: 'done', ...result, action, adopt: job.adopt, skillIds: [...checked.skillIds], command: displayCommand });
        resolve({ jobId, command: displayCommand, skillIds: [...checked.skillIds], ...result });
      };

      let child;
      try {
        child = spawnImpl(invocation.command, invocation.args, {
          cwd: homeDir,
          env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
      } catch (error) {
        finish({ ok: false, cancelled: false, exitCode: null, error: error?.message || String(error) });
        return;
      }
      job.child = child;
      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      child.stdout?.on?.('data', chunk => appendLog(job, 'stdout', chunk));
      child.stderr?.on?.('data', chunk => appendLog(job, 'stderr', chunk));
      child.once?.('error', error => {
        finish({ ok: false, cancelled: job.cancelled, exitCode: null, error: error?.message || String(error) });
      });
      child.once?.('close', (code, signal) => {
        const exitCode = typeof code === 'number' ? code : null;
        if (job.cancelled) {
          finish({ ok: false, cancelled: true, exitCode, signal: signal ?? null, error: t('desktop.skillsCli.cancelled', undefined, activeLocale()) });
          return;
        }
        if (exitCode === 0) {
          const summary = tryParseJsonSummary(lastStdout);
          finish({ ok: true, cancelled: false, exitCode: 0, summary });
          return;
        }
        const tail = job.logs.slice(-4).map(item => item.line).filter(Boolean).join(' ').trim();
        const fallbackMsg = t('desktop.skillsCli.failed', { code: exitCode ?? signal ?? 'unknown' }, activeLocale());
        finish({ ok: false, cancelled: false, exitCode, error: tail ? `${fallbackMsg}: ${tail}` : fallbackMsg });
      });
    });
  }

  function cancel(jobId) {
    if (!active || (jobId && active.jobId !== jobId)) {
      return { ok: false, code: 'no-active-job' };
    }
    active.cancelled = true;
    terminateChild(active.child, { platform, spawnImpl });
    return { ok: true, jobId: active.jobId };
  }

  function dispose() {
    if (!active) return;
    active.cancelled = true;
    terminateChild(active.child, { platform, spawnImpl });
    active = null;
  }

  return { probeEnvironment, run, cancel, dispose };
}
