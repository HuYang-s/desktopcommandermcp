import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

if (!global.gc) throw new Error('Run with node --expose-gc');
const modulePath = resolve(process.argv[2] ?? 'dist/terminal-manager.js');
const { TerminalManager, MAX_BUFFERED_OUTPUT_CHARS } = await import(pathToFileURL(modulePath));
const manager = new TerminalManager();
const mb = n => Math.round(n / 1048576 * 100) / 100;
const sample = () => {
  global.gc();
  const m = process.memoryUsage();
  return { rssMiB: mb(m.rss), heapMiB: mb(m.heapUsed), externalMiB: mb(m.external) };
};
const before = sample();
try {
  const size = 36 * 1048576;
  for (let i = 0; i < 3; i++) {
    const { pid } = await manager.executeCommand('node -e "process.stdout.write((\'x\'.repeat(1023)+\'\\\\n\').repeat(36*1024),()=>setInterval(()=>{},1000))"', 500);
    const deadline = Date.now() + 20000;
    while (true) {
      const session = manager.sessions.get(pid);
      assert(session, 'benchmark child exited unexpectedly');
      if (session.bufferedChars + session.evictedChars >= size) break;
      assert(Date.now() < deadline, 'benchmark output timed out');
      await delay(25);
    }
  }
  const after = sample();
  console.log(JSON.stringify({ perSessionCapMiChars: mb(MAX_BUFFERED_OUTPUT_CHARS), sessions: manager.sessions.size, retainedMiChars: mb([...manager.sessions.values()].reduce((n,s)=>n+s.bufferedChars,0)), before, after, heapGrowthMiB: Math.round((after.heapMiB-before.heapMiB)*100)/100, rssGrowthMiB: Math.round((after.rssMiB-before.rssMiB)*100)/100 }));
} finally {
  assert.equal(await manager.shutdown(), true);
}
