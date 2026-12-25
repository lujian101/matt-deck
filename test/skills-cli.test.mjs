import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  buildSkillsCliArgs,
  createSkillsCliManager,
  formatSkillsCliCommand,
  normalizeSkillIds,
  resolveNpxInvocation,
  stripAnsi,
} from '../desktop/skills-cli.mjs';
import { getLocale, setLocale } from '../public/i18n.mjs';

const previousLocale = getLocale();
beforeEach(() => setLocale('zh-CN'));
afterEach(() => setLocale(previousLocale));

function createFakeChild(pid = 4321) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.unref = () => {};
  return child;
}

describe('skills-cli helpers', () => {
  it('builds strictly scoped add and update commands', () => {
    assert.deepEqual(
      buildSkillsCliArgs({ action: 'install', skillIds: ['tdd', 'triage'] }),
      ['--yes', 'skills@latest', 'add', 'mattpocock/skills', '-g', '-s', 'tdd', 'triage', '-y', '--json', '--no-telemetry'],
    );
    assert.deepEqual(
      buildSkillsCliArgs({ action: 'update', skillIds: ['tdd'], adopt: true }),
      ['--yes', 'skills@latest', 'add', 'mattpocock/skills', '-g', '-s', 'tdd', '-y', '--json', '--no-telemetry'],
    );
    assert.deepEqual(
      buildSkillsCliArgs({ action: 'update', skillIds: ['tdd', 'research'] }),
      ['--yes', 'skills@latest', 'update', 'tdd', 'research', '-g', '-y', '--source', 'mattpocock/skills', '--json'],
    );
    assert.equal(
      formatSkillsCliCommand({ action: 'update', skillIds: ['tdd'] }),
      'npx skills@latest update tdd -g -y --source mattpocock/skills',
    );
    assert.equal(
      formatSkillsCliCommand({ action: 'install', skillIds: ['wizard'] }),
      'npx skills@latest add mattpocock/skills -g -s wizard -y',
    );
  });

  it('rejects invalid skill ids and enforces allowlist', () => {
    assert.equal(normalizeSkillIds([]).ok, false);
    assert.equal(normalizeSkillIds(['tdd; rm -rf /']).ok, false);
    assert.equal(normalizeSkillIds(['--all']).ok, false);
    assert.equal(normalizeSkillIds(['tdd', 'tdd']).skillIds.length, 1);
    assert.equal(normalizeSkillIds(['obsidian-cli'], new Set(['tdd'])).ok, false);
    assert.equal(stripAnsi('\u001b[32mOK\u001b[0m\r'), 'OK');
  });

  it('prefers node.exe + npx-cli.js on Windows and safely falls back to cmd.exe for shims', () => {
    const nodeDir = 'C:\\node';
    const npxCmd = path.win32.join(nodeDir, 'npx.cmd');
    const nodeExe = path.win32.join(nodeDir, 'node.exe');
    const npxCliJs = path.win32.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
    const env = { PATH: nodeDir, ComSpec: 'C:\\Windows\\System32\\cmd.exe' };

    const direct = resolveNpxInvocation({
      args: ['--yes', 'skills@latest', 'update', 'tdd', '-g', '-y', '--source', 'mattpocock/skills'],
      platform: 'win32',
      env,
      existsSyncImpl: target => [npxCmd, nodeExe, npxCliJs].includes(path.win32.normalize(target)),
    });
    assert.equal(direct.available, true);
    assert.equal(direct.viaCmd, false);
    assert.equal(path.win32.normalize(direct.command), nodeExe);
    assert.equal(path.win32.normalize(direct.args[0]), npxCliJs);

    const shim = resolveNpxInvocation({
      args: ['--yes', 'skills@latest', 'update', 'tdd'],
      platform: 'win32',
      env,
      existsSyncImpl: target => path.win32.normalize(target) === npxCmd,
    });
    assert.equal(shim.available, true);
    assert.equal(shim.viaCmd, true);
    assert.equal(shim.command, env.ComSpec);
    assert.deepEqual(shim.args.slice(0, 2), ['/d', '/c']);

    const unsafe = resolveNpxInvocation({
      args: ['tdd&calc'],
      platform: 'win32',
      env,
      existsSyncImpl: target => path.win32.normalize(target) === npxCmd,
    });
    assert.equal(unsafe.available, false);
    assert.equal(unsafe.reason, 'unsafe-cmd-args');
  });
});

