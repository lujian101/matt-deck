import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { within, isTempHandoffFile, resolveAuthorizedRoots, isPathAllowedByRoots, slash } from '../catalog.mjs';
import { resolveSkillRoot } from '../skills.mjs';
import { getLocale, normalizeLocale, t } from '../public/i18n.mjs';
import { createHumanAcceptanceEditor, createTicketAcceptance, createTicketWriter } from './acceptance.mjs';

const markdownFile = /\.(?:md|markdown)$/i;

// Path containment with the platform's case semantics: Windows file systems
// treat names case-insensitively, so `Docs` and `docs` are the same mount.
const withinFoldKey = value => (process.platform === 'win32' ? value.toLowerCase() : value);
const withinFold = (root, file) => within(withinFoldKey(root), withinFoldKey(file));
const resolveActiveLocale = (locale, getLocaleImpl) =>
  normalizeLocale(typeof getLocaleImpl === 'function' ? getLocaleImpl() : locale) || getLocale();

/**
 * Resolve and authorize a local path against registered projects, handoffs
 * and the system-level skill install root.
 * @param {{ projects?: Array<{ root?: string }>, handoffs?: Array<{ file?: string }> }} config
 * @param {string} rawPath
 * @param {'folder'|'terminal'|'reveal'|'open-markdown'} mode
 * @param {{ skillRoot?: string }} [options] System-level skill install directory;
 *   files inside it may be revealed or opened as Markdown even though it is
 *   not a registered project — skill documents are maintained by the skills
 *   CLI, not by any single project.
 * @returns {Promise<string>} Canonical target path on disk.
 */
export async function resolveAllowedTarget(config, rawPath, mode, { skillRoot = '', locale } = {}) {
  const input = String(rawPath ?? '').trim();
  if (!input) throw new Error(t('desktop.error.targetEmpty', undefined, locale));

  const resolved = path.resolve(input);
  let canonical;
  let stat;
  try {
    canonical = await fs.realpath(resolved);
    stat = await fs.stat(canonical);
  } catch {
    throw new Error(t('desktop.error.targetMissing', undefined, locale));
  }

  const projectRoots = [];
  // Per-project authorization snapshot: only projects that registered
  // `allowedLinks` get one; an unresolvable or invalid entry is skipped by
  // `resolveAuthorizedRoots` and grants nothing.
  const projectBoundaries = [];
  for (const project of config?.projects ?? []) {
    if (!project?.root) continue;
    try {
      const rootInput = path.resolve(project.root);
      const rootReal = await fs.realpath(rootInput);
      if (!(await fs.stat(rootReal)).isDirectory()) continue;
      projectRoots.push(rootReal);
      if (Array.isArray(project.allowedLinks) && project.allowedLinks.length) {
        try {
          projectBoundaries.push(await resolveAuthorizedRoots(rootInput, project.allowedLinks));
        } catch {
          // A broken project root must not abort the whole authorization pass.
        }
      }
    } catch {}
  }

  // Condition A (logical path): the input sits inside the registered project
  // root and under one of its mounts, and the real path stays inside that
  // mount's real root. The mount root itself is admissible; mode/type checks
  // below narrow what may actually be opened.
  // Condition B (real path): the caller passed an already-resolved physical
  // path inside a mount's real root and the real path stays there.
  const inAllowedMount = projectBoundaries.some(boundary => {
    // Derive the project-relative path on case-folded keys: win32
    // `path.relative` compares segments case-sensitively, so a registration
    // whose casing differs from the disk would otherwise mangle the result.
    // The match itself already lowercases keys, so a folded rel is harmless.
    const rel = slash(path.relative(withinFoldKey(path.resolve(boundary.root)), withinFoldKey(resolved)));
    const logical = Boolean(rel && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel)
      && isPathAllowedByRoots(rel, canonical, boundary, { allowMountItself: true }));
    if (logical) return true;
    for (const { mountReal } of boundary.mounts.values()) {
      if (withinFold(mountReal, resolved) && withinFold(mountReal, canonical)) return true;
    }
    return false;
  });

  const handoffFiles = [];
  for (const handoff of config?.handoffs ?? []) {
    if (!handoff?.file) continue;
    try {
      const fileReal = await fs.realpath(path.resolve(handoff.file));
      if ((await fs.stat(fileReal)).isFile()) handoffFiles.push(fileReal);
    } catch {}
  }

  let skillRootReal = null;
  if (skillRoot) {
    try {
      const candidate = await fs.realpath(path.resolve(skillRoot));
      if ((await fs.stat(candidate)).isDirectory()) skillRootReal = candidate;
    } catch {}
  }

  const normalizeKey = value => (process.platform === 'win32' ? value.toLowerCase() : value);
  const inProject = projectRoots.some(rootReal => within(rootReal, canonical));
  const isRegisteredHandoff = handoffFiles.some(fileReal => normalizeKey(fileReal) === normalizeKey(canonical));
  const inSkillRoot = Boolean(skillRootReal) && within(skillRootReal, canonical);

  if (mode === 'folder' || mode === 'terminal') {
    if (!stat.isDirectory()) throw new Error(t('desktop.error.notDirectory', undefined, locale));
    if (!inProject && !inAllowedMount) throw new Error(t('desktop.error.outsideProjects', undefined, locale));
    return canonical;
  }

  if (mode === 'reveal') {
    if (!stat.isFile() && !stat.isDirectory()) throw new Error(t('desktop.error.targetMissing', undefined, locale));
    const autoHandoff = stat.isFile() && await isTempHandoffFile(canonical);
    if (!inProject && !inAllowedMount && !isRegisteredHandoff && !autoHandoff && !inSkillRoot) throw new Error(t('desktop.error.outsideProjects', undefined, locale));
    return canonical;
  }

  if (mode === 'open-markdown') {
    if (!stat.isFile()) throw new Error(t('desktop.error.notFile', undefined, locale));
    if (!markdownFile.test(canonical)) throw new Error(t('desktop.error.markdownOnly', undefined, locale));
    const autoHandoff = await isTempHandoffFile(canonical);
    if (!inProject && !inAllowedMount && !isRegisteredHandoff && !autoHandoff && !inSkillRoot) throw new Error(t('desktop.error.outsideProjects', undefined, locale));
    return canonical;
  }

  throw new Error(t('desktop.error.unsupportedMode', undefined, locale));
}

