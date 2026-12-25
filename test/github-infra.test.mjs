import test, { after } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { exportPublic, sourceRelFor } from '../scripts/export-public.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepoFile = rel => fs.readFileSync(path.join(REPO_ROOT, ...rel.split('/')), 'utf8').replace(/\r\n?/g, '\n');
const loadYaml = rel => yaml.load(readRepoFile(rel), { filename: rel, strict: true });

const ISSUE_FORM_TYPES = new Set(['markdown', 'input', 'textarea', 'dropdown', 'checkboxes']);

function assertValidIssueForm(rel) {
  const form = loadYaml(rel);
  assert.ok(form && typeof form === 'object' && !Array.isArray(form), `${rel} parses to a mapping`);
  assert.equal(typeof form.name, 'string');
  assert.ok(form.name.trim().length > 0, `${rel} has a non-empty name`);
  assert.equal(typeof form.description, 'string');
  assert.ok(form.description.trim().length > 0, `${rel} has a non-empty description`);
  assert.ok(Array.isArray(form.body) && form.body.length >= 3, `${rel} has a non-trivial body`);

  const ids = new Set();
  for (const block of form.body) {
    assert.ok(block && typeof block === 'object' && !Array.isArray(block), `${rel} body blocks are mappings`);
    assert.ok(ISSUE_FORM_TYPES.has(block.type), `${rel} block type ${block.type} is a GitHub Issue Form type`);
    assert.ok(block.attributes && typeof block.attributes === 'object', `${rel} block has attributes`);
    if (block.type !== 'markdown') {
      assert.equal(typeof block.attributes.label, 'string');
      assert.ok(block.attributes.label.trim().length > 0, `${rel} input block has a label`);
      assert.equal(typeof block.id, 'string', `${rel} input block declares an id`);
      assert.match(block.id, /^[a-zA-Z][a-zA-Z0-9_-]*$/, `${rel} block id "${block.id}" is a valid GitHub field id`);
      assert.equal(ids.has(block.id), false, `${rel} block ids are unique: ${block.id}`);
      ids.add(block.id);
      if (block.type === 'dropdown') {
        assert.ok(Array.isArray(block.attributes.options) && block.attributes.options.length >= 2, `${rel} dropdown ${block.id} lists options`);
      }
    }
  }
  return form.body;
}

test('all GitHub workflow files parse as valid YAML and ci.yml covers Windows, macOS and Linux on Node 22 without secrets', () => {
  const ci = loadYaml('.github/workflows/ci.yml');
  assert.ok(ci && typeof ci === 'object');
  assert.ok(ci.on && typeof ci.on === 'object', 'ci.yml has on triggers mapping');
  assert.ok('push' in ci.on, 'ci.yml triggers on push');
  assert.ok('pull_request' in ci.on, 'ci.yml triggers on pull_request');
  assert.equal(ci.permissions?.contents, 'read', 'ci.yml only requests read-only contents permission');

  const job = ci.jobs?.test;
  assert.ok(job, 'ci.yml defines a test job');
  assert.deepEqual([...job.strategy.matrix.os].sort(), ['macos-15-intel', 'ubuntu-latest', 'windows-latest']);
  const steps = job.steps.map(step => String(step.run ?? ''));
  for (const cmd of ['npm ci', 'npm run check', 'npm test']) {
    assert.ok(steps.some(run => run.trim() === cmd), `ci.yml runs exact command: ${cmd}`);
  }
  const setupStep = job.steps.find(step => String(step.uses ?? '').startsWith('actions/setup-node@'));
  assert.ok(setupStep, 'ci.yml sets up Node.js');
  assert.equal(String(setupStep.with['node-version']), '22');
  assert.doesNotMatch(readRepoFile('.github/workflows/ci.yml'), /secrets\./, 'ci.yml never references private secrets');

  // release.yml must also stay valid YAML after public export.
  const release = loadYaml('.github/workflows/release.yml');
  assert.ok(release && release.jobs && release.jobs.build && release.jobs.release);
});

test('bug_report.yml is a valid GitHub Issue Form collecting OS, Node version and reproduction steps', () => {
  const body = assertValidIssueForm('.github/ISSUE_TEMPLATE/bug_report.yml');
  const labelOrId = body.map(block => `${block.id ?? ''} ${block.attributes?.label ?? ''}`);
  assert.ok(labelOrId.some(text => /operating system|\bos\b/i.test(text)), 'bug report asks for operating system');
  assert.ok(labelOrId.some(text => /node\.js|node\b/i.test(text)), 'bug report asks for Node.js version');
  assert.ok(labelOrId.some(text => /reproduc|steps/i.test(text)), 'bug report asks for reproduction steps');
  assert.ok(body.some(block => block.type === 'textarea' && block.validations?.required === true), 'bug report has at least one required textarea');
});

