// DC-level repro: the real per-tool-call gate.
// server.ts CallTool handler awaits usageTracker.trackSuccess(name) before
// returning ANY tool's result. trackSuccess used to await a config save
// (fs.writeFile on the libuv threadpool). If stalled cloud-path reads hold all
// threadpool threads, that awaited write never resolves -> even list_processes
// (pure memory) never returns.
//
// Run: UV_THREADPOOL_SIZE=4 BLOCKERS=4 node test/repro/run-repro.js test-dc-tracking-gate.js
// Exit code: 1 if trackSuccess is still gated behind the starved threadpool.
import fs from 'fs/promises';
import { configManager } from '../../dist/config-manager.js';
import { usageTracker } from '../../dist/utils/usageTracker.js';
import { exitProcess } from '../../dist/utils/exit-process.js';
import { createStalledReadTargets } from '../helpers/stalled-read.js';

const T0 = Date.now();
const log = (m) => console.log(`[${Date.now() - T0}ms] ${m}`);
const BLOCKERS = Number(process.env.BLOCKERS || process.env.UV_THREADPOOL_SIZE || 4);
// A gated trackSuccess never resolves, an ungated one takes milliseconds: a
// long guard costs a passing run nothing and holds up on a loaded machine
const GUARD_MS = 30_000;
// Time for the stalled reads to reach their blocking call and hold their
// threads; on a loaded machine 200ms could fire first and let the save through
const HEAD_START_MS = 1000;
const stalled = await createStalledReadTargets(BLOCKERS, 'dc-gate');

// Warm the config so init()'s own disk read is already done and cached.
await configManager.getConfig();
log(`config warmed; pool=${process.env.UV_THREADPOOL_SIZE || 4}, blockers=${BLOCKERS}`);

// Simulate DC read_file/edit_block calls stuck on a stalled cloud mount:
// each holds a threadpool thread until the (never-arriving) read returns.
const reads = stalled.paths.map((target, i) => fs.readFile(target).catch((e) => {
  log(`stalled read ${i} errored: ${e.code}`);
  throw e;
}));
// Attach rejection handlers immediately; inspect the outcomes after teardown.
const drained = Promise.allSettled(reads);

// Now the exact thing the dispatcher awaits for EVERY successful tool call,
// including list_processes:
setTimeout(async () => {
  log(`calling usageTracker.trackSuccess('list_processes') ...`);
  const t = Date.now();
  let blocked = false;
  const guard = setTimeout(() => {
    blocked = true;
    log(`trackSuccess STILL BLOCKED after ${GUARD_MS}ms -> list_processes would hang here. GATE REPRODUCED.`);
    stalled.close();
    exitProcess(1);
  }, GUARD_MS);
  await usageTracker.trackSuccess('list_processes');
  if (blocked) return; // the guard closed the pipe, which is what let the call finish
  clearTimeout(guard);
  log(`trackSuccess completed in ${Date.now() - t}ms (NOT gated)`);
  stalled.close();
  const outcomes = await drained;
  const failed = outcomes.filter(x => x.status === 'rejected');
  log(`released ${outcomes.length - failed.length}/${outcomes.length} stalled reads`);
  exitProcess(failed.length ? 1 : 0);
}, HEAD_START_MS);