/**
 * Build prioritized terminal launch candidates for a directory.
 * `verifyExit` marks a launcher that always starts and only reports failure
 * through its exit code (macOS `open` when the target app is not installed).
 * @param {string} dir
 * @param {string} [platform]
 * @returns {Array<{ command: string, args: string[], verifyExit?: boolean }>}
 */
export function buildTerminalCandidates(dir, platform = process.platform) {
  if (platform === 'darwin') {
    return [
      { command: 'open', args: ['-a', 'iTerm', dir], verifyExit: true },
      { command: 'open', args: ['-a', 'Terminal', dir], verifyExit: true },
    ];
  }
  if (platform === 'linux') {
    // x-terminal-emulator targets an unknown terminal and xterm has no
    // directory flag; both rely on the spawn cwd like every candidate does.
    return [
      { command: 'x-terminal-emulator', args: [] },
      { command: 'gnome-terminal', args: ['--working-directory', dir] },
      { command: 'konsole', args: ['--workdir', dir] },
      { command: 'xfce4-terminal', args: [`--working-directory=${dir}`] },
      { command: 'alacritty', args: ['--working-directory', dir] },
      { command: 'kitty', args: ['--directory', dir] },
      { command: 'xterm', args: [] },
    ];
  }
  if (platform !== 'win32') return [];
  const escaped = String(dir).replaceAll("'", "''");
  return [
    { command: 'wt.exe', args: ['-d', dir] },
    { command: 'powershell.exe', args: ['-NoExit', '-Command', `Set-Location -LiteralPath '${escaped}'`] },
    { command: 'cmd.exe', args: ['/K', 'cd', '/d', dir] },
  ];
}

