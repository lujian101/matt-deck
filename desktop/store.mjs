import fs from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { t } from '../public/i18n.mjs';

/**
 * Resolve the desktop data directory: explicit override, packaged userData, or a repo-local folder in development.
 */
export function resolveDataDir({ packaged = false, userDataPath, repoRoot, envDir = process.env.MATT_DECK_DATA_DIR, locale } = {}) {
  const override = String(envDir ?? '').trim();
  if (override) return path.resolve(override);
  if (packaged) {
    if (!userDataPath) throw new Error(t('desktop.error.userDataRequired', undefined, locale));
    return userDataPath;
  }
  return path.join(repoRoot, '.desktop-data');
}

export function configPathFor(dir) {
  return path.join(dir, 'deck.json');
}

export function windowStatePathFor(dir) {
  return path.join(dir, 'window-state.json');
}

export function desktopSettingsPathFor(dir) {
  return path.join(dir, 'desktop-settings.json');
}

/** The workbench-local in-progress overlay of tickets; kept apart from the registration config. */
export function ticketOverlayPathFor(dir) {
  return path.join(dir, 'ticket-overlay.json');
}

/** Workbench-local custom read-only overlay directory (kept in app data, never inside a project). */
export function localOverlaysDirFor(dir) {
  return path.join(dir, 'overlays');
}

/** Directory where downloaded update installers are cached and verified. */
export function updatesDirFor(dir) {
  return path.join(dir, 'updates');
}

export async function ensureDataDir(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/**
 * Copy a legacy deck configuration into the desktop data directory the first time the target is missing.
 * Candidates are tried in order; unreadable or non-object content is skipped.
 */
export async function migrateLegacyConfig({ configPath, candidates = [] }) {
  try {
    await fs.access(configPath);
    return { migrated: false, source: null };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const content = await fs.readFile(candidate, 'utf8');
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      await fs.mkdir(path.dirname(configPath), { recursive: true });
      await fs.writeFile(configPath, content, 'utf8');
      return { migrated: true, source: candidate };
    } catch {}
  }
  return { migrated: false, source: null };
}

/**
 * Decide when to apply a saved maximized state. `maximize()` shows a hidden window,
 * so an autostart launch must defer it until the tray opens the window.
 */
export function planInitialMaximize({ maximized = false, reveal = true } = {}) {
  const wanted = Boolean(maximized);
  return { applyNow: wanted && reveal, deferUntilShow: wanted && !reveal };
}

/**
 * A deferred maximize still counts as maximized when saving state, so quitting an
 * autostart session before the tray opens the window keeps the saved preference.
 */
export function resolveSavedMaximized({ isMaximized = false, pendingMaximize = false } = {}) {
  return Boolean(isMaximized) || Boolean(pendingMaximize);
}

export async function loadWindowState(filePath) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const DESKTOP_SETTINGS_DEFAULTS = { debugMode: false };

function normalizeDesktopSettings(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DESKTOP_SETTINGS_DEFAULTS };
  const merged = { ...DESKTOP_SETTINGS_DEFAULTS, ...parsed, debugMode: Boolean(parsed.debugMode) };
  if ('locale' in merged) {
    if (merged.locale === 'en' || merged.locale === 'zh-CN') {
      // Keep explicit valid locale preference.
    } else {
      delete merged.locale;
    }
  }
  // Only a real boolean counts as a choice; anything else falls back to the
  // platform default in resolveCloseBehavior.
  if ('closeToTray' in merged && typeof merged.closeToTray !== 'boolean') delete merged.closeToTray;
  if ('autoCheckUpdates' in merged && typeof merged.autoCheckUpdates !== 'boolean') delete merged.autoCheckUpdates;
  if ('skippedUpdateVersion' in merged) {
    const raw = typeof merged.skippedUpdateVersion === 'string' ? merged.skippedUpdateVersion.trim() : '';
    if (raw && raw.length <= 64) merged.skippedUpdateVersion = raw;
    else delete merged.skippedUpdateVersion;
  }
  return merged;
}

/** Effective automatic update-check setting (enabled by default). */
export function resolveAutoCheckUpdates({ autoCheckUpdates } = {}) {
  return typeof autoCheckUpdates === 'boolean' ? autoCheckUpdates : true;
}

/**
 * App-level desktop preferences (tray toggles that must survive restarts, e.g.
 * debug mode, language and the close-to-tray choice). Unknown keys are preserved
 * so future settings survive older builds.
 */
export async function loadDesktopSettings(filePath) {
  try {
    return normalizeDesktopSettings(JSON.parse(await fs.readFile(filePath, 'utf8')));
  } catch {
    return { ...DESKTOP_SETTINGS_DEFAULTS };
  }
}

/**
 * Synchronous variant for the main-process boot path: the debug switch must be
 * appended before Chromium initializes, which is earlier than `whenReady`.
 */
export function loadDesktopSettingsSync(filePath) {
  try {
    return normalizeDesktopSettings(JSON.parse(readFileSync(filePath, 'utf8')));
  } catch {
    return { ...DESKTOP_SETTINGS_DEFAULTS };
  }
}

export async function saveDesktopSettings(filePath, settings) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
}

export async function saveWindowState(filePath, state) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

/**
 * Synchronous variant for the quit path, where the process may exit before an async write flushes.
 */
export function saveWindowStateSync(filePath, state) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

/**
 * Clamp a saved window state to the current display work areas so an unplugged monitor cannot hide the window.
 */
export function clampWindowBounds(state = {}, workAreas = [], { defaultWidth = 1280, defaultHeight = 820, minWidth = 480, minHeight = 600 } = {}) {
  const areas = Array.isArray(workAreas) && workAreas.length ? workAreas : null;
  const primary = areas?.[0];
  let width = Number.isFinite(state.width) && state.width >= minWidth ? Math.round(state.width) : defaultWidth;
  let height = Number.isFinite(state.height) && state.height >= minHeight ? Math.round(state.height) : defaultHeight;
  if (primary) {
    width = Math.min(width, Math.max(minWidth, Math.round(primary.width)));
    height = Math.min(height, Math.max(minHeight, Math.round(primary.height)));
  }
  const maximized = Boolean(state.maximized);
  if (!areas) return { width, height, maximized };
  let x = Number.isFinite(state.x) ? Math.round(state.x) : null;
  let y = Number.isFinite(state.y) ? Math.round(state.y) : null;
  const visible = x !== null && y !== null && areas.some(area => {
    const overlapX = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
    const overlapY = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
    return overlapX >= 120 && overlapY >= 80;
  });
  if (!visible && primary) {
    x = Math.round(primary.x + Math.max(0, (primary.width - width) / 2));
    y = Math.round(primary.y + Math.max(0, (primary.height - height) / 2));
  }
  return { x, y, width, height, maximized };
}
