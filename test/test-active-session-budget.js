import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { TerminalManager, MAX_ACTIVE_OUTPUT_CHARS, MAX_ACTIVE_OUTPUT_LINES } from '../dist/terminal-manager.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const manager = new TerminalManager();
  const pids = [];
  async function startAndDrain(code, minimumChars) {
    const result = await manager.executeCommand(`node -e "${code}"`, 500);
    assert(result.pid > 0);
    pids.push(result.pid);
    const deadline = Date.now() + 10000;
    while (true) {
      const session = manager.sessions.get(result.pid);
      assert(session, 'expected running session');
      if (session.bufferedChars + session.evictedChars >= minimumChars) return session;
      assert(Date.now() < deadline, 'output did not arrive');
      await delay(25);
    }
  }
  function checkBudget() {
    const sessions = [...manager.sessions.values()];
    assert(sessions.reduce((n, s) => n + s.bufferedChars, 0) <= MAX_ACTIVE_OUTPUT_CHARS);
    assert(sessions.reduce((n, s) => n + s.outputLines.length, 0) <= MAX_ACTIVE_OUTPUT_LINES);
    return sessions;
  }
  try {
    for (let i = 0; i < 3; i++) {
      await startAndDrain("process.stdout.write(('x'.repeat(1023)+'\\n').repeat(36*1024),()=>setInterval(()=>{},1000))", 36 * 1024 * 1024);
    }
    assert(checkBudget().some(s => s.evictedLines > 0));
    await startAndDrain("process.stdout.write('x\\n'.repeat(950000),()=>setInterval(()=>{},1000))", 1900000);
    assert(checkBudget().every(s => s.outputLines.length > 0));
    console.log('✓ active sessions share character and line budgets; live sessions retain output');
  } finally {
    assert.equal(await manager.shutdown(), true);
  }
}
runIfMain(import.meta.url, runTests);
