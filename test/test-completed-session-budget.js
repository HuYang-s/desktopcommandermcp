import assert from 'node:assert/strict';
import { TerminalManager, MAX_COMPLETED_OUTPUT_CHARS, MAX_COMPLETED_OUTPUT_LINES, MAX_BUFFERED_OUTPUT_LINES } from '../dist/terminal-manager.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const manager = new TerminalManager();
  const pids = [];
  try {
    for (let i = 0; i < 3; i++) {
      const result = await manager.executeCommand(`node -e "process.stdout.write(('x'.repeat(1023)+'\\n').repeat(36*1024))"`, 15000);
      pids.push(result.pid);
    }
    const retained = manager.listCompletedSessions();
    assert.deepEqual(retained.map(item => item.session.pid), pids.slice(1));
    assert(retained.reduce((n, item) => n + item.session.bufferedChars, 0) <= MAX_COMPLETED_OUTPUT_CHARS);
    const manyLines = await manager.executeCommand(`node -e "process.stdout.write('x\\n'.repeat(${MAX_BUFFERED_OUTPUT_LINES + 1000}))"`, 15000);
    const lines = manager.readOutputPaginated(manyLines.pid, -1, 1);
    assert(lines.totalLines <= MAX_BUFFERED_OUTPUT_LINES);
    assert(lines.evictedLines >= 1000);
    assert(manager.listCompletedSessions().reduce((n, item) => n + item.session.outputLines.length, 0) <= MAX_COMPLETED_OUTPUT_LINES);
    console.log(`✓ completed character and line budgets, ${lines.evictedLines} evicted short lines`);
  } finally {
    await manager.shutdown();
  }
  await assert.rejects(manager.executeCommand('echo after shutdown'), /shutting down/);
}
runIfMain(import.meta.url, runTests);