function trySpawn({ command, args, verifyExit = false }, dir, spawnImpl) {
  return new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    let child;
    try {
      child = spawnImpl(command, args, {
        cwd: dir,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
    } catch {
      finish(false);
      return;
    }
    if (!child || typeof child.once !== 'function') {
      finish(false);
      return;
    }
    child.once('error', () => finish(false));
    child.once('spawn', () => {
      try { child.unref?.(); } catch {}
      if (!verifyExit) {
        finish(true);
        return;
      }
      // A launcher that always starts only reveals failure through its exit code.
      child.once('exit', code => finish(code === 0));
    });
  });
}

/**
 * Launch an interactive terminal window rooted at `dir`.
 * @param {string} dir
 * @param {{ platform?: string, spawnImpl?: typeof spawn }} [options]
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function launchTerminal(dir, { platform = process.platform, spawnImpl = spawn, locale } = {}) {
  const candidates = buildTerminalCandidates(dir, platform);
  if (!candidates.length) {
    return { ok: false, error: t('desktop.error.terminalUnsupported', undefined, locale) };
  }
  for (const candidate of candidates) {
    const ok = await trySpawn(candidate, dir, spawnImpl);
    if (ok) return { ok: true };
  }
  return { ok: false, error: t('desktop.error.terminalFailed', undefined, locale) };
}

/**
 * Create desktop shell action handlers bound to config lookup and Electron shell.
 * @param {{
 *   readConfigImpl: () => Promise<any>,
 *   shellImpl: { openPath: (p: string) => Promise<string>, showItemInFolder: (p: string) => void },
 *   launchTerminalImpl?: typeof launchTerminal,
 *   skillRoot?: string | ((config: any) => string | Promise<string>),
 *   getSkillRoot?: (config: any) => string | { root?: string } | Promise<string | { root?: string }>,
 * }} deps
 */
export function createDesktopActions({
  readConfigImpl,
  shellImpl,
  launchTerminalImpl = launchTerminal,
  skillRoot = '',
  getSkillRoot,
  locale,
  getLocale: getLocaleImpl,
}) {
  const activeLocale = () => resolveActiveLocale(locale, getLocaleImpl);

  async function resolveCurrentSkillRoot(config) {
    const resolver = typeof getSkillRoot === 'function'
      ? getSkillRoot
      : typeof skillRoot === 'function'
        ? skillRoot
        : null;
    if (resolver) {
      const value = await resolver(config);
      if (typeof value === 'string') return value;
      return value && typeof value.root === 'string' ? value.root : '';
    }
    if (typeof skillRoot === 'string' && skillRoot.trim()) return skillRoot;
    return resolveSkillRoot({ configuredSkillRoot: config?.skillRoot ?? '' }).root;
  }

  async function runWithTarget(rawPath, mode, runner) {
    const reqLocale = activeLocale();
    try {
      const config = await readConfigImpl();
      const currentSkillRoot = await resolveCurrentSkillRoot(config);
      const target = await resolveAllowedTarget(config, rawPath, mode, { skillRoot: currentSkillRoot, locale: reqLocale });
      return await runner(target, reqLocale);
    } catch (error) {
      return { ok: false, error: error?.message || t('desktop.error.actionFailed', undefined, reqLocale) };
    }
  }

  const writerOptions = { readConfigImpl, getLocale: activeLocale };
  const ticketWriter = createTicketWriter(writerOptions);
  return {
    acceptTicket: createTicketAcceptance({ ...writerOptions, writer: ticketWriter }),
    setHumanAcceptance: createHumanAcceptanceEditor({ ...writerOptions, writer: ticketWriter }),
    openFolder: rawPath => runWithTarget(rawPath, 'folder', async target => {
      const err = await shellImpl.openPath(target);
      return err ? { ok: false, error: err } : { ok: true };
    }),
    revealFile: rawPath => runWithTarget(rawPath, 'reveal', async target => {
      shellImpl.showItemInFolder(target);
      return { ok: true };
    }),
    openFile: rawPath => runWithTarget(rawPath, 'open-markdown', async target => {
      const err = await shellImpl.openPath(target);
      return err ? { ok: false, error: err } : { ok: true };
    }),
    openTerminal: rawPath => runWithTarget(rawPath, 'terminal', async (target, reqLocale) => launchTerminalImpl(target, { locale: reqLocale })),
  };
}
