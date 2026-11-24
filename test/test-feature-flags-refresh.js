import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { featureFlagManager as manager } from '../dist/utils/feature-flags.js';
import { runIfMain } from './helpers/run-if-main.js';
import { isTestHome } from './helpers/test-env.js';

export default async function runTests() {
  assert(isTestHome(), 'Run with test/run-all-tests.js to isolate the flag cache');
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let signal;
  let finishBody;
  try {
    globalThis.fetch = async (_url, options) => {
      calls++;
      signal = options.signal;
      return { ok: true, json: async () => ({ flags: { enabled: true } }) };
    };
    await manager.initialize({ offline: true });
    await manager.waitForFreshFlags();
    assert.equal(calls, 0, 'offline initialization must not fetch flags');

    assert.deepEqual(await Promise.all([manager.refresh(), manager.refresh(), manager.refresh()]), [true, true, true]);
    assert.equal(calls, 1, 'concurrent refreshes must share a request');
    assert.equal(manager.get('enabled'), true);
    assert.equal(manager.get('constructor', 'fallback'), 'fallback');

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ flags: ['malformed'] }) });
    assert.equal(await manager.refresh(), false, 'invalid flag response is a failed refresh');
    assert.equal(manager.get('enabled'), true, 'last known valid flags remain in effect');

    globalThis.fetch = async (_url, options) => {
      signal = options.signal;
      return {
        ok: true,
        json: () => new Promise(resolve => { finishBody = resolve; })
      };
    };
    const start = performance.now();
    assert.equal(await manager.refresh(), false, 'a stalled JSON body must time out');
    assert(performance.now() - start < 10_000, 'timeout must include the response body');
    assert(signal.aborted, 'timed-out request must be aborted');
    finishBody({ flags: { enabled: false } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.get('enabled'), true, 'a late body must not overwrite the cache');
    console.log('✓ offline startup, refresh coalescing, malformed flags, body timeout and late response isolation');
    return true;
  } finally {
    manager.destroy();
    globalThis.fetch = originalFetch;
  }
}

runIfMain(import.meta.url, runTests);
