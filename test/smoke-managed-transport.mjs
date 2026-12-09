import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const home=await fs.mkdtemp(path.join(os.tmpdir(),'dcm-mcp-reliability-'));
const env={...process.env,HOME:home,USERPROFILE:home,DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1',DC_UNRESTRICTED_MODE:'0'};
const transport=new StdioClientTransport({command:process.execPath,args:['--import',new URL('../dist/runtime/tunnel-worker-env.js',import.meta.url).href,fileURLToPath(new URL('../dist/index.js',import.meta.url)),'--offline-startup','--managed-shutdown'],env,stderr:'pipe'});
const client=new Client({name:'transport-regression-fixture',version:'1.0.0'});
try {
  await client.connect(transport);
  const inventory=await client.listTools();
  assert.equal(inventory.tools.length,25);
  const result=await client.callTool({name:'start_process',arguments:{command:"node -e \"process.stdout.write('x'.repeat(400000)+String.fromCharCode(10)+'y'.repeat(50000))\"",timeout_ms:10000}});
  assert(!result.isError,JSON.stringify(result).slice(0,500));
  const pid=result.structuredContent?.pid ?? Number(result.content[0].text.match(/PID (\d+)/)?.[1]);
  assert(pid>0,JSON.stringify(result).slice(0,500));
  let count=0, pages=0;
  for(let i=0;i<20;i++){
    const page=await client.callTool({name:'read_process_output',arguments:{pid,offset:0,length:10000,timeout_ms:1000}});
    assert(!page.isError,JSON.stringify(page).slice(0,300));
    assert(Buffer.byteLength(JSON.stringify(page))<=1048576);
    const text=page.content.filter(x=>x.type==='text').map(x=>x.text).join('\n');
    const data=text.match(/[xy]{10,}/g)||[];
    count+=data.reduce((n,s)=>n+s.length,0);
    pages++;
    if(text.includes('Process completed')&&!/\d+ remaining/.test(text))break;
  }
  assert.equal(count,450000);
  const huge=path.join(home,'large.txt');
  await fs.writeFile(huge,'X'.repeat(2*1024*1024));
  const read=await client.callTool({name:'read_file',arguments:{path:huge,length:1}});
  assert.equal(read.isError,true);
  assert(JSON.stringify(read).includes('managed transport byte budget'));
  console.log(JSON.stringify({tools:inventory.tools.length,terminalPages:pages,retainedCharacters:count,oversizedFileResponseRejected:true,protocol:'stdio',passed:true}));
} finally {
  await client.close();
}
