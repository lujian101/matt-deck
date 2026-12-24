import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFile = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.dirname(path.dirname(currentFile));

/**
 * Compute expected NSIS installer path under `release/`.
 * @param {{ repoRoot: string, version: string, productName?: string }} options
 * @returns {string}
 */
export function resolveInstallerPath({ repoRoot, version, productName = 'MattDeck' }) {
  return path.join(repoRoot, 'release', `${productName} Setup ${version}.exe`);
}

/**
 * Parse Windows `tasklist /FO CSV /NH` output and return matching numeric PIDs.
 * @param {string} stdout
 * @param {string} [imageName]
 * @returns {number[]}
 */
export function parseTasklistCsv(stdout, imageName = 'MattDeck.exe') {
  const target = String(imageName).toLowerCase();
  const pids = [];
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('"')) continue;
    const cols = [];
    const cellRe = /"((?:[^"]|"")*)"/g;
    let match;
    while ((match = cellRe.exec(line)) !== null) {
      cols.push(match[1].replaceAll('""', '"'));
    }
    if (cols.length < 2) continue;
    if (cols[0].toLowerCase() !== target) continue;
    const pid = Number.parseInt(cols[1], 10);
    if (Number.isInteger(pid) && pid > 0) pids.push(pid);
  }
  return pids;
}

function escapeVbDouble(value) {
  return String(value ?? '').replaceAll('"', '""');
}

const PROMPT_PREFIX = 'mattdeck-update-prompt-';
const LAUNCH_PREFIX = 'mattdeck-update-launch-';
// A prompt script deletes itself once it has been answered, so one still on disk is a dialog
// still waiting. Past this age it is treated as abandoned (its host died) and replaced.
const PROMPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Build a self-contained VBScript that optionally prompts to close running
 * MattDeck instances and launches the NSIS installer. It is meant to be started by
 * Explorer through a shortcut (`launchDetachedPrompt`), so it sits outside the
 * calling command's process tree: a harness that reaps that tree when the command
 * returns cannot take the dialog with it, and the command itself does not wait
 * for the answer.
 * @param {{ installerPath: string, version: string, builtAt?: string, runningCount: number, autoClose?: boolean, cleanupFiles?: string[] }} options
 * @returns {string}
 */
export function buildUpdatePromptVbs({ installerPath, version, builtAt = '', runningCount, autoClose = false, cleanupFiles = [] }) {
  const escapedInstaller = escapeVbDouble(installerPath);
  const stamp = builtAt ? ` · 构建于 ${builtAt}` : '';
  const lines = [
    'Option Explicit',
    `Dim installer: installer = "${escapedInstaller}"`,
    'Dim shell: Set shell = CreateObject("WScript.Shell")',
  ];

  // Nothing waits on this script, so it handles a failed start itself: show where the installer is.
  const startInstaller = pad => [
    `${pad}On Error Resume Next`,
    `${pad}shell.Run """" & installer & """", 1, False`,
    `${pad}If Err.Number <> 0 Then`,
    `${pad}  Err.Clear`,
    `${pad}  shell.Run "explorer.exe /select,""" & installer & """", 1, False`,
    `${pad}End If`,
  ];
  const asked = runningCount > 0 && !autoClose;

  if (asked) {
    lines.push(
      `Dim choice: choice = MsgBox("已完成最新桌面版构建（v${escapeVbDouble(version)}${escapeVbDouble(stamp)}）。" & vbCrLf & "检测到「Matt 工作台」当前正在运行（托盘驻留）。" & vbCrLf & vbCrLf & "是：关闭旧实例并立即启动安装程序替换（登记与窗口配置保留）" & vbCrLf & "否：暂不关闭，仅打开安装包所在目录", vbYesNo + vbInformation, "Matt 工作台 — 桌面版更新就绪")`,
      'If choice <> vbYes Then',
      '  shell.Run "explorer.exe /select,""" & installer & """", 1, False',
      'Else',
    );
  }
  if (runningCount > 0) {
    // taskkill waits synchronously, so the installer starts only after the old instances are gone.
    lines.push('  shell.Run "taskkill /F /IM MattDeck.exe", 0, True');
  }
  // Either answer falls through to the cleanup below, so no path leaves the files behind.
  lines.push(...startInstaller(asked ? '  ' : ''));
  if (asked) {
    lines.push('End If');
  }

  // WSH reads the whole script before running it, so it can remove itself and its shortcut at the end.
  const remove = ['WScript.ScriptFullName', ...cleanupFiles.map(file => `"${escapeVbDouble(file)}"`)];
  lines.push(
    'Dim fso: Set fso = CreateObject("Scripting.FileSystemObject")',
    ...remove.map(target => `fso.DeleteFile ${target}, True`),
  );
  return lines.join('\r\n');
}

