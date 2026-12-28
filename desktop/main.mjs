import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, net, protocol, screen, shell,
} from 'electron';
import { createRouter, readConfig } from '../routes.mjs';
import { resolveSkillRoot } from '../skills.mjs';
import { getLocale, normalizeLocale, resolveLocale, setLocale, t } from '../public/i18n.mjs';
import { createDesktopActions } from './actions.mjs';
import { createSkillsCliManager } from './skills-cli.mjs';
import { buildRelaunchArgs, DEBUG_PORT, isDebugActive } from './debug.mjs';
import { createProtocolHandler, isInternalUrl } from './protocol.mjs';
import { buildAppMenuTemplate, buildTrayMenuTemplate, buildTrayTooltip, loginItemLaunchArgs, resolveCloseBehavior, resolveTrayIconPath, shouldStartHidden } from './tray.mjs';
import { createProjectsWatcher } from './watcher.mjs';
import { createAppUpdater } from './updater.mjs';
import {
  clampWindowBounds, configPathFor, desktopSettingsPathFor, ensureDataDir, loadDesktopSettings,
  loadDesktopSettingsSync, loadWindowState, localOverlaysDirFor, migrateLegacyConfig, planInitialMaximize, resolveAutoCheckUpdates, resolveDataDir,
  resolveSavedMaximized, saveDesktopSettings, saveWindowState, saveWindowStateSync, ticketOverlayPathFor,
  windowStatePathFor,
} from './store.mjs';
import { isSafeProjectOverlayId } from '../ticket-overlay-protocol.mjs';

const desktopRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(desktopRoot);
const packaged = app.isPackaged;
const appRoot = packaged ? path.join(process.resourcesPath, 'app') : repoRoot;
const assetRoot = packaged ? path.join(appRoot, 'public') : path.join(repoRoot, 'public');
const iconPath = path.join(appRoot, 'build', 'icon.png');
const startedHidden = shouldStartHidden(process.argv);
const loginItem = { path: process.execPath, args: loginItemLaunchArgs({ packaged, repoRoot }) };

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

app.setName('matt-deck');
app.setPath('userData', path.join(app.getPath('appData'), 'matt-deck'));
// Matches appId in electron-builder.yml so Windows toast notifications resolve to the installed app.
if (process.platform === 'win32') app.setAppUserModelId('dev.lujian.mattdeck');

// Chromium reads --remote-debugging-port only during startup, so the persisted
// debug-mode intent is applied to the command line right here, before ready.
// This does not depend on how the process was launched (installer, autostart,
// tray relaunch) — only on the saved setting.
const bootDataDir = resolveDataDir({ packaged, userDataPath: app.getPath('userData'), repoRoot });
const bootSettings = loadDesktopSettingsSync(desktopSettingsPathFor(bootDataDir));
if (bootSettings.debugMode && !app.commandLine.hasSwitch('remote-debugging-port')) {
  app.commandLine.appendSwitch('remote-debugging-port', String(DEBUG_PORT));
}

let win = null;
let tray = null;
let route = null;
let projectsWatcher = null;
let skillsCli = null;
let appUpdater = null;
let stateFile = null;
let settingsFile = null;
let desktopSettings = { debugMode: false };
let trayRefresh = null;
let saveTimer = null;
let creatingWindow = null;
let isQuitting = false;
let hintShown = false;
let pendingMaximize = false;

// Truth for this session: Chromium parsed the switch at launch. The saved
// intent in desktop-settings.json only takes effect on the next launch.
const debugActive = isDebugActive(app.commandLine);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('before-quit', () => { isQuitting = true; });
  app.on('window-all-closed', () => { /* keep the tray process alive */ });
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox(t('desktop.dialog.startupFailed'), error?.stack ?? String(error));
    app.quit();
  });
}

