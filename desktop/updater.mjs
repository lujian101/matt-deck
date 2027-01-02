import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  APP_RELEASES_PAGE_URL,
  checkLatestRelease,
  isAllowedGitHubUrl,
  isNewerVersion,
  parseSemver,
  resolveAssetChecksum,
} from '../app-update.mjs';
import { getLocale, t } from '../public/i18n.mjs';
import { resolveAutoCheckUpdates, updatesDirFor } from './store.mjs';

const DEFAULT_STARTUP_DELAY_MS = 8_000;
const DEFAULT_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_INSTALLER_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const PROGRESS_EMIT_INTERVAL_MS = 250;
const VERSION_IN_FILENAME_PATTERN = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/;

/**
 * Determine how the current desktop binary is installed so the updater chooses
 * the matching release asset and post-download handoff strategy.
 */
export function detectInstallKind({
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  existsSyncImpl = fs.existsSync,
} = {}) {
  if (platform === 'win32') {
    const dir = path.dirname(String(execPath || ''));
    const uninstaller = path.join(dir, 'Uninstall MattDeck.exe');
    return dir && existsSyncImpl(uninstaller) ? 'nsis' : 'portable';
  }
  if (platform === 'darwin') return 'dmg';
  if (platform === 'linux') {
    return String(env?.APPIMAGE ?? '').trim() ? 'appimage' : 'deb';
  }
  return 'unknown';
}

/** Sanitize a remote asset name down to a safe single-segment local filename. */
export function safeUpdateFileName(name) {
  const base = path.posix.basename(String(name ?? '').replaceAll('\\', '/')).trim();
  const sanitized = base.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    throw new Error('Invalid update asset filename');
  }
  return sanitized;
}