/**
 * Build the VBScript that writes a shortcut, run synchronously by `launchDetachedPrompt`.
 * @param {{ shortcutPath: string, targetPath: string, arguments: string, workingDirectory: string }} options
 * @returns {string}
 */
export function buildShortcutVbs({ shortcutPath, targetPath, arguments: args, workingDirectory }) {
  return [
    'Option Explicit',
    `Dim shortcut: Set shortcut = CreateObject("WScript.Shell").CreateShortcut("${escapeVbDouble(shortcutPath)}")`,
    `shortcut.TargetPath = "${escapeVbDouble(targetPath)}"`,
    `shortcut.Arguments = "${escapeVbDouble(args)}"`,
    `shortcut.WorkingDirectory = "${escapeVbDouble(workingDirectory)}"`,
    'shortcut.WindowStyle = 7',
    'shortcut.Save',
  ].join('\r\n');
}

/**
 * WSH reads .vbs as ANSI unless the file carries a UTF-16 LE BOM; encode accordingly.
 * @param {string} script
 * @returns {Buffer}
 */
export function encodeVbsFile(script) {
  const bom = Buffer.from([0xff, 0xfe]);
  return Buffer.concat([bom, Buffer.from(String(script ?? ''), 'utf16le')]);
}

export function buildInfoPathFor(repoRoot) {
  return path.join(repoRoot, 'build', 'build-info.json');
}

export function readBuildStamp(repoRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(buildInfoPathFor(repoRoot), 'utf8'));
    return typeof parsed.builtAt === 'string' ? parsed.builtAt : '';
  } catch {
    return '';
  }
}

/**
 * Write a script for WSH into the system temp dir under a unique name and return its path.
 * @param {string} prefix
 * @param {string} script
 * @returns {string}
 */
export function writeScript(prefix, script) {
  const filePath = path.join(os.tmpdir(), `${prefix}${process.pid}-${Date.now()}.vbs`);
  fs.writeFileSync(filePath, encodeVbsFile(script));
  return filePath;
}

/** The prompt's path on disk before it is written; its shortcut sits beside it. */
function promptPath() {
  return path.join(os.tmpdir(), `${PROMPT_PREFIX}${process.pid}-${Date.now()}.vbs`);
}

/** @param {string} vbsPath */
export function shortcutPathFor(vbsPath) {
  return vbsPath.replace(/\.vbs$/i, '.lnk');
}

/**
 * Parse CLI flags for the local update workflow.
 * @param {string[]} [argv]
 * @returns {{ skipBuild: boolean, autoClose: boolean, noPrompt: boolean, openDir: boolean, waitPrompt: boolean }}
 */
export function parseCliArgs(argv = []) {
  const args = new Set(argv);
  return {
    skipBuild: args.has('--skip-build'),
    autoClose: args.has('--auto-close'),
    noPrompt: args.has('--no-prompt'),
    openDir: args.has('--open-dir'),
    waitPrompt: args.has('--wait-prompt'),
  };
}