test('feature_request.yml is a valid GitHub Issue Form collecting motivation and proposed solution', () => {
  const body = assertValidIssueForm('.github/ISSUE_TEMPLATE/feature_request.yml');
  const labelOrId = body.map(block => `${block.id ?? ''} ${block.attributes?.label ?? ''}`);
  assert.ok(labelOrId.some(text => /problem|motivation|use case|pain/i.test(text)), 'feature request asks for motivation / problem');
  assert.ok(labelOrId.some(text => /solution|proposal/i.test(text)), 'feature request asks for proposed solution');
});

test('CONTRIBUTING.md documents local commands, zero-build ESM, strict CSP, whitelist wiring and commit habits', () => {
  const doc = readRepoFile('CONTRIBUTING.md');
  for (const cmd of ['npm ci', 'npm start', 'npm run desktop', 'npm run check', 'npm test', 'npm run dist']) {
    assert.ok(doc.includes(cmd), `CONTRIBUTING.md mentions ${cmd}`);
  }
  assert.match(doc, /Node\.js[^\n]{0,20}(?:>=|22)/, 'CONTRIBUTING.md states Node.js >= 22');
  assert.match(doc, /zero-build|no build step|native ESM/i, 'CONTRIBUTING.md explains zero-build native ESM');
  assert.ok(doc.includes("script-src 'self'") && doc.includes("style-src 'self'"), 'CONTRIBUTING.md states strict CSP directives');
  assert.match(doc, /inline (?:style|<script)|inline scripts/i, 'CONTRIBUTING.md warns against inline scripts/styles');
  assert.ok(doc.includes('public/icons.mjs'), 'CONTRIBUTING.md points icons to public/icons.mjs');
  assert.ok(doc.includes('routes.mjs') && doc.includes('assets'), 'CONTRIBUTING.md explains routes.mjs assets whitelist');
  assert.ok(doc.includes('package.json') && doc.includes('scripts.check'), 'CONTRIBUTING.md explains package.json scripts.check linkage');
  assert.ok(doc.includes('electron-builder.yml') && doc.includes('files'), 'CONTRIBUTING.md explains electron-builder.yml files linkage');
  assert.ok(doc.includes('dependencies'), 'CONTRIBUTING.md explains runtime dependencies placement');

  // Public export boundary documentation
  assert.ok(doc.includes('scripts/export-public.mjs'), 'CONTRIBUTING.md documents the public export script');
  assert.ok(doc.includes('--out') && doc.includes('--dry-run') && doc.includes('--force'), 'CONTRIBUTING.md documents export flags');
  for (const dir of ['.agentic-dev', '.agents-ruler', '.scratch', '.agents']) {
    assert.ok(doc.includes(dir), `CONTRIBUTING.md names excluded directory ${dir}`);
  }

  // Commit & test conventions
  assert.match(doc, /commit/i, 'CONTRIBUTING.md covers commit habits');
  assert.match(doc, /node --test|test\/|node:test/, 'CONTRIBUTING.md covers unit test conventions');
});

test('.gitattributes pins LF checkout for text files and binary handling for images so cross-platform CI is stable', () => {
  const attrs = readRepoFile('.gitattributes');
  assert.match(attrs, /^\*\s+text=auto\s+eol=lf$/m, '.gitattributes forces LF line endings on checkout across platforms');
  assert.match(attrs, /^\*\.png\s+binary$/m, '.gitattributes marks PNG files as binary');
});

const PUBLIC_REPO_URL = 'https://github.com/lujian101/matt-deck';
const EN_SCREENSHOTS = [
  'docs/screenshots/overview-dark.png',
  'docs/screenshots/graph-canvas.png',
  'docs/screenshots/capability-map.png',
];
const ZH_SCREENSHOTS = [
  'docs/screenshots/overview-dark-zh.png',
  'docs/screenshots/graph-canvas-zh.png',
  'docs/screenshots/capability-map-zh.png',
];
const ALL_SCREENSHOTS = [...EN_SCREENSHOTS, ...ZH_SCREENSHOTS];
const EXPORT_PREVIEW_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-infra-export-'));
after(() => fs.rmSync(EXPORT_PREVIEW_DIR, { recursive: true, force: true }));
const PUBLIC_EXPORTED_FILES = new Set(
  exportPublic({ sourceRoot: REPO_ROOT, outDir: EXPORT_PREVIEW_DIR }).files,
);
/** Read a file from the actual exported tree (so mapped AGENTS.md never reads private root AGENTS.md). */
const readExportedFile = rel => fs.readFileSync(path.join(EXPORT_PREVIEW_DIR, ...rel.split('/')), 'utf8').replace(/\r\n?/g, '\n');