async function start() {
  const dataDir = resolveDataDir({ packaged, userDataPath: app.getPath('userData'), repoRoot });
  await ensureDataDir(dataDir);
  settingsFile = desktopSettingsPathFor(dataDir);
  desktopSettings = await loadDesktopSettings(settingsFile);
  setLocale(resolveLocale({ preferred: desktopSettings.locale, systemLocale: app.getLocale() }));
  const configPath = configPathFor(dataDir);
  const candidates = [
    process.env.MATT_DECK_LEGACY_DECK ? path.resolve(process.env.MATT_DECK_LEGACY_DECK) : null,
    packaged ? path.join(appRoot, 'build', 'seed-deck.json') : path.join(repoRoot, 'deck.local.json'),
  ].filter(Boolean);
  await migrateLegacyConfig({ configPath, candidates });
  const localOverlaysDir = localOverlaysDirFor(dataDir);
  route = createRouter({
    configPath,
    appRoot,
    defaultProjectsEnv: '[]',
    assetRoot,
    demoRoot: path.join(dataDir, 'demo-project'),
    ticketOverlayPath: ticketOverlayPathFor(dataDir),
    localOverlaysDir,
    onCatalog: projects => projectsWatcher?.observeCatalog(projects)?.catch(() => {}),
    getDefaultLocale: () => getLocale(),
  });
  protocol.handle('app', createProtocolHandler(route, { getDefaultLocale: () => getLocale() }));
  stateFile = windowStatePathFor(dataDir);
  await createWindow();
  createTray();
  watchRendererAssets();
  projectsWatcher = createProjectsWatcher({
    configPath,
    appRoot,
    defaultProjectsEnv: '[]',
    localOverlaysDir,
    onProjectsChanged: () => {
      if (win && !win.isDestroyed()) win.webContents.send('matt:projects-changed');
    },
  });
  app.on('will-quit', () => {
    try { projectsWatcher?.close(); } catch {}
    try { skillsCli?.dispose(); } catch {}
    try { appUpdater?.dispose(); } catch {}
  });
  appUpdater = createAppUpdater({
    currentVersion: app.getVersion(),
    packaged,
    dataDir,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath,
    env: process.env,
    fetchImpl: (url, init) => net.fetch(url, init),
    shellImpl: shell,
    getLocale: () => getLocale(),
    getSettings: () => desktopSettings,
    patchSettings: patch => patchDesktopSettings(patch),
    onStateChange: nextState => {
      trayRefresh?.();
      if (win && !win.isDestroyed()) win.webContents.send('matt:update-state', nextState);
    },
    onQuitForInstall: () => {
      isQuitting = true;
      app.quit();
    },
  });
  void appUpdater.cleanup().catch(() => {});
  appUpdater.startSchedule();
  trayRefresh?.();
  const desktopActions = createDesktopActions({
    readConfigImpl: () => readConfig({ configPath, appRoot, defaultProjectsEnv: '[]' }),
    shellImpl: shell,
    getSkillRoot: config => resolveSkillRoot({ configuredSkillRoot: config?.skillRoot ?? '' }).root,
    getLocale: () => getLocale(),
  });
  skillsCli = createSkillsCliManager({
    getSkillRoot: async () => {
      const config = await readConfig({ configPath, appRoot, defaultProjectsEnv: '[]' });
      return resolveSkillRoot({ configuredSkillRoot: config?.skillRoot ?? '' }).root;
    },
    getAllowedSkillIds: async () => {
      const res = await route({ method: 'GET', pathname: '/api/skills', acceptLanguage: getLocale() });
      if (res.status !== 200) return null;
      const payload = JSON.parse(res.body);
      const ids = (payload.skills ?? [])
        .filter(item => item && item.presence !== 'extra' && typeof item.id === 'string')
        .map(item => item.id);
      return ids.length ? new Set(ids) : null;
    },
    onEvent: payload => {
      if (win && !win.isDestroyed()) win.webContents.send('matt:skills-cli-event', payload);
    },
    getLocale: () => getLocale(),
  });
  registerIpc(desktopActions);
  buildMenu();
  // macOS: clicking the Dock icon must bring back a hidden or closed window.
  app.on('activate', () => showWindow());
}