/**
 * Sort prompt files in the temp dir. The prompt script deletes itself once answered, so one
 * still on disk is a dialog still waiting; one older than a day had a host that died.
 * @param {{ name: string, isFile: boolean, mtimeMs: number }[]} entries
 * @param {number} [now]
 * @returns {{ stale: string[], pending: string[] }}
 */
export function classifyPromptFiles(entries, now = Date.now()) {
  const stale = [];
  const pending = [];
  for (const entry of entries) {
    if (!entry.isFile || !entry.name.startsWith(PROMPT_PREFIX) || !entry.name.endsWith('.vbs')) continue;
    (now - entry.mtimeMs > PROMPT_MAX_AGE_MS ? stale : pending).push(entry.name);
  }
  return { stale, pending };
}

/**
 * Remove abandoned prompts and their shortcuts, then say when the dialog still waiting was shown.
 * @param {number} [now]
 * @returns {number | null} mtime of the pending prompt, or null when none is
 */
function sweepPrompts(now = Date.now()) {
  const directory = os.tmpdir();
  const entries = [];
  for (const name of fs.readdirSync(directory)) {
    if (!name.startsWith(PROMPT_PREFIX)) continue;
    try {
      const stat = fs.statSync(path.join(directory, name));
      entries.push({ name, isFile: stat.isFile(), mtimeMs: stat.mtimeMs });
    } catch {
      // Gone by the time we looked at it: another run or the prompt itself removed it.
    }
  }
  const { stale, pending } = classifyPromptFiles(entries, now);
  for (const name of stale) {
    for (const file of [name, shortcutPathFor(name)]) {
      try { fs.rmSync(path.join(directory, file), { force: true }); } catch {}
    }
  }
  return pending.length ? entries.find(entry => entry.name === pending[0]).mtimeMs : null;
}

function windowsTool(name) {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
}

// Explorer lives in the Windows folder itself, not under System32.
function explorerPath() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
}

/**
 * Write the shortcut through which Explorer will start the prompt.
 * @param {{ shortcutPath: string, targetPath: string, arguments: string, workingDirectory: string }} options
 * @returns {boolean} whether the shortcut exists afterwards
 */
