import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Local-time stamp like `2026-12-07 15:40`, used to tell rebuilds apart. */
function formatBuiltAt(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Writes build/build-info.json and manages build/seed-deck.json, the optional packaged copy of
 * the local deck.local.json. The seed is opt-in via MATT_DECK_INCLUDE_SEED=1 so public
 * artifacts never carry local project paths; any stale seed file is removed on every run.
 */
export function prepareBuild(root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), env = process.env) {
  const source = path.join(root, 'deck.local.json');
  const target = path.join(root, 'build', 'seed-deck.json');
  const buildInfoTarget = path.join(root, 'build', 'build-info.json');

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.mkdirSync(path.dirname(buildInfoTarget), { recursive: true });
  fs.writeFileSync(buildInfoTarget, JSON.stringify({ version: pkg.version, builtAt: formatBuiltAt() }, null, 2) + '\n', 'utf8');
  console.log('build info written: ' + buildInfoTarget);

  if (env.MATT_DECK_INCLUDE_SEED === '1' && fs.existsSync(source)) {
    fs.copyFileSync(source, target);
    console.log('seed written: ' + target);
  } else {
    fs.rmSync(target, { force: true });
    console.log('seed skipped (opt in with MATT_DECK_INCLUDE_SEED=1 plus a deck.local.json)');
  }
  return { buildInfoTarget, seedTarget: target, seedIncluded: fs.existsSync(target) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  prepareBuild();
}
