import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SearchManager } from '../dist/search-manager.js';
import { createTempDir } from './helpers/test-env.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const dir = createTempDir('dc-search-shutdown-');
  const options = { rootPath: dir, pattern: 'needle', searchType: 'content' };
  await fs.writeFile(path.join(dir, 'fixture.txt'), 'needle\n');
  try {
    for (const duringStartup of [false, true]) {
      const manager = new SearchManager();
      // A real long-lived subprocess exercises the same registration and cleanup
      // paths on Windows and POSIX without using SIGSTOP.
      manager.spawnRipgrep = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true });
      const original = manager.whenStarted.bind(manager);
      let child;
      let ready;
      let release;
      const started = new Promise(resolve => { ready = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      manager.whenStarted = async proc => {
        await original(proc);
        child = proc;
        ready();
        if (duringStartup) await gate;
      };
      const search = manager.startSearch(options);
      const result = search.then(value => ({ value }), error => ({ error }));
      try {
        await started;
        if (!duringStartup) assert.equal((await result).value.isComplete, false);
        const stopping = manager.shutdown();
        release();
        assert.equal(await stopping, true);
        assert(child.exitCode !== null || child.signalCode !== null);
        if (duringStartup) assert.match((await result).error.message, /shutting down/);
        assert.deepEqual(manager.listSearchSessions(), []);
        await assert.rejects(manager.startSearch(options), /shutting down/);
        console.log('✓ search shutdown ' + (duringStartup ? 'during spawn registration' : 'with active subprocess'));
      } finally {
        release();
        if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await result;
        manager.dispose();
      }
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
runIfMain(import.meta.url, runTests);