export function createShortcut(options) {
  const helperPath = writeScript(LAUNCH_PREFIX, buildShortcutVbs(options));
  try {
    const result = spawnSync(windowsTool('cscript.exe'), ['//nologo', helperPath],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return result.status === 0 && fs.existsSync(options.shortcutPath);
  } catch {
    return false;
  } finally {
    try { fs.rmSync(helperPath, { force: true }); } catch {}
  }
}

/**
 * Have Explorer start the prompt through a shortcut. Explorer is outside the calling
 * command's process tree and job object, so the dialog outlives the command, and the
 * command does not wait for the answer.
 * @param {string} vbsPath
 * @returns {{ ok: boolean, reason?: string }}
 */
export function launchDetachedPrompt(vbsPath) {
  const shortcutPath = shortcutPathFor(vbsPath);
  const written = createShortcut({
    shortcutPath,
    targetPath: windowsTool('wscript.exe'),
    arguments: `"${vbsPath}"`,
    workingDirectory: path.dirname(vbsPath),
  });
  if (!written) return { ok: false, reason: '未能创建启动快捷方式' };
  try {
    spawn(explorerPath(), [shortcutPath], { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    return { ok: false, reason: error?.message || String(error) };
  }
  return { ok: true };
}

/** Show the installer in File Explorer without asking anything. */
function revealInstaller(installerPath) {
  spawn(explorerPath(), ['/select,' + installerPath], { detached: true, stdio: 'ignore' }).unref();
}

function runNpmScript(scriptName, cwd) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npmCmd, ['run', scriptName], {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`npm run ${scriptName} 失败（退出码 ${result.status ?? 1}）`);
  }
}

function countRunningInstances() {
  if (process.platform !== 'win32') return 0;
  try {
    const stdout = execFileSync('tasklist', ['/FI', 'IMAGENAME eq MattDeck.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return parseTasklistCsv(stdout, 'MattDeck.exe').length;
  } catch {
    return 0;
  }
}

export async function main(argv = process.argv.slice(2), { repoRoot = defaultRepoRoot } = {}) {
  const flags = parseCliArgs(argv);
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const version = String(pkg.version || '0.1.0');

  if (!flags.skipBuild) {
    runNpmScript('check', repoRoot);
    runNpmScript('test', repoRoot);
    runNpmScript('dist', repoRoot);
  }

  const installerPath = resolveInstallerPath({ repoRoot, version });
  if (!fs.existsSync(installerPath)) {
    throw new Error(`未找到安装包：${installerPath}`);
  }

  console.log(`桌面版安装包已就绪（v${version}）：${installerPath}`);
  if (process.platform !== 'win32') {
    console.log('非 Windows 平台，已完成构建检查；请按需手动安装。');
    return;
  }

  const runningCount = countRunningInstances();
  console.log(`当前运行中的 MattDeck.exe 实例数：${runningCount}`);
  if (flags.openDir) {
    revealInstaller(installerPath);
    console.log('已在资源管理器中定位安装包：不弹确认框，也不处理运行中的实例。');
    return;
  }
  if (flags.noPrompt) {
    return;
  }

  const waitingSince = sweepPrompts();
  if (waitingSince !== null) {
    console.log(`已有一个更新确认框在等待选择（${new Date(waitingSince).toLocaleString('zh-CN', { hour12: false })} 弹出），本次不重复弹出。`);
    return;
  }

  const builtAt = readBuildStamp(repoRoot);
  const vbsPath = promptPath();
  const asks = runningCount > 0 && !flags.autoClose;
  // The prompt removes its own shortcut once it has run; a prompt waited on has no shortcut.
  const script = buildUpdatePromptVbs({
    installerPath,
    version,
    builtAt,
    runningCount,
    autoClose: flags.autoClose,
    cleanupFiles: flags.waitPrompt ? [] : [shortcutPathFor(vbsPath)],
  });
  fs.writeFileSync(vbsPath, encodeVbsFile(script));
  const announced = '安装包版本：' + version + (builtAt ? ' · 构建于 ' + builtAt : '');

  if (flags.waitPrompt) {
    try {
      console.log(asks ? `更新确认框已弹出（${announced}），请在你的桌面查看并选择；本命令等待选择完成后返回。` : '正在启动桌面安装程序向导。');
      const exitCode = await new Promise(resolve => {
        const child = spawn(windowsTool('wscript.exe'), [vbsPath], { stdio: 'ignore', windowsHide: true });
        child.on('exit', code => resolve(code ?? 0));
        child.on('error', () => resolve(1));
      });
      if (exitCode !== 0) {
        console.log(`确认框进程异常退出（退出码 ${exitCode}），已改为打开安装包所在目录。`);
        revealInstaller(installerPath);
      }
    } finally {
      try { fs.rmSync(vbsPath, { force: true }); } catch {}
    }
    return;
  }

  // Default: the dialog is Explorer's, not this command's. An agent that runs this command is
  // done once the dialog is up, instead of holding a host task open until someone clicks.
  const launched = launchDetachedPrompt(vbsPath);
  if (!launched.ok) {
    try { fs.rmSync(vbsPath, { force: true }); } catch {}
    revealInstaller(installerPath);
    console.log(`无法脱离当前进程拉起确认框（${launched.reason}），已打开安装包所在目录，请手动运行安装程序。`);
    return;
  }
  console.log(asks
    ? `更新确认框已弹出（${announced}），请在桌面查看并选择。`
    : `桌面安装程序向导已拉起（${announced}）。`);
  console.log('确认框由资源管理器单独拉起，本命令到此返回，不等待选择，选择结果也不回传。');
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile);
if (isEntry) {
  main().catch(error => {
    console.error(error?.message || String(error));
    process.exit(1);
  });
}
