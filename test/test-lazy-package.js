import assert from 'node:assert/strict';
import { LazyPackage } from '../dist/utils/lazy-package.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  let successfulLoads = 0;
  const ready = new LazyPackage('ready', 'test support', () => ++successfulLoads);
  await Promise.all([ready.preload(), ready.preload()]);
  await ready.preload();
  assert.equal(successfulLoads, 1);
  assert.equal(ready.loaded, true);

  let retryLoads = 0;
  const retry = new LazyPackage('retry', 'test support', () => {
    if (++retryLoads === 1) throw new Error('temporary failure');
  });
  await retry.preload();
  assert.equal(retry.loaded, false);
  await retry.preload();
  assert.equal(retry.loaded, true);
  assert.equal(retry.error, undefined);

  let permanentLoads = 0;
  const restart = new LazyPackage('restart', 'test support', async () => {
    permanentLoads++;
    throw new Error('permanent failure');
  }, true);
  await restart.preload();
  await restart.preload();
  assert.equal(restart.needsRestart, true);
  assert.equal(permanentLoads, 1);
  console.log('✓ preloads are deduplicated, retryable failures recover, restart-only failures stay stopped');
  return true;
}

runIfMain(import.meta.url, runTests);