async function createWindow({ reveal = !startedHidden } = {}) {
  pendingMaximize = false;
  const saved = await loadWindowState(stateFile);
  const bounds = clampWindowBounds(saved, screen.getAllDisplays().map(display => display.workArea));
  const options = {
    width: bounds.width,
    height: bounds.height,
    minWidth: 480,
    minHeight: 600,
    show: false,
    backgroundColor: '#0f1115',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(desktopRoot, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !packaged,
    },
  };
  if (Number.isFinite(bounds.x)) options.x = bounds.x;
  if (Number.isFinite(bounds.y)) options.y = bounds.y;
  win = new BrowserWindow(options);
  win.setMenuBarVisibility(false);
  const maximize = planInitialMaximize({ maximized: bounds.maximized, reveal });
  if (maximize.applyNow) win.maximize();
  pendingMaximize = maximize.deferUntilShow;
  win.once('ready-to-show', () => {
    if (reveal) win.show();
  });
  win.loadURL('app://matt/').catch(error => {
    dialog.showErrorBox(t('desktop.dialog.loadFailed'), error?.message ?? String(error));
  });

  const scheduleStateSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistWindowState, 400);
  };
  win.on('resize', scheduleStateSave);
  win.on('move', scheduleStateSave);
  win.on('maximize', scheduleStateSave);
  win.on('unmaximize', scheduleStateSave);

  win.on('close', event => {
    if (isQuitting) {
      clearTimeout(saveTimer);
      persistWindowStateSync();
      return;
    }
    if (closeBehavior() !== 'hide') {
      // Without a guaranteed tray nothing leads back to a hidden window, so
      // closing the window is the quit gesture. app.quit() re-enters this
      // handler with isQuitting set, which saves the window state.
      event.preventDefault();
      isQuitting = true;
      app.quit();
      return;
    }
    event.preventDefault();
    win.hide();
    if (!hintShown) {
      try {
        new Notification({ title: t('desktop.notification.hiddenTitle'), body: t('desktop.notification.hiddenBody') }).show();
        hintShown = true;
      } catch {}
    }
  });
  win.on('closed', () => { win = null; });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isInternalUrl(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
}

function currentWindowState() {
  const maximized = resolveSavedMaximized({ isMaximized: win.isMaximized(), pendingMaximize });
  const bounds = maximized ? win.getNormalBounds() : win.getBounds();
  return { ...bounds, maximized };
}

async function persistWindowState() {
  if (!win || win.isDestroyed() || !stateFile) return;
  try {
    await saveWindowState(stateFile, currentWindowState());
  } catch {}
}

function persistWindowStateSync() {
  if (!win || win.isDestroyed() || !stateFile) return;
  try {
    saveWindowStateSync(stateFile, currentWindowState());
  } catch {}
}

async function showWindow() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    if (pendingMaximize) {
      pendingMaximize = false;
      win.maximize();
    }
    if (!win.isVisible()) win.show();
    win.focus();
    return;
  }
  if (creatingWindow) {
    await creatingWindow;
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
    }
    return;
  }
  creatingWindow = createWindow({ reveal: true }).finally(() => { creatingWindow = null; });
  await creatingWindow;
}

function loginSettings() {
  return app.getLoginItemSettings(loginItem);
}

const closeBehavior = () => resolveCloseBehavior({ closeToTray: desktopSettings.closeToTray });

function watchRendererAssets() {
  if (packaged) return;
  let timer = null;
  try {
    const watcher = fs.watch(path.join(repoRoot, 'public'), { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
      }, 300);
    });
    watcher.on('error', () => {});
    app.on('will-quit', () => { try { watcher.close(); } catch {} });
  } catch {}
}