describe('createSkillsCliManager', () => {
  const homeDir = path.join('C:', 'Users', 'Tester');
  const standardRoot = path.join(homeDir, '.agents', 'skills');

  function createFixture({ currentRoot = standardRoot, platform = 'win32' } = {}) {
    const events = [];
    const calls = [];
    const children = [];
    const manager = createSkillsCliManager({
      homeDir,
      platform,
      env: { PATH: 'C:\\node' },
      getSkillRoot: async () => currentRoot,
      getAllowedSkillIds: async () => new Set(['tdd', 'triage', 'wizard']),
      existsSyncImpl: target => {
        const norm = path.win32.normalize(target);
        return [
          'C:\\node\\npx.cmd',
          'C:\\node\\node.exe',
          'C:\\node\\node_modules\\npm\\bin\\npx-cli.js',
        ].includes(norm);
      },
      spawnImpl: (command, args, options) => {
        calls.push({ command, args, options });
        const child = createFakeChild(5000 + children.length);
        if (command !== 'taskkill') children.push(child);
        return child;
      },
      onEvent: event => events.push(event),
    });
    return { manager, events, calls, children };
  }

  it('blocks non-standard roots, unknown skills, and concurrent runs', async () => {
    const nonStandard = createFixture({ currentRoot: path.join(homeDir, '.claude', 'skills') });
    assert.equal((await nonStandard.manager.run({ action: 'update', skillIds: ['tdd'] })).code, 'non-standard-root');

    const { manager, children } = createFixture();
    assert.equal((await manager.run({ action: 'update', skillIds: ['obsidian-cli'] })).code, 'invalid-skill');

    const firstPromise = manager.run({ action: 'update', skillIds: ['tdd'] });
    // Yield microtask so active job is assigned after async checks.
    await new Promise(resolve => setImmediate(resolve));
    const second = await manager.run({ action: 'update', skillIds: ['triage'] });
    assert.equal(second.code, 'busy');

    children[0].stdout.emit('data', '\u001b[32mUpdating tdd...\u001b[0m\n[{"name":"tdd"}]\n');
    children[0].emit('close', 0, null);
    const first = await firstPromise;
    assert.equal(first.ok, true);
    assert.equal(first.exitCode, 0);
    assert.equal(first.summary.count, 1);
  });

  it('streams ANSI-cleaned logs, cancels process tree on Windows, and surfaces non-zero exits', async () => {
    const { manager, events, calls, children } = createFixture({ platform: 'win32' });
    const runPromise = manager.run({ action: 'install', skillIds: ['wizard'] });
    await new Promise(resolve => setImmediate(resolve));
    children[0].stderr.emit('data', '\u001b[33mDownloading...\u001b[0m\n');
    const cancelResult = manager.cancel();
    assert.equal(cancelResult.ok, true);
    assert.equal(calls.at(-1).command, 'taskkill');
    assert.deepEqual(calls.at(-1).args, ['/PID', '5000', '/T', '/F']);
    children[0].emit('close', 1, null);
    const cancelled = await runPromise;
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.cancelled, true);
    assert.ok(events.some(event => event.type === 'log' && event.line === 'Downloading...'));

    const failRun = manager.run({ action: 'update', skillIds: ['tdd'] });
    await new Promise(resolve => setImmediate(resolve));
    children[1].stderr.emit('data', 'Network error\n');
    children[1].emit('close', 2, null);
    const failed = await failRun;
    assert.equal(failed.ok, false);
    assert.equal(failed.cancelled, false);
    assert.equal(failed.exitCode, 2);
    assert.match(failed.error, /Network error/);
  });

  it('wires preload and trusted main-frame IPC handlers', async () => {
    const [mainSrc, preloadSrc] = await Promise.all([
      fs.readFile(path.resolve('desktop/main.mjs'), 'utf8'),
      fs.readFile(path.resolve('desktop/preload.cjs'), 'utf8'),
    ]);
    for (const channel of ['matt:skills-cli-status', 'matt:skills-cli-run', 'matt:skills-cli-cancel']) {
      assert.ok(mainSrc.includes(`ipcMain.handle('${channel}'`), `missing IPC handler ${channel}`);
    }
    assert.ok(mainSrc.includes("win.webContents.send('matt:skills-cli-event'"));
    assert.ok(mainSrc.includes('skillsCli?.dispose()'));
    for (const method of ['getSkillsCliStatus', 'runSkillsCli', 'cancelSkillsCli', 'onSkillsCliEvent']) {
      assert.ok(preloadSrc.includes(`${method}:`), `missing preload bridge ${method}`);
    }
  });
});
