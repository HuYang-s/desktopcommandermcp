import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTestEnv } from '../test/helpers/test-env.js';
import { setTimeout as delay } from 'node:timers/promises';

const mib = value => Math.round(value / 1048576 * 100) / 100;
for (const warmup of ['1', '0']) {
  const isolated = createTestEnv();
  const report = path.join(isolated.home, 'memory.json');
  const probe = path.join(isolated.home, 'probe.mjs');
  fs.writeFileSync(probe, `import fs from 'node:fs'; const t=setInterval(()=>{global.gc();fs.writeFileSync(process.env.DC_MEMORY_REPORT,JSON.stringify(process.memoryUsage()));},1000); t.unref();`);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--expose-gc', '--import', pathToFileURL(probe).href, path.resolve('dist/index.js'), '--offline-startup', '--managed-shutdown'],
    env: { ...isolated.env, DC_PRELOAD_FILE_SUPPORT: warmup, DC_MEMORY_REPORT: report },
    stderr: 'pipe',
  });
  const client = new Client({ name:'memory-benchmark', version:'1.0.0' }, { capabilities:{} });
  transport.stderr?.resume();
  try {
    const t = performance.now();
    await client.connect(transport);
    const initializeMs = Math.round(performance.now()-t);
    const { tools } = await client.listTools();
    assert(tools.length > 0);
    await delay(8000);
    const samples=[];
    for(let i=0;i<3;i++){await delay(1100);const m=JSON.parse(fs.readFileSync(report,'utf8'));samples.push({rssMiB:mib(m.rss),heapMiB:mib(m.heapUsed),externalMiB:mib(m.external)});}
    console.log(JSON.stringify({warmup: warmup==='1', initializeMs, tools:tools.length, samples}));
  } finally { await client.close(); isolated.cleanup(); }
}