function isPathInsideDir(dir, target) {
  const rel = path.relative(path.resolve(dir), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Remove stale `.part` downloads and cached installers whose embedded version
 * is at or below `currentVersion` or older than `maxAgeMs`.
 */
export async function cleanupOldInstallers({
  updatesDir,
  currentVersion,
  now = () => Date.now(),
  maxAgeMs = DEFAULT_MAX_INSTALLER_AGE_MS,
} = {}) {
  if (!updatesDir) return { removed: [] };
  let entries;
  try {
    entries = await fsp.readdir(updatesDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { removed: [] };
    throw error;
  }
  const removed = [];
  const currentTime = now();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filePath = path.join(updatesDir, entry.name);
    let shouldDelete = entry.name.endsWith('.part');
    if (!shouldDelete) {
      const match = entry.name.match(VERSION_IN_FILENAME_PATTERN);
      if (match && parseSemver(match[1]) && parseSemver(currentVersion) && !isNewerVersion(currentVersion, match[1])) {
        shouldDelete = true;
      }
    }
    if (!shouldDelete) {
      try {
        const stat = await fsp.stat(filePath);
        if (currentTime - stat.mtimeMs > maxAgeMs) shouldDelete = true;
      } catch {}
    }
    if (shouldDelete) {
      try {
        await fsp.rm(filePath, { force: true });
        removed.push(entry.name);
      } catch {}
    }
  }
  return { removed };
}

function buildPublicRelease(result) {
  if (!result || !result.ok) return null;
  return {
    latestVersion: result.latestVersion,
    tagName: result.tagName,
    releaseName: result.releaseName,
    publishedAt: result.publishedAt,
    releaseUrl: result.releaseUrl,
    updateAvailable: result.updateAvailable,
    notesMarkdown: result.notesMarkdown,
    notesHtml: result.notesHtml,
    asset: result.asset ? { ...result.asset } : null,
    hasChecksumFile: Boolean(result.checksumAsset),
    checkedAt: result.checkedAt,
  };
}

/**
 * Create the desktop updater controller managing scheduled checks, streaming
 * downloads with SHA-256 verification, version skipping, and platform-specific
 * install handoffs.
 */
export function createAppUpdater({
  currentVersion = '0.0.0',
  packaged = false,
  dataDir,
  platform = process.platform,
  arch = process.arch,
  execPath = process.execPath,
  env = process.env,
  existsSyncImpl = fs.existsSync,
  fetchImpl = (...args) => fetch(...args),
  spawnImpl = spawn,
  shellImpl,
  getLocale: getLocaleImpl = getLocale,
  getSettings = () => ({}),
  patchSettings = async () => {},
  onStateChange = () => {},
  onQuitForInstall = () => {},
  startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
  intervalMs = DEFAULT_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  const updatesDir = updatesDirFor(dataDir);
  const installKind = detectInstallKind({ platform, execPath, env, existsSyncImpl });
  const canInstall = Boolean(packaged) || String(env?.MATT_DECK_ALLOW_DEV_UPDATE ?? '') === '1';
  const activeLocale = () => getLocaleImpl?.() || getLocale();

  let status = 'idle';
  let error = null;
  let release = null;
  let rawRelease = null;
  let lastCheckedAt = null;
  let progress = null;
  let downloaded = null; // { filePath, sha256, checksumSource, assetName, assetKind, version }
  let abortController = null;
  let checkPromise = null;
  let downloadPromise = null;
  let startupTimer = null;
  let intervalTimer = null;
  let disposed = false;

  const autoCheckEnabled = () => resolveAutoCheckUpdates(getSettings());
  const skippedVersion = () => {
    const raw = getSettings()?.skippedUpdateVersion;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  };

  function computeHasBadge() {
    if (!release?.updateAvailable) return false;
    if (release.latestVersion && release.latestVersion === skippedVersion()) return false;
    return status === 'available' || status === 'downloaded' || status === 'downloading' || status === 'verifying';
  }

  function getState() {
    const skipped = skippedVersion();
    return {
      status,
      currentVersion,
      platform,
      arch,
      installKind,
      packaged: Boolean(packaged),
      canInstall,
      autoCheckUpdates: autoCheckEnabled(),
      skippedVersion: skipped,
      lastCheckedAt,
      releaseUrl: release?.releaseUrl ?? APP_RELEASES_PAGE_URL,
      release: release ? { ...release, asset: release.asset ? { ...release.asset } : null } : null,
      progress: progress ? { ...progress } : null,
      downloaded: downloaded ? {
        filePath: downloaded.filePath,
        assetName: downloaded.assetName,
        assetKind: downloaded.assetKind,
        sha256: downloaded.sha256,
        checksumSource: downloaded.checksumSource,
        version: downloaded.version,
      } : null,
      error,
      hasBadge: computeHasBadge(),
    };
  }

  function emit() {
    onStateChange(getState());
  }

  function restoreAfterCheckOrCancel() {
    if (downloaded && release?.updateAvailable && downloaded.version === release.latestVersion) {
      status = 'downloaded';
    } else if (release?.updateAvailable) {
      status = 'available';
    } else if (release) {
      status = 'up-to-date';
    } else {
      status = 'idle';
    }
  }

  async function checkForUpdates({ manual = false } = {}) {
    if (disposed) return getState();
    if (status === 'downloading' || status === 'verifying' || status === 'installing') {
      return getState();
    }
    if (checkPromise) return checkPromise;
    const prevStatus = status;
    status = 'checking';
    error = null;
    emit();

    checkPromise = (async () => {
      try {
        const result = await checkLatestRelease({
          currentVersion,
          platform,
          arch,
          installKind,
          fetchImpl,
          token: env?.GITHUB_TOKEN,
          locale: activeLocale(),
          now,
        });
        lastCheckedAt = result.checkedAt;
        if (!result.ok) {
          if (manual || !release) {
            status = 'error';
            error = result.error;
          } else {
            status = prevStatus;
          }
          emit();
          return getState();
        }
        rawRelease = result;
        release = buildPublicRelease(result);
        error = null;
        if (!result.updateAvailable) {
          downloaded = null;
          status = 'up-to-date';
        } else if (downloaded && downloaded.version === result.latestVersion && fs.existsSync(downloaded.filePath)) {
          status = 'downloaded';
        } else {
          downloaded = null;
          status = 'available';
        }
        emit();
        return getState();
      } catch (err) {
        status = 'error';
        error = err?.message ? String(err.message) : t('backend.upstream.unreachable', undefined, activeLocale());
        emit();
        return getState();
      } finally {
        checkPromise = null;
      }
    })();
    return checkPromise;
  }

  async function fetchExpectedChecksum(asset, signal) {
    let checksumText = '';
    const checksumAsset = rawRelease?.checksumAsset;
    if (checksumAsset && isAllowedGitHubUrl(checksumAsset.url)) {
      const headers = {
        'User-Agent': `matt-deck/${currentVersion}`,
        ...(String(env?.GITHUB_TOKEN ?? '').trim() ? { Authorization: `Bearer ${String(env.GITHUB_TOKEN).trim()}` } : {}),
      };
      const reqController = new AbortController();
      const onParentAbort = () => reqController.abort();
      if (signal?.aborted) reqController.abort();
      else signal?.addEventListener?.('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => reqController.abort(), DEFAULT_FETCH_TIMEOUT_MS);
      timer.unref?.();
      try {
        const response = await fetchImpl(checksumAsset.url, { headers, signal: reqController.signal });
        if (response?.ok) {
          const finalUrl = response.url || checksumAsset.url;
          if (!isAllowedGitHubUrl(finalUrl)) {
            throw new Error(t('desktop.updater.untrustedUrl', undefined, activeLocale()));
          }
          checksumText = await response.text();
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // Fall back to release body checksums when the standalone file cannot be fetched.
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onParentAbort);
      }
    }
    return resolveAssetChecksum({
      assetName: asset.name,
      checksumText,
      releaseBody: rawRelease?.rawBody ?? '',
    });
  }

  async function downloadUpdate() {
    if (disposed) return { ok: false, error: t('desktop.updater.unavailable', undefined, activeLocale()) };
    if (!canInstall) {
      return { ok: false, error: t('desktop.updater.devModeDisabled', undefined, activeLocale()) };
    }
    if (downloadPromise) return downloadPromise;
    const asset = release?.asset;
    if (!release?.updateAvailable || !asset) {
      const message = t('desktop.updater.noAsset', undefined, activeLocale());
      status = 'error';
      error = message;
      emit();
      return { ok: false, error: message };
    }
    if (!isAllowedGitHubUrl(asset.url)) {
      const message = t('desktop.updater.untrustedUrl', undefined, activeLocale());
      status = 'error';
      error = message;
      emit();
      return { ok: false, error: message };
    }

    const locale = activeLocale();
    let fileName;
    try {
      fileName = safeUpdateFileName(asset.name);
    } catch {
      const message = t('desktop.updater.noAsset', undefined, locale);
      status = 'error';
      error = message;
      emit();
      return { ok: false, error: message };
    }
    const targetPath = path.join(updatesDir, fileName);
    const partPath = targetPath + '.part';
    if (!isPathInsideDir(updatesDir, targetPath) || !isPathInsideDir(updatesDir, partPath)) {
      const message = t('desktop.updater.noAsset', undefined, locale);
      status = 'error';
      error = message;
      emit();
      return { ok: false, error: message };
    }

    const controller = new AbortController();
    abortController = controller;
    status = 'downloading';
    error = null;
    progress = { receivedBytes: 0, totalBytes: asset.size ?? null, percent: 0, bytesPerSecond: 0 };
    emit();

    downloadPromise = (async () => {
      try {
        await fsp.mkdir(updatesDir, { recursive: true });
        const expected = await fetchExpectedChecksum(asset, controller.signal);
        if (!expected.sha256) {
          throw new Error(t('desktop.updater.missingChecksum', undefined, locale));
        }

        // Reuse an already-downloaded verified installer for the same version.
        if (fs.existsSync(targetPath)) {
          status = 'verifying';
          emit();
          const existingHash = await computeFileSha256(targetPath);
          if (existingHash.toLowerCase() === expected.sha256.toLowerCase()) {
            if (asset.kind === 'linux-appimage') {
              await fsp.chmod(targetPath, 0o755);
            }
            downloaded = {
              filePath: targetPath,
              assetName: asset.name,
              assetKind: asset.kind,
              sha256: existingHash.toLowerCase(),
              checksumSource: expected.source,
              version: release.latestVersion,
            };
            progress = { receivedBytes: asset.size ?? 0, totalBytes: asset.size ?? 0, percent: 100, bytesPerSecond: 0 };
            status = 'downloaded';
            error = null;
            emit();
            return { ok: true, state: getState() };
          }
          await fsp.rm(targetPath, { force: true });
        }

        status = 'downloading';
        emit();
        const headers = {
          'User-Agent': `matt-deck/${currentVersion}`,
          ...(String(env?.GITHUB_TOKEN ?? '').trim() ? { Authorization: `Bearer ${String(env.GITHUB_TOKEN).trim()}` } : {}),
        };
        const response = await fetchImpl(asset.url, { headers, signal: controller.signal });
        if (!response?.ok) {
          throw new Error(t('desktop.updater.downloadFailed', { status: response?.status ?? 'network' }, locale));
        }
        const finalUrl = response.url || asset.url;
        if (!isAllowedGitHubUrl(finalUrl)) {
          throw new Error(t('desktop.updater.untrustedUrl', undefined, locale));
        }

        const headerLength = Number(response.headers?.get?.('content-length'));
        const totalBytes = Number.isFinite(headerLength) && headerLength > 0
          ? headerLength
          : (Number.isFinite(asset.size) && asset.size > 0 ? asset.size : null);

        if (!response.body || typeof response.body.getReader !== 'function') {
          throw new Error(t('desktop.updater.downloadFailed', { status: 'empty' }, locale));
        }

        await fsp.rm(partPath, { force: true });
        const handle = await fsp.open(partPath, 'w');
        const hash = crypto.createHash('sha256');
        const reader = response.body.getReader();
        const startedAt = now();
        let lastEmitAt = startedAt;
        let receivedBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            const buffer = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            hash.update(buffer);
            await handle.write(buffer);
            receivedBytes += buffer.byteLength;
            const tick = now();
            if (tick - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS || (totalBytes && receivedBytes >= totalBytes)) {
              const elapsedSec = Math.max(0.001, (tick - startedAt) / 1000);
              progress = {
                receivedBytes,
                totalBytes,
                percent: totalBytes ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null,
                bytesPerSecond: Math.round(receivedBytes / elapsedSec),
              };
              lastEmitAt = tick;
              emit();
            }
          }
        } finally {
          await handle.close().catch(() => {});
        }

        status = 'verifying';
        progress = { receivedBytes, totalBytes: totalBytes ?? receivedBytes, percent: 100, bytesPerSecond: 0 };
        emit();

        const actualSha = hash.digest('hex').toLowerCase();
        if (actualSha !== expected.sha256.toLowerCase()) {
          await fsp.rm(partPath, { force: true });
          throw new Error(t('desktop.updater.checksumMismatch', undefined, locale));
        }

        await fsp.rename(partPath, targetPath);
        if (asset.kind === 'linux-appimage') {
          await fsp.chmod(targetPath, 0o755);
        }
        downloaded = {
          filePath: targetPath,
          assetName: asset.name,
          assetKind: asset.kind,
          sha256: actualSha,
          checksumSource: expected.source,
          version: release.latestVersion,
        };
        status = 'downloaded';
        error = null;
        emit();
        return { ok: true, state: getState() };
      } catch (err) {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        if (controller.signal.aborted) {
          progress = null;
          error = null;
          restoreAfterCheckOrCancel();
          emit();
          return { ok: false, cancelled: true, state: getState() };
        }
        status = 'error';
        progress = null;
        error = err?.message ? String(err.message) : t('desktop.updater.downloadFailed', { status: 'error' }, locale);
        emit();
        return { ok: false, error, state: getState() };
      } finally {
        abortController = null;
        downloadPromise = null;
      }
    })();

    return downloadPromise;
  }

  function cancelDownload() {
    if (abortController) {
      abortController.abort();
      return { ok: true };
    }
    return { ok: false };
  }

  async function installUpdate() {
    const locale = activeLocale();
    if (!canInstall) {
      return { ok: false, error: t('desktop.updater.devModeDisabled', undefined, locale) };
    }
    if (status !== 'downloaded' || !downloaded) {
      return { ok: false, error: t('desktop.updater.notDownloaded', undefined, locale) };
    }
    if (!isPathInsideDir(updatesDir, downloaded.filePath)) {
      return { ok: false, error: t('desktop.updater.invalidFile', undefined, locale) };
    }
    let actualSha;
    try {
      actualSha = (await computeFileSha256(downloaded.filePath)).toLowerCase();
    } catch {
      downloaded = null;
      status = 'error';
      error = t('desktop.updater.invalidFile', undefined, locale);
      emit();
      return { ok: false, error };
    }
    if (actualSha !== downloaded.sha256.toLowerCase()) {
      await fsp.rm(downloaded.filePath, { force: true }).catch(() => {});
      downloaded = null;
      status = 'error';
      error = t('desktop.updater.checksumMismatch', undefined, locale);
      emit();
      return { ok: false, error };
    }

    if (downloaded.assetKind === 'windows-nsis') {
      try {
        const child = spawnImpl(downloaded.filePath, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child?.unref?.();
        status = 'installing';
        emit();
        onQuitForInstall();
        return { ok: true, mode: 'installer', filePath: downloaded.filePath };
      } catch (err) {
        status = 'error';
        error = t('desktop.updater.launchFailed', { error: err?.message ?? String(err) }, locale);
        emit();
        return { ok: false, error };
      }
    }

    if (downloaded.assetKind === 'windows-portable' || downloaded.assetKind === 'linux-appimage') {
      try {
        shellImpl?.showItemInFolder?.(downloaded.filePath);
        return { ok: true, mode: 'reveal', filePath: downloaded.filePath };
      } catch (err) {
        return { ok: false, error: t('desktop.updater.launchFailed', { error: err?.message ?? String(err) }, locale) };
      }
    }

    if (downloaded.assetKind === 'macos-dmg' || downloaded.assetKind === 'linux-deb') {
      try {
        const errMessage = await shellImpl?.openPath?.(downloaded.filePath);
        if (errMessage) {
          shellImpl?.showItemInFolder?.(downloaded.filePath);
          return { ok: true, mode: 'reveal', filePath: downloaded.filePath };
        }
        return { ok: true, mode: 'open', filePath: downloaded.filePath };
      } catch {
        try { shellImpl?.showItemInFolder?.(downloaded.filePath); } catch {}
        return { ok: true, mode: 'reveal', filePath: downloaded.filePath };
      }
    }

    try { shellImpl?.showItemInFolder?.(downloaded.filePath); } catch {}
    return { ok: true, mode: 'reveal', filePath: downloaded.filePath };
  }

  async function setAutoCheck(enabled) {
    const next = Boolean(enabled);
    await patchSettings({ autoCheckUpdates: next });
    if (next) {
      startSchedule({ immediate: false });
    } else {
      stopSchedule();
    }
    emit();
    return { ok: true, autoCheckUpdates: next };
  }

  async function skipVersion(version) {
    const target = typeof version === 'string' && version.trim() ? version.trim() : null;
    await patchSettings({ skippedUpdateVersion: target });
    emit();
    return { ok: true, skippedVersion: target };
  }

  async function openReleasePage() {
    const url = release?.releaseUrl ?? APP_RELEASES_PAGE_URL;
    if (!isAllowedGitHubUrl(url)) {
      return { ok: false, error: t('desktop.updater.untrustedUrl', undefined, activeLocale()) };
    }
    await shellImpl?.openExternal?.(url);
    return { ok: true, url };
  }

  function stopSchedule() {
    if (startupTimer) { clearTimeout(startupTimer); startupTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  }

  function startSchedule({ immediate = true } = {}) {
    stopSchedule();
    if (disposed || !packaged || !autoCheckEnabled()) return;
    if (immediate) {
      startupTimer = setTimeout(() => {
        startupTimer = null;
        if (!disposed && autoCheckEnabled()) void checkForUpdates({ manual: false });
      }, startupDelayMs);
      startupTimer.unref?.();
    }
    intervalTimer = setInterval(() => {
      if (!disposed && autoCheckEnabled()) void checkForUpdates({ manual: false });
    }, intervalMs);
    intervalTimer.unref?.();
  }

  function checkIfStale() {
    if (disposed || !packaged || !autoCheckEnabled()) return null;
    if (status === 'checking' || status === 'downloading' || status === 'verifying' || status === 'installing') {
      return null;
    }
    const lastMs = lastCheckedAt ? Date.parse(lastCheckedAt) : NaN;
    if (Number.isFinite(lastMs) && (now() - lastMs) < intervalMs) return null;
    return checkForUpdates({ manual: false });
  }

  function cleanup() {
    return cleanupOldInstallers({ updatesDir, currentVersion, now });
  }

  function dispose() {
    disposed = true;
    stopSchedule();
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
  }

  return {
    getState,
    checkForUpdates,
    checkIfStale,
    downloadUpdate,
    cancelDownload,
    installUpdate,
    setAutoCheck,
    skipVersion,
    openReleasePage,
    startSchedule,
    stopSchedule,
    cleanup,
    dispose,
  };
}