function createTray() {
  const isMac = process.platform === 'darwin';
  let image = nativeImage.createFromPath(resolveTrayIconPath({ platform: process.platform, appRoot }));
  if (isMac && !image.isEmpty()) {
    image.setTemplateImage(true);
  } else {
    if (image.isEmpty()) image = nativeImage.createFromPath(iconPath);
    image = image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 });
  }
  tray = new Tray(image);
  const refresh = () => {
    const buildStamp = loadBuildInfo()?.builtAt;
    tray.setToolTip(buildTrayTooltip({
      version: app.getVersion(),
      buildStamp,
      debugActive,
      debugPort: DEBUG_PORT,
    }));
    const updateState = appUpdater?.getState();
    const highlightedVersion = updateState?.hasBadge ? updateState.release?.latestVersion ?? null : null;
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate({
      platform: process.platform,
      openAtLogin: loginSettings().openAtLogin,
      closeToTray: closeBehavior() === 'hide',
      debugMode: desktopSettings.debugMode,
      debugPending: desktopSettings.debugMode !== debugActive,
      updateVersion: highlightedVersion,
      updateStatus: updateState?.status ?? 'idle',
      autoCheckUpdates: resolveAutoCheckUpdates(desktopSettings),
      onOpen: () => showWindow(),
      onToggleAutostart: checked => {
        app.setLoginItemSettings({ openAtLogin: checked, ...loginItem });
        refresh();
      },
      onToggleCloseToTray: checked => { void patchDesktopSettings({ closeToTray: checked }); },
      onToggleDebug: checked => { void toggleDebugMode(checked); },
      onCheckForUpdates: () => {
        void (async () => {
          await showWindow();
          if (win && !win.isDestroyed()) {
            const st = appUpdater?.getState()?.status ?? 'idle';
            win.webContents.send('matt:open-update-dialog', {
              autoCheck: st === 'idle' || st === 'up-to-date' || st === 'error',
            });
          }
        })();
      },
      onToggleAutoCheckUpdates: checked => { void appUpdater?.setAutoCheck(checked); },
      onQuit: () => { isQuitting = true; app.quit(); },
    })));
  };
  trayRefresh = refresh;
  refresh();
  tray.on('click', () => showWindow());
}

/**
 * Merge one preference into the desktop settings, persist them and repaint the
 * tray, whose checkboxes mirror the saved values.
 */
async function patchDesktopSettings(patch) {
  desktopSettings = { ...desktopSettings, ...patch };
  try { await saveDesktopSettings(settingsFile, desktopSettings); } catch {}
  trayRefresh?.();
}

/**
 * Persist the debug-mode intent, then offer an immediate relaunch. Chromium
 * only honors the debug switch at launch, so nothing changes until the app
 * restarts; the tray shows a pending hint while intent and session disagree.
 */
async function toggleDebugMode(checked) {
  await patchDesktopSettings({ debugMode: checked });
  const options = {
    type: 'question',
    buttons: [t('desktop.dialog.restartNow'), t('desktop.dialog.restartLater')],
    defaultId: 0,
    cancelId: 1,
    title: t('desktop.dialog.debugTitle'),
    message: checked ? t('desktop.dialog.debugEnableMessage') : t('desktop.dialog.debugDisableMessage'),
    detail: checked
      ? t('desktop.dialog.debugEnableDetail', { port: DEBUG_PORT })
      : t('desktop.dialog.debugDisableDetail'),
  };
  const { response } = win && !win.isDestroyed()
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  if (response === 0) {
    isQuitting = true;
    app.relaunch({ args: buildRelaunchArgs(process.argv.slice(1), checked) });
    app.quit();
  }
}

