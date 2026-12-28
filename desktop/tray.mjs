import path from 'node:path';
import { t } from '../public/i18n.mjs';

export function shouldStartHidden(argv) {
  return argv.includes('--autostart');
}

/**
 * macOS menu bar icons are monochrome template images that follow the system
 * appearance; Windows and Linux keep the colored app icon.
 */
export function resolveTrayIconPath({ platform = process.platform, appRoot }) {
  return path.join(appRoot, 'build', platform === 'darwin' ? 'trayTemplate.png' : 'icon.png');
}

/**
 * Packaged builds register the executable itself; development runs go through Electron with the repo as app path.
 */
export function loginItemLaunchArgs({ packaged, repoRoot }) {
  return packaged ? ['--autostart'] : [repoRoot, '--autostart'];
}

/**
 * What closing the window does when nothing else guarantees a way back. Windows
 * and macOS always offer one (tray icon, Dock activate); Linux trays are not
 * guaranteed, so closing quits there unless the user opts in. An explicit saved
 * setting wins on every platform.
 * @returns {'hide'|'quit'}
 */
export function resolveCloseBehavior({ platform = process.platform, closeToTray } = {}) {
  if (typeof closeToTray === 'boolean') return closeToTray ? 'hide' : 'quit';
  return platform === 'linux' ? 'quit' : 'hide';
}

/**
 * Tray context menu. `closeToTray` is the effective close behavior as a checkbox
 * state and defaults to whatever `resolveCloseBehavior` picks for the platform.
 * The login item toggle is omitted on Linux, where Electron ignores it.
 */
export function buildTrayMenuTemplate({
  openAtLogin,
  platform = process.platform,
  closeToTray = resolveCloseBehavior({ platform }) === 'hide',
  debugMode = false,
  debugPending = false,
  updateVersion = null,
  updateStatus = 'idle',
  autoCheckUpdates = true,
  locale,
  onOpen,
  onToggleAutostart,
  onToggleCloseToTray,
  onToggleDebug,
  onCheckForUpdates,
  onToggleAutoCheckUpdates,
  onQuit,
}) {
  const updateActionLabel = updateStatus === 'checking'
    ? t('desktop.tray.checkingUpdates', undefined, locale)
    : updateStatus === 'downloaded' && updateVersion
      ? t('desktop.tray.installUpdate', { version: updateVersion }, locale)
      : updateVersion && (updateStatus === 'available' || updateStatus === 'downloading' || updateStatus === 'verifying')
        ? t('desktop.tray.downloadUpdate', { version: updateVersion }, locale)
        : t('desktop.tray.checkUpdates', undefined, locale);
  return [
    { label: t('desktop.tray.open', undefined, locale), click: () => onOpen() },
    // Login items only exist on Windows and macOS; Electron ignores them on Linux.
    ...(platform === 'linux' ? [] : [{
      label: t('desktop.tray.autostart', undefined, locale),
      type: 'checkbox',
      checked: Boolean(openAtLogin),
      click: item => onToggleAutostart(Boolean(item.checked)),
    }]),
    {
      label: t('desktop.tray.closeToTray', undefined, locale),
      type: 'checkbox',
      checked: Boolean(closeToTray),
      click: item => onToggleCloseToTray?.(Boolean(item.checked)),
    },
    {
      label: t('desktop.tray.debugMode', undefined, locale),
      type: 'checkbox',
      checked: Boolean(debugMode),
      click: item => onToggleDebug?.(Boolean(item.checked)),
    },
    ...(debugPending ? [{ label: t('desktop.tray.debugPending', undefined, locale), enabled: false }] : []),
    { type: 'separator' },
    {
      label: updateActionLabel,
      enabled: updateStatus !== 'checking',
      click: () => onCheckForUpdates?.(),
    },
    {
      label: t('desktop.tray.autoCheckUpdates', undefined, locale),
      type: 'checkbox',
      checked: Boolean(autoCheckUpdates),
      click: item => onToggleAutoCheckUpdates?.(Boolean(item.checked)),
    },
    { type: 'separator' },
    { label: t('desktop.tray.quit', undefined, locale), click: () => onQuit() },
  ];
}

/**
 * Application menu template. `CmdOrCtrl` reads ⌘ on macOS and Ctrl elsewhere.
 * Role items get localized labels but no explicit accelerator, so Electron's
 * default Cmd/Ctrl bindings stay — macOS routes Cmd+C/V/A through the Edit menu.
 * macOS leads with the system app menu (About, Services, Hide, Quit), so File
 * omits its own Quit there.
 */
export function buildAppMenuTemplate({ packaged = false, platform = process.platform, locale, onReload, onQuit } = {}) {
  const isMac = platform === 'darwin';
  return [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: t('desktop.menu.file', undefined, locale),
      submenu: [
        { label: t('desktop.menu.reload', undefined, locale), accelerator: 'CmdOrCtrl+R', click: () => onReload?.() },
        ...(isMac ? [] : [
          { type: 'separator' },
          { label: t('desktop.menu.quit', undefined, locale), accelerator: 'CmdOrCtrl+Q', click: () => onQuit?.() },
        ]),
      ],
    },
    {
      label: t('desktop.menu.edit', undefined, locale),
      submenu: [
        { role: 'undo', label: t('desktop.menu.undo', undefined, locale) },
        { role: 'redo', label: t('desktop.menu.redo', undefined, locale) },
        { type: 'separator' },
        { role: 'cut', label: t('desktop.menu.cut', undefined, locale) },
        { role: 'copy', label: t('desktop.menu.copy', undefined, locale) },
        { role: 'paste', label: t('desktop.menu.paste', undefined, locale) },
        ...(isMac ? [{ role: 'pasteAndMatchStyle', label: t('desktop.menu.pasteAndMatchStyle', undefined, locale) }] : []),
        { role: 'delete', label: t('desktop.menu.delete', undefined, locale) },
        ...(isMac ? [] : [{ type: 'separator' }]),
        { role: 'selectAll', label: t('desktop.menu.selectAll', undefined, locale) },
      ],
    },
    {
      label: t('desktop.menu.view', undefined, locale),
      submenu: [
        { role: 'resetZoom', label: t('desktop.menu.actualSize', undefined, locale) },
        { role: 'zoomIn', label: t('desktop.menu.zoomIn', undefined, locale) },
        { role: 'zoomOut', label: t('desktop.menu.zoomOut', undefined, locale) },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('desktop.menu.fullscreen', undefined, locale) },
        ...(packaged ? [] : [{ role: 'toggleDevTools', label: t('desktop.menu.devTools', undefined, locale) }]),
      ],
    },
  ];
}

export function buildTrayTooltip({ version, buildStamp = '', debugActive = false, debugPort, locale } = {}) {
  return t('desktop.tray.tooltip', { version }, locale)
    + (buildStamp ? t('desktop.tray.tooltipBuild', { stamp: buildStamp }, locale) : '')
    + (debugActive ? t('desktop.tray.tooltipDebug', { port: debugPort }, locale) : '');
}
