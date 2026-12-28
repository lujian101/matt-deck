import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const read = async name => (await fs.readFile(new URL(`../${name}`, import.meta.url), 'utf8')).replace(/\r\n?/g, '\n');

test('electron-builder.yml configures tri-platform desktop targets without a host-only Electron dist', async () => {
  const config = await read('electron-builder.yml');
  assert.doesNotMatch(config, /^\s*electronDist:/m, 'each target architecture must resolve its own Electron distribution');
  assert.match(config, /^\s*- build\/trayTemplate\.png$/m, 'the macOS tray template is packaged');
  assert.match(config, /^\s*- build\/trayTemplate@2x\.png$/m, 'the macOS retina tray template is packaged');
  assert.match(config, /^\s*shortcutName:\s*MattDeck$/m, 'shortcut naming follows the product name on every locale');

  const mac = config.match(/^mac:\n([\s\S]*?)(?=^\S)/m)?.[1] ?? '';
  assert.match(mac, /target:\s*dmg/);
  assert.match(mac, /target:\s*zip/);
  assert.equal((mac.match(/- (?:x64|arm64)/g) ?? []).length, 4, 'macOS builds dmg and zip for x64 and arm64');
  assert.match(mac, /identity:\s*['"]-['"]/, 'unsigned macOS builds use ad-hoc signing so arm64 bundles launch');

  const linux = config.match(/^linux:\n([\s\S]*)/m)?.[1] ?? '';
  assert.match(linux, /target:\s*AppImage/);
  assert.match(linux, /target:\s*deb/);
  assert.equal((linux.match(/- x64/g) ?? []).length, 2, 'Linux builds AppImage and deb for x64');
  assert.match(linux, /maintainer:/, 'deb packaging declares a maintainer');
  assert.match(linux, /syncDesktopName:\s*true/);
});

test('package.json carries the metadata Linux packages and desktop integration require', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.match(pkg.homepage, /^https:\/\/github\.com\/[^/]+\/matt-deck$/);
  assert.equal(pkg.desktopName, 'matt-deck.desktop');
  assert.equal(pkg.main, 'desktop/main.mjs');
});

test('markdown renderer root module and highlight.js runtime dependency are wired for packaging', async () => {
  const pkg = JSON.parse(await read('package.json'));
  const config = await read('electron-builder.yml');
  assert.match(pkg.dependencies?.['highlight.js'] ?? '', /^\^11\./, 'highlight.js is a runtime dependency');
  assert.equal(pkg.devDependencies?.['highlight.js'], undefined, 'highlight.js must not be dev-only under asar: false');
  assert.ok(pkg.scripts.check.includes('node --check markdown-renderer.mjs'), 'check script validates markdown-renderer.mjs');
  assert.match(config, /^\s*-\s*markdown-renderer\.mjs$/m, 'electron-builder files list includes markdown-renderer.mjs');
});

test('ci.yml runs syntax checks and unit tests on Windows, macOS and Linux', async () => {
  const ci = await read('.github/workflows/ci.yml');
  for (const runner of ['windows-latest', 'macos-15-intel', 'ubuntu-latest']) {
    assert.match(ci, new RegExp(runner));
  }
  assert.match(ci, /node-version:\s*22/);
  assert.match(ci, /run:\s*npm ci/);
  assert.match(ci, /run:\s*npm run check/);
  assert.match(ci, /run:\s*npm test/);
  assert.match(ci, /^\s*push:/m);
  assert.match(ci, /^\s*pull_request:/m);
});

test('release.yml builds three platforms on version tags and uploads a seed-free draft release', async () => {
  const release = await read('.github/workflows/release.yml');
  assert.match(release, /tags:\s*\n\s*-\s*['"]?v\*/);
  for (const runner of ['windows-latest', 'macos-15-intel', 'ubuntu-latest']) {
    assert.match(release, new RegExp(runner));
  }
  assert.match(release, /npm ci/);
  assert.match(release, /npm run check/);
  assert.match(release, /npm test/);
  assert.match(release, /npm run dist -- --publish never/);
  assert.match(release, /release\/\*\.exe/);
  assert.match(release, /release\/\*\.zip/);
  assert.match(release, /release\/\*\.dmg/);
  assert.match(release, /release\/\*\.AppImage/);
  assert.match(release, /release\/\*\.deb/);
  assert.match(release, /MATT_DECK_INCLUDE_SEED:\s*['"]?0['"]?/);
  assert.match(release, /build\/seed-deck\.json/);
  assert.match(release, /gh release create[\s\S]*?--draft/);
  assert.match(release, /SHA256SUMS\.txt/);
  assert.match(release, /releases\/generate-notes/);
  assert.match(release, /SmartScreen/);
  assert.match(release, /Gatekeeper/);
});

test('app-update root module is wired for syntax checks and packaging', async () => {
  const pkg = JSON.parse(await read('package.json'));
  const config = await read('electron-builder.yml');
  assert.ok(pkg.scripts.check.includes('node --check app-update.mjs'));
  assert.ok(pkg.scripts.check.includes('node --check desktop/updater.mjs'));
  assert.ok(pkg.scripts.check.includes('node --check public/update-dialog.mjs'));
  assert.match(config, /^\s*-\s*app-update\.mjs$/m);
});

test('README files document three-platform installs and first-launch warnings', async () => {
  const en = await read('README.md');
  const zh = await read('README.zh-CN.md');
  for (const doc of [en, zh]) {
    assert.match(doc, /Windows/);
    assert.match(doc, /macOS/);
    assert.match(doc, /Linux/);
    assert.match(doc, /AppImage/);
    assert.match(doc, /\.deb/);
    assert.match(doc, /SmartScreen/);
    assert.match(doc, /Gatekeeper/);
  }
});