function registerIpc(desktopActions) {
  ipcMain.handle('matt:build-info', () => loadBuildInfo());
  ipcMain.handle('matt:get-locale', () => {
    const preferred = normalizeLocale(desktopSettings.locale) || null;
    const systemLocale = app.getLocale();
    return { preferred, systemLocale, locale: resolveLocale({ preferred, systemLocale }) };
  });
  ipcMain.handle('matt:set-locale', async (event, input) => {
    const frame = event.senderFrame;
    if (!isTrustedSender(event) || frame !== event.sender.mainFrame || !isInternalUrl(frame?.url)) {
      return { ok: false, error: t('desktop.error.unauthorized') };
    }
    const next = normalizeLocale(input);
    if (!next) return { ok: false, error: t('desktop.error.unsupportedLocale') };
    desktopSettings = { ...desktopSettings, locale: next };
    try { await saveDesktopSettings(settingsFile, desktopSettings); } catch {}
    setLocale(next);
    buildMenu();
    trayRefresh?.();
    return { ok: true, locale: next };
  });
  ipcMain.handle('matt:accept-ticket', async (event, input) => {
    const frame = event.senderFrame;
    if (!isTrustedSender(event) || frame !== event.sender.mainFrame || !isInternalUrl(frame?.url)) {
      return { ok: false, error: t('desktop.error.unauthorized') };
    }
    return desktopActions.acceptTicket(input);
  });
  ipcMain.handle('matt:set-human-acceptance', async (event, input) => {
    const frame = event.senderFrame;
    if (!isTrustedSender(event) || frame !== event.sender.mainFrame || !isInternalUrl(frame?.url)) {
      return { ok: false, error: t('desktop.error.unauthorized') };
    }
    return desktopActions.setHumanAcceptance(input);
  });
  ipcMain.handle('matt:pick-folder', async event => {
    if (!isTrustedSender(event)) return null;
    const result = await dialog.showOpenDialog(win, { title: t('desktop.dialog.pickProjectTitle'), properties: ['openDirectory'], buttonLabel: t('desktop.dialog.pickButton') });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('matt:pick-skill-folder', async event => {
    if (!isTrustedSender(event)) return null;
    const result = await dialog.showOpenDialog(win, { title: t('desktop.dialog.pickSkillTitle'), properties: ['openDirectory'], buttonLabel: t('desktop.dialog.pickButton') });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('matt:pick-markdown', async event => {
    if (!isTrustedSender(event)) return null;
    const result = await dialog.showOpenDialog(win, {
      title: t('desktop.dialog.pickMarkdownTitle'),
      properties: ['openFile'],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
      buttonLabel: t('desktop.dialog.pickButton'),
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('matt:open-folder', async (event, targetPath) => {
    if (!isTrustedSender(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return desktopActions.openFolder(targetPath);
  });
  ipcMain.handle('matt:reveal-file', async (event, targetPath) => {
    if (!isTrustedSender(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return desktopActions.revealFile(targetPath);
  });
  ipcMain.handle('matt:open-file', async (event, targetPath) => {
    if (!isTrustedSender(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return desktopActions.openFile(targetPath);
  });
  ipcMain.handle('matt:open-terminal', async (event, targetPath) => {
    if (!isTrustedSender(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return desktopActions.openTerminal(targetPath);
  });
  async function resolveProjectLocalOverlayDir(projectId) {
    const id = String(projectId ?? '').trim();
    if (!isSafeProjectOverlayId(id)) return { ok: false, error: t('backend.errors.projectNotFound') };
    const config = await readConfig({ configPath, appRoot, defaultProjectsEnv: '[]' });
    if (!(config.projects ?? []).some(item => item.id === id)) {
      return { ok: false, error: t('backend.errors.projectNotFound') };
    }
    return { ok: true, dir: path.join(localOverlaysDir, id) };
  }
  ipcMain.handle('matt:local-overlays-dir', async (event, projectId) => {
    if (!isTrustedSender(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return resolveProjectLocalOverlayDir(projectId);
  });
  ipcMain.handle('matt:open-local-overlays-dir', async (event, projectId) => {
    if (!isTrustedSender(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    const resolved = await resolveProjectLocalOverlayDir(projectId);
    if (!resolved.ok) return resolved;
    try {
      await fs.promises.mkdir(resolved.dir, { recursive: true });
      projectsWatcher?.refresh?.().catch(() => {});
      const err = await shell.openPath(resolved.dir);
      if (err) return { ok: false, error: err };
      return { ok: true, dir: resolved.dir };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('matt:skills-cli-status', async event => {
    const frame = event.senderFrame;
    if (!isTrustedSender(event) || frame !== event.sender.mainFrame || !isInternalUrl(frame?.url)) {
      return { ok: false, available: false, running: false, error: t('desktop.error.unauthorized') };
    }
    return skillsCli ? { ok: true, ...skillsCli.probeEnvironment() } : { ok: false, available: false, running: false };
  });
  ipcMain.handle('matt:skills-cli-run', async (event, input) => {
    const frame = event.senderFrame;
    if (!isTrustedSender(event) || frame !== event.sender.mainFrame || !isInternalUrl(frame?.url)) {
      return { ok: false, code: 'unauthorized', error: t('desktop.error.unauthorized') };
    }
    return skillsCli ? skillsCli.run(input) : { ok: false, code: 'unavailable', error: t('desktop.skillsCli.npxMissing') };
  });
  ipcMain.handle('matt:skills-cli-cancel', async (event, jobId) => {
    const frame = event.senderFrame;
    if (!isTrustedSender(event) || frame !== event.sender.mainFrame || !isInternalUrl(frame?.url)) {
      return { ok: false, code: 'unauthorized', error: t('desktop.error.unauthorized') };
    }
    return skillsCli ? skillsCli.cancel(jobId) : { ok: false, code: 'no-active-job' };
  });
  const isTrustedMainFrame = event => {
    const frame = event.senderFrame;
    return isTrustedSender(event) && frame === event.sender.mainFrame && isInternalUrl(frame?.url);
  };
  ipcMain.handle('matt:update-state', event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return appUpdater ? { ok: true, state: appUpdater.getState() } : { ok: false, error: t('desktop.updater.unavailable') };
  });
  ipcMain.handle('matt:update-check', async event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    if (!appUpdater) return { ok: false, error: t('desktop.updater.unavailable') };
    return { ok: true, state: await appUpdater.checkForUpdates({ manual: true }) };
  });
  ipcMain.handle('matt:update-download', async event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    if (!appUpdater) return { ok: false, error: t('desktop.updater.unavailable') };
    return appUpdater.downloadUpdate();
  });
  ipcMain.handle('matt:update-cancel', event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    return appUpdater ? appUpdater.cancelDownload() : { ok: false };
  });
  ipcMain.handle('matt:update-install', async event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    if (!appUpdater) return { ok: false, error: t('desktop.updater.unavailable') };
    return appUpdater.installUpdate();
  });
  ipcMain.handle('matt:update-set-auto-check', async (event, enabled) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    if (!appUpdater) return { ok: false, error: t('desktop.updater.unavailable') };
    return appUpdater.setAutoCheck(Boolean(enabled));
  });
  ipcMain.handle('matt:update-skip-version', async (event, version) => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    if (!appUpdater) return { ok: false, error: t('desktop.updater.unavailable') };
    return appUpdater.skipVersion(version);
  });
  ipcMain.handle('matt:update-open-release-page', async event => {
    if (!isTrustedMainFrame(event)) return { ok: false, error: t('desktop.error.unauthorized') };
    if (!appUpdater) return { ok: false, error: t('desktop.updater.unavailable') };
    return appUpdater.openReleasePage();
  });
}

/**
 * Build stamp injected by scripts/prepare-build.mjs into build/. Packaged builds
 * read it from resources; browser/dev sessions may not have a fresh one, and
 * the UI simply omits the stamp in that case.
 */
function loadBuildInfo() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(appRoot, 'build', 'build-info.json'), 'utf8'));
    return typeof parsed.builtAt === 'string' ? { builtAt: parsed.builtAt } : null;
  } catch {
    return null;
  }
}

function isTrustedSender(event) {
  return Boolean(win) && !win.isDestroyed() && event.sender === win.webContents;
}

function buildMenu() {
  const template = buildAppMenuTemplate({
    packaged,
    onReload: () => win?.webContents.reload(),
    onQuit: () => { isQuitting = true; app.quit(); },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