function localMarkdownTargets(rel, readFile = readRepoFile) {
  const doc = readFile(rel);
  const rawTargets = [...doc.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map(match => match[1]);
  const local = [];
  for (const rawTarget of rawTargets) {
    if (/^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
    const cleanTarget = decodeURIComponent(rawTarget.split('#')[0]);
    if (!cleanTarget) continue;
    local.push({ rawTarget, resolved: path.posix.normalize(path.posix.join(path.posix.dirname(rel), cleanTarget)) });
  }
  return { rawTargets, local };
}

test('package.json exposes consistent public repository, homepage and bugs metadata', () => {
  const pkg = JSON.parse(readRepoFile('package.json'));
  assert.deepEqual(pkg.repository, {
    type: 'git',
    url: `git+${PUBLIC_REPO_URL}.git`,
  }, 'repository is an npm-standard git object pointing at the public GitHub repo');
  assert.equal(pkg.homepage, PUBLIC_REPO_URL, 'homepage matches the public GitHub repo URL');
  assert.deepEqual(pkg.bugs, { url: `${PUBLIC_REPO_URL}/issues` }, 'bugs.url points at the GitHub issues page');
});

test('six demo-project screenshots (en and zh-CN) exist as high-resolution compressed PNGs under 500 KB and are exported publicly', () => {
  const exported = PUBLIC_EXPORTED_FILES;
  const shotsDir = path.join(REPO_ROOT, 'docs', 'screenshots');
  const entries = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter(name => name.endsWith('.png')) : [];
  assert.deepEqual([...entries].sort(), ALL_SCREENSHOTS.map(p => path.basename(p)).sort(), 'docs/screenshots contains exactly the 3 English and 3 Chinese PNGs');

  for (const rel of ALL_SCREENSHOTS) {
    const abs = path.join(REPO_ROOT, ...rel.split('/'));
    assert.ok(fs.existsSync(abs), `screenshot exists: ${rel}`);
    const buf = fs.readFileSync(abs);
    assert.ok(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${rel} has a valid PNG signature`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.ok(width >= 1920 && height >= 1000, `${rel} is high resolution (${width}x${height}, expected >=1920x1000)`);
    assert.ok(buf.length <= 500 * 1024, `${rel} is at most 500 KiB (actual ${buf.length} bytes)`);
    assert.ok(exported.has(rel), `${rel} is inside the public export whitelist`);
  }
});

test('both READMEs render language-matched screenshots, attribute mattpocock/skills with the adaptive logo, point clone links at the real GitHub repo and keep SmartScreen guidance', () => {
  for (const [rel, shots] of [['README.md', EN_SCREENSHOTS], ['README.zh-CN.md', ZH_SCREENSHOTS]]) {
    const doc = readRepoFile(rel);
    for (const shot of shots) {
      assert.ok(doc.includes(`](${shot})`), `${rel} embeds screenshot ${shot} via Markdown image syntax`);
    }
    assert.ok(doc.includes('https://github.com/mattpocock/skills'), `${rel} links to mattpocock/skills`);
    assert.ok(doc.includes('skills-repo-dark_2x.png'), `${rel} includes dark-mode mattpocock/skills logo`);
    assert.ok(doc.includes('skill-repo-light_2x.png'), `${rel} includes light-mode mattpocock/skills logo`);
    assert.doesNotMatch(doc, /<your-repo-url>/, `${rel} has no <your-repo-url> placeholder`);
    assert.ok(doc.includes(`git clone ${PUBLIC_REPO_URL}.git`), `${rel} shows a working git clone command for the real repo`);
    assert.ok(doc.includes(`](${PUBLIC_REPO_URL}/releases)`), `${rel} links to the GitHub Releases page`);
    assert.ok(doc.includes('SmartScreen'), `${rel} mentions Windows SmartScreen`);
  }

  const en = readRepoFile('README.md');
  assert.match(en, /More info\s*→\s*Run anyway/, 'README.md explains the More info → Run anyway SmartScreen path');
  assert.doesNotMatch(en, /TODO:\s*Add screenshots/i, 'README.md screenshot TODO comment is replaced by real images');
  assert.doesNotMatch(en, /\.agentic-dev\/index\.md/, 'README.md does not point readers at private .agentic-dev/index.md');

  const zh = readRepoFile('README.zh-CN.md');
  assert.match(zh, /更多信息\s*→\s*仍要运行/, 'README.zh-CN.md explains 更多信息 → 仍要运行 for SmartScreen');
  assert.doesNotMatch(zh, /`\.scratch\/(?:first-release|desktop-edition)\/spec\.md`/, 'README.zh-CN.md does not cite private .scratch spec files as repo documents');
});

test('every local Markdown image and link in both READMEs resolves inside the public export file set', () => {
  const exported = PUBLIC_EXPORTED_FILES;
  for (const rel of ['README.md', 'README.zh-CN.md']) {
    const { rawTargets, local } = localMarkdownTargets(rel);
    assert.ok(rawTargets.length >= 5, `${rel} has local links and images checked`);
    for (const { rawTarget, resolved } of local) {
      assert.ok(exported.has(resolved), `${rel} local target "${rawTarget}" resolves to exported public file ${resolved}`);
    }
  }
});

test('every local Markdown link in all exported docs resolves inside the public export file set', () => {
  const exported = PUBLIC_EXPORTED_FILES;
  const markdown = [...exported].filter(rel => rel.endsWith('.md')).sort();
  assert.ok(markdown.length >= 5, `exported Markdown files are checked (${markdown.length})`);
  for (const rel of markdown) {
    for (const { rawTarget, resolved } of localMarkdownTargets(rel, readExportedFile).local) {
      assert.ok(exported.has(resolved), `${rel} local target "${rawTarget}" resolves to exported public file ${resolved}`);
    }
  }
});

test('exported public files contain no machine-local maintainer paths or private project names', () => {
  const privateMarkers = [
    'D:/LocalDev', 'D:\\LocalDev', 'C:/Users/lujian', 'C:\\Users\\lujian',
    'E:/first-blood', 'E:\\first-blood', 'matt-deck-shot', 'matt-deck-public-test',
    'ArcReactor', 'minion-box', 'MinionBox', 'my-hud',
  ].map(marker => marker.toLowerCase());
  for (const rel of PUBLIC_EXPORTED_FILES) {
    // This guard's own marker list is the one deliberate mention in the public tree.
    if (rel === 'test/github-infra.test.mjs') continue;
    if (!/\.(?:md|mjs|js|cjs|json|ya?ml|txt|bat|html|css|svg)$/i.test(rel)) continue;
    const text = readExportedFile(rel).toLowerCase();
    for (const marker of privateMarkers) {
      assert.equal(text.includes(marker), false, `${rel} contains private marker "${marker}"`);
    }
  }
});

test('exported public root AGENTS.md comes from ruler-compiled public guide, never private root AGENTS.md, and stays lean', () => {
  const exported = PUBLIC_EXPORTED_FILES;
  assert.ok(exported.has('AGENTS.md'), 'public root AGENTS.md is in export manifest');
  assert.equal(exported.has('.agents-ruler/build/AGENTS.md'), false, '.agents-ruler staging path is never exported');

  const exportedAgents = readExportedFile('AGENTS.md');
  const expectedSourceAbs = path.join(REPO_ROOT, ...sourceRelFor('AGENTS.md', REPO_ROOT).split('/'));
  const expectedSourceText = fs.readFileSync(expectedSourceAbs, 'utf8').replace(/\r\n?/g, '\n');
  assert.equal(exportedAgents, expectedSourceText, 'exported AGENTS.md matches its public ruler-compiled source');
  if (sourceRelFor('AGENTS.md', REPO_ROOT) !== 'AGENTS.md') {
    assert.notEqual(exportedAgents, readRepoFile('AGENTS.md'), 'private maintainer root AGENTS.md is never exported');
  }

  assert.ok(exportedAgents.split('\n').length <= 120, 'public AGENTS.md stays concise (<= 120 lines)');
  assert.ok(Buffer.byteLength(exportedAgents, 'utf8') <= 12 * 1024, 'public AGENTS.md stays under 12 KB');
  assert.match(exportedAgents, /^<!-- ruler-fingerprint: [0-9a-f]{8} \|/, 'public AGENTS.md carries ruler compilation fingerprint');

  for (const keyword of [
    'npm ci', 'npm run check', 'npm test', 'npm start', 'npm run desktop', 'npm run dist',
    'scripts.check', 'routes.mjs', 'assets', 'electron-builder.yml', 'files', 'dependencies',
    'public/icons.mjs', 'desktop/actions.mjs', 'desktop/preload.cjs',
    "script-src 'self'", "style-src 'self'", 'CONTRIBUTING.md', 'docs/deployment.md',
  ]) {
    assert.ok(exportedAgents.includes(keyword), `public AGENTS.md mentions ${keyword}`);
  }
  for (const forbidden of ['修改规范须知', 'Maintainer workspace addendum', 'update:local', 'update:auto']) {
    assert.equal(exportedAgents.includes(forbidden), false, `public AGENTS.md must not contain private workflow marker ${forbidden}`);
  }
});

test('public ruler-compiled AGENTS.md build output is fresh from sources-public fragments (never hand-edited or stale)', t => {
  const sourcesDir = path.join(REPO_ROOT, '.agents-ruler', 'sources-public');
  const compiledPath = path.join(REPO_ROOT, '.agents-ruler', 'build', 'AGENTS.md');
  if (!fs.existsSync(sourcesDir) || !fs.existsSync(compiledPath)) {
    t.skip('public ruler fragment sources exist only in the maintainer workspace');
    return;
  }

  // Mirror agents_ruler versioning.py source_fingerprint: sorted *.md relative posix paths + NUL + bytes + NUL.
  const rels = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        rels.push(path.relative(sourcesDir, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(sourcesDir);
  rels.sort();
  assert.ok(rels.length >= 2, `public fragments exist (${rels.join(', ')})`);

  const hash = createHash('sha256');
  for (const rel of rels) {
    hash.update(Buffer.from(rel, 'utf8'));
    hash.update(Buffer.from([0]));
    hash.update(fs.readFileSync(path.join(sourcesDir, ...rel.split('/'))));
    hash.update(Buffer.from([0]));
  }
  const expectedFp = hash.digest('hex').slice(0, 8);

  const compiledText = fs.readFileSync(compiledPath, 'utf8');
  const fpMatch = compiledText.match(/^<!-- ruler-fingerprint: ([0-9a-f]{8}) \|/);
  assert.ok(fpMatch, 'compiled public AGENTS.md has ruler-fingerprint header');
  assert.equal(
    fpMatch[1],
    expectedFp,
    'compiled public AGENTS.md fingerprint matches sources-public; run ruler.bat apply --yes after editing public fragments',
  );
  // Exported root AGENTS.md must be byte-identical to this fresh ruler compilation output.
  const previewAgents = fs.readFileSync(path.join(EXPORT_PREVIEW_DIR, 'AGENTS.md'), 'utf8');
  assert.equal(previewAgents, compiledText, 'exported AGENTS.md is byte-identical to compiled public build output');
});

test('bilingual public deployment guides cover prebuilt install and source deployment without maintainer-local details', () => {
  const en = readExportedFile('docs/deployment.md');
  const zh = readExportedFile('docs/deployment.zh-CN.md');
  assert.ok(PUBLIC_EXPORTED_FILES.has('docs/deployment.md'), 'deployment.md is exported');
  assert.ok(PUBLIC_EXPORTED_FILES.has('docs/deployment.zh-CN.md'), 'deployment.zh-CN.md is exported');

  assert.ok(en.includes('](deployment.zh-CN.md)'), 'English deployment guide links to Chinese version');
  assert.ok(zh.includes('](deployment.md)'), 'Chinese deployment guide links to English version');

  for (const [label, doc] of [['en', en], ['zh-CN', zh]]) {
    for (const keyword of [
      'npm ci', 'npm start', 'npm run desktop', 'npm run dist',
      'MATT_DECK_PORT', '4317', '127.0.0.1', 'MATT_DECK_DATA_DIR', 'MATT_DECK_DEFAULT_PROJECTS', 'MATT_DECK_INCLUDE_SEED',
      'SmartScreen', 'Gatekeeper', 'AppImage', '.deb', '.dmg',
      'MattDeck.Setup.', 'matt-deck_', 'Application Support/matt-deck',
    ]) {
      assert.ok(doc.includes(keyword), `${label} deployment guide includes ${keyword}`);
    }
    assert.ok(doc.includes('%APPDATA%\\matt-deck') || doc.includes('%APPDATA%/matt-deck'), `${label} deployment guide states Windows data dir`);
    assert.doesNotMatch(doc, /update:local|update:auto/, `${label} deployment guide omits maintainer-local update scripts`);
  }

  const contributing = readRepoFile('CONTRIBUTING.md');
  assert.ok(contributing.includes('release.yml') && contributing.includes('Draft Release'), 'CONTRIBUTING.md documents Draft Release workflow');
  assert.ok(contributing.includes('sources-public') && contributing.includes('AGENTS.md'), 'CONTRIBUTING.md documents ruler-compiled public AGENTS.md source');
});
