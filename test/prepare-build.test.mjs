import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareBuild } from '../scripts/prepare-build.mjs';

function makeBuildRoot(t, { withLocalConfig = false, withStaleSeed = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matt-deck-prepare-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '9.9.9-test' }), 'utf8');
  if (withLocalConfig) {
    fs.writeFileSync(path.join(root, 'deck.local.json'), JSON.stringify({ projects: [{ id: 'local-1' }] }), 'utf8');
  }
  if (withStaleSeed) {
    fs.mkdirSync(path.join(root, 'build'), { recursive: true });
    fs.writeFileSync(path.join(root, 'build', 'seed-deck.json'), '{"stale":true}', 'utf8');
  }
  return root;
}

test('prepareBuild skips the seed by default and clears stale seed files', t => {
  const root = makeBuildRoot(t, { withLocalConfig: true, withStaleSeed: true });
  const result = prepareBuild(root, {});
  assert.equal(fs.existsSync(result.seedTarget), false, 'the local deck config must not leak into build artifacts by default');
  assert.equal(result.seedIncluded, false);
  const buildInfo = JSON.parse(fs.readFileSync(result.buildInfoTarget, 'utf8'));
  assert.equal(buildInfo.version, '9.9.9-test');
  assert.match(buildInfo.builtAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test('prepareBuild writes the seed only when MATT_DECK_INCLUDE_SEED=1 and deck.local.json exists', t => {
  const root = makeBuildRoot(t, { withLocalConfig: true });
  const result = prepareBuild(root, { MATT_DECK_INCLUDE_SEED: '1' });
  assert.equal(result.seedIncluded, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.seedTarget, 'utf8')), { projects: [{ id: 'local-1' }] });
});

test('prepareBuild keeps ignoring the seed for other env values or a missing deck.local.json', t => {
  const root = makeBuildRoot(t, { withLocalConfig: true });
  assert.equal(prepareBuild(root, { MATT_DECK_INCLUDE_SEED: '0' }).seedIncluded, false);
  assert.equal(fs.existsSync(path.join(root, 'build', 'seed-deck.json')), false);

  const emptyRoot = makeBuildRoot(t);
  assert.equal(prepareBuild(emptyRoot, { MATT_DECK_INCLUDE_SEED: '1' }).seedIncluded, false, 'opting in without a local config writes nothing');
});
