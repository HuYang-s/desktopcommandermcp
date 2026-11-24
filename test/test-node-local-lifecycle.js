import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startProcess, interactWithProcess, forceTerminate, MAX_VIRTUAL_NODE_SESSIONS, MAX_CONCURRENT_NODE_EXECUTIONS } from '../dist/tools/improved-process-tools.js';
import { waitForProcessExit } from './helpers/wait-for-process-exit.js';
import { createTempDir } from './helpers/test-env.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const dir = createTempDir('dc-node-lifecycle-');
  const pids = [];
  const tasks = [];
  const started = [];
  try {
    for (let i = 0; i < MAX_VIRTUAL_NODE_SESSIONS; i++) {
      const result = await startProcess({ command: 'node:local', timeout_ms: 15000 });
      assert(!result.isError);
      pids.push(result.structuredContent.pid);
    }
    const rejected = await startProcess({ command: 'node:local', timeout_ms: 15000 });
    assert(rejected.isError);
    assert.match(rejected.content[0].text, /session limit/);
    for (let i = 0; i < MAX_CONCURRENT_NODE_EXECUTIONS; i++) {
      const marker = path.join(dir, String(i));
      tasks.push(interactWithProcess({ pid: pids[i], input: 'import fs from "node:fs"; fs.writeFileSync(' + JSON.stringify(marker) + ',String(process.pid)); setInterval(()=>{},1000);' }));
    }
    const deadline = Date.now() + 8000;
    for (let i = 0; i < MAX_CONCURRENT_NODE_EXECUTIONS; i++) {
      const marker = path.join(dir, String(i));
      while (true) {
        const pid = Number(await fs.readFile(marker, 'utf8').catch(() => ''));
        if (pid > 0) { started.push(pid); break; }
        assert(Date.now() < deadline, 'script did not start');
        await delay(20);
      }
    }
    const limited = await interactWithProcess({ pid: pids[MAX_CONCURRENT_NODE_EXECUTIONS], input: 'console.log("overflow")' });
    assert(limited.isError);
    assert.match(limited.content[0].text, /execution limit/);
    const terminated = await forceTerminate({ pid: pids[0] });
    assert(!terminated.isError);
    await waitForProcessExit(started[0]);
    assert((await tasks[0]).isError);
    const recovered = await interactWithProcess({ pid: pids[MAX_CONCURRENT_NODE_EXECUTIONS], input: 'console.log("recovered")' });
    assert.equal(recovered.content[0].text, 'recovered\n');
    console.log('✓ virtual session limit, script concurrency limit, force termination, capacity recovery');
  } finally {
    await Promise.allSettled(pids.map(pid => forceTerminate({ pid })));
    await Promise.allSettled(tasks);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
runIfMain(import.meta.url, runTests);
