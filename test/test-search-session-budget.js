import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SearchManager, MAX_ACTIVE_SEARCH_SESSIONS, MAX_CACHED_SEARCH_SESSIONS, MAX_SEARCH_RESULT_BYTES, MAX_CACHED_SEARCH_BYTES } from '../dist/search-manager.js';
import { createTempDir } from './helpers/test-env.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const dir = createTempDir('dc-search-budget-');
  const options = { rootPath: dir, pattern: 'needle', searchType: 'content' };
  await fs.writeFile(path.join(dir, 'fixture.txt'), 'needle\n');
  const manager = new SearchManager();
  try {
    const completed = [];
    for (let i = 0; i < MAX_CACHED_SEARCH_SESSIONS + 2; i++) {
      const { sessionId } = await manager.startSearch(options);
      await manager.waitForCompletion(sessionId);
      completed.push(sessionId);
    }
    assert.equal(manager.listSearchSessions().length, MAX_CACHED_SEARCH_SESSIONS);
    assert.deepEqual(manager.listSearchSessions().map(s => s.id), completed.slice(2));
    console.log('✓ completed search cache retains the most recently read sessions within its cap');
    {
      const big = path.join(dir, 'many.txt');
      await fs.writeFile(big, ('needle' + 'x'.repeat(100) + '\n').repeat(25000));
      const started = await manager.startSearch({ ...options, rootPath: big, contextLines: 0 });
      await manager.waitForCompletion(started.sessionId);
      const state = manager.readSearchResults(started.sessionId, 0, 10);
      assert.equal(state.outcome, 'memory_limit');
      assert(state.totalMatches > 0 && state.totalMatches < 25000);
      assert(manager.sessions.get(started.sessionId).resultBytes <= MAX_SEARCH_RESULT_BYTES);
      assert([...manager.sessions.values()].reduce((sum,s) => sum+s.resultBytes,0) <= MAX_CACHED_SEARCH_BYTES);
      await fs.rm(big);
      console.log('✓ unbounded searches stop explicitly at the result memory budget and retained rows remain readable');
    }
    {
      // Keep searches active deterministically on every OS with a real child.
      // Completed-cache checks above still use the installed ripgrep binary.
      manager.spawnRipgrep = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true });
      const original = manager.whenStarted.bind(manager);
      const children = [];
      manager.whenStarted = async proc => {
        await original(proc);
        children.push(proc);
      };
      try {
        const active = await Promise.all(Array.from({ length: MAX_ACTIVE_SEARCH_SESSIONS }, () => manager.startSearch(options)));
        assert.equal(active.length, MAX_ACTIVE_SEARCH_SESSIONS);
        assert.equal(manager.getActiveSessionCount(), MAX_ACTIVE_SEARCH_SESSIONS);
        await assert.rejects(manager.startSearch(options), /session limit/);
        assert(manager.listSearchSessions().length <= MAX_CACHED_SEARCH_SESSIONS);
        assert.equal(await manager.shutdown(), true);
        assert(children.every(proc => proc.exitCode !== null || proc.signalCode !== null));
        console.log('✓ active search cap rejects excess work and all managed search subprocesses terminate');
      } finally {
        for (const proc of children) if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }
    }
  } finally {
    await manager.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
runIfMain(import.meta.url, runTests);
