import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.MATT_DECK_PORT || 4317);
const host = '127.0.0.1';
const url = `http://${host}:${port}`;

async function probe() {
  try {
    const response = await fetch(`${url}/`, { signal: AbortSignal.timeout(1500) });
    const html = await response.text();
    if (response.ok && html.includes('<title>Matt 工作台</title>')) return 'running';
    return 'occupied';
  } catch {
    return 'stopped';
  }
}

const initial = await probe();
if (initial === 'running') {
  console.log(`Matt Deck is already running at ${url}`);
  process.exit(0);
}
if (initial === 'occupied') {
  console.error(`Port ${port} on ${host} is already in use by another service.`);
  process.exit(2);
}

const logFile = path.join(os.tmpdir(), `matt-deck-${port}.log`);
const logFd = fs.openSync(logFile, 'a');
let exited = false;
let exitCode = null;

try {
  const child = spawn(process.execPath, [path.join(appRoot, 'server.mjs')], {
    cwd: appRoot,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.once('exit', code => {
    exited = true;
    exitCode = code;
  });
  child.unref();
} finally {
  fs.closeSync(logFd);
}

const deadline = Date.now() + 10000;
while (Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, 150));
  const status = await probe();
  if (status === 'running') {
    console.log(`Matt Deck started at ${url}`);
    process.exit(0);
  }
  if (status === 'occupied') {
    console.error(`Port ${port} on ${host} is already in use by another service.`);
    process.exit(2);
  }
  if (exited) {
    console.error(`Matt Deck exited early (code ${exitCode}). Check log: ${logFile}`);
    process.exit(1);
  }
}

console.error(`Timed out waiting for Matt Deck on ${url}. Check log: ${logFile}`);
process.exit(1);
