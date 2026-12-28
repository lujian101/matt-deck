import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  APP_RELEASES_API_URL,
  checkLatestRelease,
  cleanReleaseNotes,
  compareSemver,
  findChecksumAsset,
  isAllowedGitHubUrl,
  isNewerVersion,
  normalizeAssetKey,
  parseSemver,
  parseSha256Checksums,
  resolveAssetChecksum,
  selectReleaseAsset,
} from '../app-update.mjs';
import { createRouter } from '../routes.mjs';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const SAMPLE_ASSETS = [
  { name: 'MattDeck.Setup.0.2.0.exe', size: 1000, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck.Setup.0.2.0.exe' },
  { name: 'MattDeck-0.2.0-win.zip', size: 900, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0-win.zip' },
  { name: 'MattDeck-0.2.0-arm64.dmg', size: 1200, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0-arm64.dmg' },
  { name: 'MattDeck-0.2.0.dmg', size: 1150, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0.dmg' },
  { name: 'MattDeck-0.2.0.AppImage', size: 1300, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/MattDeck-0.2.0.AppImage' },
  { name: 'matt-deck_0.2.0_amd64.deb', size: 1100, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/matt-deck_0.2.0_amd64.deb' },
  { name: 'SHA256SUMS.txt', size: 512, browser_download_url: 'https://github.com/lujian101/matt-deck/releases/download/v0.2.0/SHA256SUMS.txt' },
];

describe('app-update core helpers', () => {
  it('validates official GitHub HTTPS URLs only', () => {
    assert.equal(isAllowedGitHubUrl('https://api.github.com/repos/lujian101/matt-deck/releases/latest'), true);
    assert.equal(isAllowedGitHubUrl('https://github.com/lujian101/matt-deck/releases/download/v0.2.0/a.exe'), true);
    assert.equal(isAllowedGitHubUrl('https://objects.githubusercontent.com/some/blob'), true);
    assert.equal(isAllowedGitHubUrl('https://release-assets.githubusercontent.com/some/blob'), true);
    assert.equal(isAllowedGitHubUrl('https://github-releases.githubusercontent.com/some/blob'), true);
    assert.equal(isAllowedGitHubUrl('http://github.com/lujian101/matt-deck'), false);
    assert.equal(isAllowedGitHubUrl('https://evil.example/MattDeck.exe'), false);
    assert.equal(isAllowedGitHubUrl('https://github.com.evil.example/a'), false);
    assert.equal(isAllowedGitHubUrl(''), false);
  });

  it('parses and compares SemVer 2.0.0 strings', () => {
    assert.equal(parseSemver('v1.2.3')?.version, '1.2.3');
    assert.equal(parseSemver('0.1.0-beta.1')?.version, '0.1.0-beta.1');
    assert.equal(parseSemver('not-a-version'), null);
    assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
    assert.equal(compareSemver('0.1.0', '0.1.1'), -1);
    assert.equal(compareSemver('v0.10.0', '0.2.0'), 1);
    assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.2'), -1);
    assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
    assert.equal(isNewerVersion('0.1.0', 'v0.1.1'), true);
    assert.equal(isNewerVersion('0.1.1', '0.1.0'), false);
    assert.equal(isNewerVersion('0.1.0', '0.1.0'), false);
    assert.equal(isNewerVersion('0.1.0', 'invalid'), false);
  });

  it('matches release assets across Windows, macOS, and Linux install kinds', () => {
    assert.equal(selectReleaseAsset(SAMPLE_ASSETS, { platform: 'win32', arch: 'x64', installKind: 'nsis' })?.name, 'MattDeck.Setup.0.2.0.exe');
    assert.equal(selectReleaseAsset(SAMPLE_ASSETS, { platform: 'win32', arch: 'x64', installKind: 'portable' })?.name, 'MattDeck-0.2.0-win.zip');
    assert.equal(selectReleaseAsset(SAMPLE_ASSETS, { platform: 'darwin', arch: 'arm64' })?.name, 'MattDeck-0.2.0-arm64.dmg');
    assert.equal(selectReleaseAsset(SAMPLE_ASSETS, { platform: 'darwin', arch: 'x64' })?.name, 'MattDeck-0.2.0.dmg');
    assert.equal(selectReleaseAsset(SAMPLE_ASSETS, { platform: 'linux', arch: 'x64', installKind: 'appimage' })?.name, 'MattDeck-0.2.0.AppImage');
    assert.equal(selectReleaseAsset(SAMPLE_ASSETS, { platform: 'linux', arch: 'x64', installKind: 'deb' })?.name, 'matt-deck_0.2.0_amd64.deb');
    assert.equal(findChecksumAsset(SAMPLE_ASSETS)?.name, 'SHA256SUMS.txt');

    const untrusted = [{ name: 'MattDeck.Setup.0.2.0.exe', browser_download_url: 'https://evil.example/app.exe' }];
    assert.equal(selectReleaseAsset(untrusted, { platform: 'win32', arch: 'x64', installKind: 'nsis' }), null);
  });

  it('normalizes filenames and prefers SHA256SUMS.txt with release-body fallback', () => {
    assert.equal(normalizeAssetKey('dist/MattDeck Setup 0.1.0.exe'), 'mattdeck.setup.0.1.0.exe');
    assert.equal(normalizeAssetKey('MattDeck.Setup.0.1.0.exe'), 'mattdeck.setup.0.1.0.exe');

    const parsed = parseSha256Checksums(`${SHA_A}  dist/MattDeck Setup 0.1.0.exe\n${SHA_B} *matt-deck_0.1.0_amd64.deb\n`);
    assert.equal(parsed.get('mattdeck.setup.0.1.0.exe')?.sha256, SHA_A);
    assert.equal(parsed.get('matt-deck_0.1.0_amd64.deb')?.sha256, SHA_B);

    const preferFile = resolveAssetChecksum({
      assetName: 'MattDeck.Setup.0.1.0.exe',
      checksumText: `${SHA_A}  MattDeck.Setup.0.1.0.exe`,
      releaseBody: `## SHA-256 checksums\n\n${SHA_B}  dist/MattDeck Setup 0.1.0.exe`,
    });
    assert.deepEqual(preferFile, { sha256: SHA_A, source: 'checksum-file' });

    const fallbackBody = resolveAssetChecksum({
      assetName: 'MattDeck.Setup.0.1.0.exe',
      checksumText: '',
      releaseBody: `## SHA-256 checksums\n\n${SHA_B}  dist/MattDeck Setup 0.1.0.exe`,
    });
    assert.deepEqual(fallbackBody, { sha256: SHA_B, source: 'release-body' });

    assert.deepEqual(resolveAssetChecksum({ assetName: 'unknown.exe', checksumText: '', releaseBody: '' }), { sha256: null, source: null });
  });

  it('strips SHA-256 checksum sections from release notes while keeping surrounding headings', () => {
    const cleaned = cleanReleaseNotes([
      "## What's Changed",
      '- Added updater',
      '',
      '## SHA-256 checksums',
      `${SHA_A}  MattDeck.Setup.0.2.0.exe`,
      '',
      '## Notes',
      'Unsigned build hint.',
    ].join('\n'));
    assert.match(cleaned, /What's Changed/);
    assert.match(cleaned, /Added updater/);
    assert.doesNotMatch(cleaned, /SHA-256 checksums/);
    assert.doesNotMatch(cleaned, new RegExp(SHA_A));
    assert.match(cleaned, /Unsigned build hint/);
  });

  it('checks latest release, skips draft/prerelease, handles rate limits, and renders safe HTML', async () => {
    let calledUrl = '';
    const okResult = await checkLatestRelease({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      installKind: 'nsis',
      locale: 'en',
      fetchImpl: async url => {
        calledUrl = url;
        return new Response(JSON.stringify({
          tag_name: 'v0.2.0',
          name: 'Matt Deck v0.2.0',
          published_at: '2026-12-28T00:00:00Z',
          html_url: 'https://github.com/lujian101/matt-deck/releases/tag/v0.2.0',
          draft: false,
          prerelease: false,
          body: '## Highlights\n- New updater\n<script>alert(1)</script>\n\n## SHA-256 checksums\n' + SHA_A + '  MattDeck.Setup.0.2.0.exe',
          assets: SAMPLE_ASSETS,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.equal(calledUrl, APP_RELEASES_API_URL);
    assert.equal(okResult.ok, true);
    assert.equal(okResult.updateAvailable, true);
    assert.equal(okResult.latestVersion, '0.2.0');
    assert.equal(okResult.asset?.name, 'MattDeck.Setup.0.2.0.exe');
    assert.equal(okResult.checksumAsset?.name, 'SHA256SUMS.txt');
    assert.doesNotMatch(okResult.notesHtml, /<script>/i);
    assert.doesNotMatch(okResult.notesHtml, /SHA-256 checksums/);

    const upToDate = await checkLatestRelease({
      currentVersion: '0.2.0',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async () => new Response(JSON.stringify({
        tag_name: 'v0.2.0',
        draft: false,
        prerelease: false,
        body: '',
        assets: SAMPLE_ASSETS,
      }), { status: 200 }),
    });
    assert.equal(upToDate.updateAvailable, false);

    const draftResult = await checkLatestRelease({
      currentVersion: '0.1.0',
      fetchImpl: async () => new Response(JSON.stringify({ tag_name: 'v9.9.9', draft: true, prerelease: false }), { status: 200 }),
    });
    assert.equal(draftResult.ok, true);
    assert.equal(draftResult.updateAvailable, false);

    const rateLimited = await checkLatestRelease({
      currentVersion: '0.1.0',
      locale: 'zh-CN',
      fetchImpl: async () => new Response('API rate limit exceeded', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
      }),
    });
    assert.equal(rateLimited.ok, false);
    assert.match(rateLimited.error, /403|限/);
  });

  it('exposes /api/app-update in browser mode and returns 502 on upstream failure', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-update-route-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const configPath = path.join(dir, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }));

    const okRouter = createRouter({
      configPath,
      checkAppUpdate: async () => ({
        ok: true,
        currentVersion: '0.1.0',
        latestVersion: '0.2.0',
        tagName: 'v0.2.0',
        releaseName: 'v0.2.0',
        publishedAt: '2026-12-28T00:00:00Z',
        releaseUrl: 'https://github.com/lujian101/matt-deck/releases/tag/v0.2.0',
        updateAvailable: true,
        notesHtml: '<p>Notes</p>',
        asset: SAMPLE_ASSETS[0],
        checkedAt: '2026-12-28T00:00:00Z',
      }),
    });
    const okRes = await okRouter({ method: 'GET', pathname: '/api/app-update' });
    assert.equal(okRes.status, 200);
    const okBody = JSON.parse(okRes.body);
    assert.equal(okBody.mode, 'browser');
    assert.equal(okBody.updateAvailable, true);
    assert.equal(okBody.latestVersion, '0.2.0');

    const failRouter = createRouter({
      configPath,
      checkAppUpdate: async () => ({ ok: false, error: 'offline', currentVersion: '0.1.0', releaseUrl: 'https://github.com/lujian101/matt-deck/releases', checkedAt: '2026-12-28T00:00:00Z' }),
    });
    const failRes = await failRouter({ method: 'GET', pathname: '/api/app-update' });
    assert.equal(failRes.status, 502);
    assert.equal(JSON.parse(failRes.body).error, 'offline');
  });
});
