import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runIfMain } from './helpers/run-if-main.js';

const TEST_FILE = fileURLToPath(import.meta.url);
const PAYLOAD = 'x'.repeat(1024 * 1024);
const WRITES = 20;
// Windows may briefly lock a file while the reader has it open. Keep the
// 20 large writes and zero-malformed-snapshot assertion, but avoid busy-loop
// starvation and give the native filesystem a bounded platform budget.
const TIMEOUT_MS = process.platform === 'win32' ? 90_000 : 10_000;

async function writer() {
  const { configManager } = await import('../dist/config-manager.js');
  await configManager.getConfig();
  for (let i = 0; i < WRITES; i++) {
    await configManager.setValue('__atomicPayload', `${i}:${PAYLOAD}`);
    process.send?.({ type: 'progress', writes: i + 1 });
  }
  process.send?.({ type: 'done' });
}

async function parent() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dc-atomic-'));
  const configPath = path.join(home, '.claude-server-commander', 'config.json');
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ telemetryEnabled: false, welcomeOnboardingEligible: false, pendingWelcomeOnboarding: false }));
  const child = fork(TEST_FILE, [], { env: { ...process.env, HOME: home, USERPROFILE: home, DC_ATOMIC_WORKER: '1' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  let done = false, parseFailures = 0, reads = 0, writes = 0;
  let childExit = null;
  child.on('exit', (code, signal) => { childExit = { code, signal }; });
  const started = Date.now();
  child.on('message', (m) => { if (m.type === 'done') done = true; else if (m.type === 'progress') writes = m.writes; });
  const deadline = Date.now() + TIMEOUT_MS;
  try {
    while (!done && !childExit && Date.now() < deadline) {
      try { JSON.parse(readFileSync(configPath, 'utf8')); } catch { parseFailures++; }
      reads++;
      await new Promise((resolve) => process.platform === 'win32' ? setTimeout(resolve, 5) : setImmediate(resolve));
    }
    const completionMessage = childExit
      ? 'writer exited before completion (code=' + childExit.code + ', signal=' + childExit.signal
        + ', ' + writes + '/' + WRITES + ' writes, ' + reads + ' reads, ' + (Date.now() - started) + ' ms)'
      : 'writer should finish (' + writes + '/' + WRITES + ' writes, ' + reads + ' reads, ' + (Date.now() - started) + ' ms)';
    assert.equal(done, true, completionMessage);
    assert.equal(writes, WRITES, 'every write must finish');
    assert.ok(reads >= WRITES, 'reader must observe concurrent snapshots');
    assert.equal(parseFailures, 0, `reader observed ${parseFailures} malformed config snapshots across ${reads} reads`);
    console.log(`✓ ${reads} concurrent config reads saw only complete JSON during ${WRITES} large writes (${Date.now() - started} ms)`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

if (process.env.DC_ATOMIC_WORKER === '1') await writer(); else await runIfMain(import.meta.url, parent);
