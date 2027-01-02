import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { cleanupOldInstallers, createAppUpdater, detectInstallKind, safeUpdateFileName } from '../desktop/updater.mjs';
import { formatVersionTrigger, renderUpdateDialogMarkup } from '../public/update-dialog.mjs';
import { esc } from '../public/search.mjs';
import { t } from '../public/i18n.mjs';

const tempDirs = [];
async function makeTempDir(prefix = 'matt-deck-updater-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true });
  }
});

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeStreamResponse(chunks, { status = 200, url, headers = {} } = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const res = new Response(stream, { status, headers });
  if (url) Object.defineProperty(res, 'url', { value: url });
  return res;
}

function makeReleasePayload(assets, body = '') {
  return {
    tag_name: 'v0.2.0',
    name: 'Matt Deck v0.2.0',
    published_at: '2026-12-28T00:00:00Z',
    html_url: 'https://github.com/lujian101/matt-deck/releases/tag/v0.2.0',
    draft: false,
    prerelease: false,
    body,
    assets,
  };
}

describe('desktop updater helpers and lifecycle', () => {
  it('detects install kind across platforms and sanitizes filenames', () => {
    assert.equal(detectInstallKind({
      platform: 'win32',
      execPath: 'C:\\Apps\\MattDeck\\MattDeck.exe',
      existsSyncImpl: p => p.endsWith('Uninstall MattDeck.exe'),
    }), 'nsis');
    assert.equal(detectInstallKind({
      platform: 'win32',
      execPath: 'C:\\Portable\\MattDeck.exe',
      existsSyncImpl: () => false,
    }), 'portable');
    assert.equal(detectInstallKind({ platform: 'darwin', execPath: '/Applications/MattDeck.app/Contents/MacOS/MattDeck' }), 'dmg');
    assert.equal(detectInstallKind({ platform: 'linux', execPath: '/tmp/app', env: { APPIMAGE: '/home/u/MattDeck.AppImage' } }), 'appimage');
    assert.equal(detectInstallKind({ platform: 'linux', execPath: '/usr/bin/matt-deck', env: {} }), 'deb');
    assert.equal(safeUpdateFileName('../evil/MattDeck Setup 0.2.0.exe'), 'MattDeck_Setup_0.2.0.exe');
    assert.throws(() => safeUpdateFileName('..'));
  });

  it('cleans up .part files and installers at or below currentVersion', async () => {
    const dir = await makeTempDir();
    await fs.writeFile(path.join(dir, 'MattDeck.Setup.0.1.0.exe'), 'old');
    await fs.writeFile(path.join(dir, 'MattDeck.Setup.0.2.0.exe'), 'new');
    await fs.writeFile(path.join(dir, 'MattDeck.Setup.0.3.0.exe.part'), 'partial');
    const result = await cleanupOldInstallers({ updatesDir: dir, currentVersion: '0.1.0' });
    assert.deepEqual([...result.removed].sort(), ['MattDeck.Setup.0.1.0.exe', 'MattDeck.Setup.0.3.0.exe.part']);
    const remaining = await fs.readdir(dir);
    assert.deepEqual(remaining, ['MattDeck.Setup.0.2.0.exe']);
  });

  it('downloads, verifies SHA-256, reuses cached installer, and launches NSIS detached on Windows', async () => {
    const dataDir = await makeTempDir();
    const payloadBytes = Buffer.from('installer-binary-content-0.2.0');
    const digest = sha256(payloadBytes);
    const assetUrl = 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck.Setup.0.2.0.exe';
    const sumsUrl = 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/SHA256SUMS.txt';
    const assets = [
      { name: 'MattDeck.Setup.0.2.0.exe', size: payloadBytes.length, browser_download_url: assetUrl },
      { name: 'SHA256SUMS.txt', size: 120, browser_download_url: sumsUrl },
    ];
    let assetDownloads = 0;
    let settings = { debugMode: false };
    const spawned = [];
    let quitCalled = false;

    const updater = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'win32',
      arch: 'x64',
      execPath: 'C:\\Apps\\MattDeck\\MattDeck.exe',
      existsSyncImpl: p => p.endsWith('Uninstall MattDeck.exe'),
      getLocale: () => 'zh-CN',
      getSettings: () => settings,
      patchSettings: async patch => { settings = { ...settings, ...patch }; },
      spawnImpl: (file, args, opts) => {
        spawned.push({ file, args, opts });
        return { unref() {} };
      },
      onQuitForInstall: () => { quitCalled = true; },
      fetchImpl: async url => {
        if (url.includes('releases/latest')) return new Response(JSON.stringify(makeReleasePayload(assets)), { status: 200 });
        if (url === sumsUrl) return new Response(`${digest}  MattDeck.Setup.0.2.0.exe\n`, { status: 200 });
        if (url === assetUrl) {
          assetDownloads += 1;
          return makeStreamResponse([payloadBytes.subarray(0, 10), payloadBytes.subarray(10)], {
            status: 200,
            url: 'https://objects.githubusercontent.com/matt-deck/MattDeck.Setup.0.2.0.exe',
            headers: { 'content-length': String(payloadBytes.length) },
          });
        }
        throw new Error('unexpected url: ' + url);
      },
    });

    const checked = await updater.checkForUpdates({ manual: true });
    assert.equal(checked.status, 'available');
    assert.equal(checked.hasBadge, true);

    await updater.skipVersion('0.2.0');
    assert.equal(updater.getState().hasBadge, false);
    await updater.skipVersion(null);
    assert.equal(updater.getState().hasBadge, true);

    const dl1 = await updater.downloadUpdate();
    assert.equal(dl1.ok, true);
    assert.equal(assetDownloads, 1);
    assert.equal(updater.getState().status, 'downloaded');
    assert.equal(updater.getState().downloaded?.sha256, digest);

    // Re-downloading the verified file reuses the cached copy without re-fetching.
    const dl2 = await updater.downloadUpdate();
    assert.equal(dl2.ok, true);
    assert.equal(assetDownloads, 1);

    const installRes = await updater.installUpdate();
    assert.equal(installRes.ok, true);
    assert.equal(installRes.mode, 'installer');
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].opts.detached, true);
    assert.equal(quitCalled, true);
  });

  it('hard-fails and deletes partial file on checksum mismatch or missing checksum', async () => {
    const dataDir = await makeTempDir();
    const payloadBytes = Buffer.from('corrupt-bytes');
    const assetUrl = 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck.Setup.0.2.0.exe';
    const assets = [{ name: 'MattDeck.Setup.0.2.0.exe', size: payloadBytes.length, browser_download_url: assetUrl }];

    const missingUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'win32',
      arch: 'x64',
      existsSyncImpl: () => true,
      fetchImpl: async () => new Response(JSON.stringify(makeReleasePayload(assets, '')), { status: 200 }),
    });
    await missingUpdater.checkForUpdates({ manual: true });
    const missingRes = await missingUpdater.downloadUpdate();
    assert.equal(missingRes.ok, false);
    assert.equal(missingUpdater.getState().status, 'error');

    const badSum = '0'.repeat(64);
    const mismatchUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'win32',
      arch: 'x64',
      existsSyncImpl: () => true,
      fetchImpl: async url => {
        if (url.includes('releases/latest')) {
          return new Response(JSON.stringify(makeReleasePayload(assets, `## SHA-256 checksums\n${badSum}  MattDeck.Setup.0.2.0.exe`)), { status: 200 });
        }
        return makeStreamResponse([payloadBytes], { status: 200, url: assetUrl });
      },
    });
    await mismatchUpdater.checkForUpdates({ manual: true });
    const mismatchRes = await mismatchUpdater.downloadUpdate();
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchUpdater.getState().status, 'error');
    const files = await fs.readdir(path.join(dataDir, 'updates'));
    assert.deepEqual(files, []);
  });

  it('handles portable reveal, macOS dmg open, Linux AppImage chmod+reveal, and dev-mode guard', async () => {
    const dataDir = await makeTempDir();
    const bodyBytes = Buffer.from('package-data');
    const digest = sha256(bodyBytes);
    const actions = [];
    const shellImpl = {
      showItemInFolder: p => actions.push(['reveal', p]),
      openPath: async p => { actions.push(['open', p]); return ''; },
    };

    const devUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: false,
      dataDir,
      platform: 'win32',
      arch: 'x64',
      env: {},
    });
    assert.equal((await devUpdater.downloadUpdate()).ok, false);

    // Windows portable zip
    const zipUrl = 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0-win.zip';
    const portable = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'win32',
      arch: 'x64',
      existsSyncImpl: () => false,
      shellImpl,
      fetchImpl: async url => url.includes('releases/latest')
        ? new Response(JSON.stringify(makeReleasePayload(
          [{ name: 'MattDeck-0.2.0-win.zip', size: bodyBytes.length, browser_download_url: zipUrl }],
          `${digest}  MattDeck-0.2.0-win.zip`,
        )), { status: 200 })
        : makeStreamResponse([bodyBytes], { status: 200, url: zipUrl }),
    });
    await portable.checkForUpdates({ manual: true });
    assert.equal((await portable.downloadUpdate()).ok, true);
    assert.equal((await portable.installUpdate()).mode, 'reveal');

    // macOS dmg
    const dmgUrl = 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0-arm64.dmg';
    const mac = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'darwin',
      arch: 'arm64',
      shellImpl,
      fetchImpl: async url => url.includes('releases/latest')
        ? new Response(JSON.stringify(makeReleasePayload(
          [{ name: 'MattDeck-0.2.0-arm64.dmg', size: bodyBytes.length, browser_download_url: dmgUrl }],
          `${digest}  MattDeck-0.2.0-arm64.dmg`,
        )), { status: 200 })
        : makeStreamResponse([bodyBytes], { status: 200, url: dmgUrl }),
    });
    await mac.checkForUpdates({ manual: true });
    assert.equal((await mac.downloadUpdate()).ok, true);
    assert.equal((await mac.installUpdate()).mode, 'open');

    // Linux AppImage
    const appUrl = 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0.AppImage';
    const linuxApp = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'linux',
      arch: 'x64',
      env: { APPIMAGE: '/home/u/MattDeck.AppImage' },
      shellImpl,
      fetchImpl: async url => url.includes('releases/latest')
        ? new Response(JSON.stringify(makeReleasePayload(
          [{ name: 'MattDeck-0.2.0.AppImage', size: bodyBytes.length, browser_download_url: appUrl }],
          `${digest}  MattDeck-0.2.0.AppImage`,
        )), { status: 200 })
        : makeStreamResponse([bodyBytes], { status: 200, url: appUrl }),
    });
    await linuxApp.checkForUpdates({ manual: true });
    assert.equal((await linuxApp.downloadUpdate()).ok, true);
    assert.equal((await linuxApp.installUpdate()).mode, 'reveal');
    assert.deepEqual(actions.map(item => item[0]), ['reveal', 'open', 'reveal']);
  });

  it('renders CSP-safe update dialog markup without inline styles or event handlers', () => {
    const trigger = formatVersionTrigger({
      version: '0.1.0',
      buildStamp: '2026-12-28',
      updateState: { hasBadge: true, release: { latestVersion: '0.2.0' } },
      t: (key, vars) => t(key, vars, 'zh-CN'),
      esc,
    });
    assert.match(trigger, /update-pill/);
    assert.match(trigger, /0\.2\.0/);
    assert.doesNotMatch(trigger, /\sstyle=/i);

    const html = renderUpdateDialogMarkup({
      version: '0.1.0',
      isDesktop: true,
      locale: 'zh-CN',
      t: (key, vars) => t(key, vars, 'zh-CN'),
      esc,
      updateState: {
        status: 'downloading',
        currentVersion: '0.1.0',
        canInstall: true,
        autoCheckUpdates: true,
        progress: { receivedBytes: 512, totalBytes: 1024, percent: 50, bytesPerSecond: 256 },
        release: {
          latestVersion: '0.2.0',
          publishedAt: '2026-12-28T00:00:00Z',
          releaseUrl: 'https://github.com/lujian101/matt-deck/releases/tag/v0.2.0',
          updateAvailable: true,
          notesHtml: '<p>Changelog</p>',
          asset: { name: 'MattDeck.Setup.0.2.0.exe', size: 1024, kind: 'windows-nsis' },
        },
      },
    });
    assert.match(html, /<progress class="update-progress" max="100" value="50">/);
    assert.doesNotMatch(html, /\sstyle=/i);
    assert.doesNotMatch(html, /\son[a-z]+=/i);
  });

  it('wires update click targets in app.js delegation and uses only defined CSS theme variables', async () => {
    const appJs = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
    const selectorLine = appJs.match(/event\.target\.closest\('(\[data-accept-ticket\][^']+)'\)/)?.[1] ?? '';
    assert.ok(selectorLine.includes('[data-open-update]'), 'app.js delegates [data-open-update] clicks');
    assert.ok(selectorLine.includes('[data-update-action]'), 'app.js delegates [data-update-action] clicks');

    const styleCss = await fs.readFile(new URL('../public/style.css', import.meta.url), 'utf8');
    assert.doesNotMatch(styleCss, /var\(--surface-2\)/, 'style.css must use --panel-2 instead of undefined --surface-2');
    assert.doesNotMatch(styleCss, /var\(--ink\)/, 'style.css must use --text instead of undefined --ink');
  });

  it('runs stale background checks only after the 4-hour interval elapses', async () => {
    const dataDir = await makeTempDir();
    let clock = Date.parse('2026-12-28T00:00:00Z');
    let calls = 0;
    const updater = createAppUpdater({
      currentVersion: '0.1.0',
      packaged: true,
      dataDir,
      platform: 'win32',
      arch: 'x64',
      now: () => clock,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify(makeReleasePayload([], '')), { status: 200 });
      },
    });
    await updater.checkForUpdates({ manual: false });
    assert.equal(calls, 1);

    clock += 3 * 60 * 60 * 1000;
    assert.equal(updater.checkIfStale(), null);
    assert.equal(calls, 1);

    clock += 60 * 60 * 1000;
    await updater.checkIfStale();
    assert.equal(calls, 2);
  });
});
