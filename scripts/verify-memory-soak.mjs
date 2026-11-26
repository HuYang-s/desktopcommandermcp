import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTestEnv } from '../test/helpers/test-env.js';
import { answerText, readSearchAnswer } from '../test/helpers/mcp-client.js';
import { callToolOnceLoaded } from '../test/helpers/heavy-packages.js';
import { matchesToolInventory } from '../deploy/desktop-commander-tool-inventory.mjs';
const [output, durationArg='60000', intervalArg='1000'] = process.argv.slice(2);
assert(output,'output JSONL path required');
const duration=Number(durationArg), interval=Number(intervalArg);
assert(Number.isSafeInteger(duration)&&duration>=1000&&duration<=86400000);
assert(Number.isSafeInteger(interval)&&interval>=100&&interval<=60000);
const isolated=createTestEnv();
const file=path.join(isolated.home,'soak-marker.txt');
const probe=path.join(isolated.home,'memory-probe.mjs');
const memoryFile=path.join(isolated.home,'memory.json');
const resultPath=path.resolve(output);
fs.writeFileSync(resultPath,'',{flag:'wx'});
const log=(data)=>{const line=JSON.stringify({time:new Date().toISOString(),...data});fs.appendFileSync(resultPath,line+'\n');console.log(line);};
fs.writeFileSync(probe,`import fs from 'node:fs';setInterval(()=>{try{fs.writeFileSync(process.env.DC_SOAK_MEMORY,JSON.stringify(process.memoryUsage()));}catch{}},500).unref();`);
const transport=new StdioClientTransport({command:process.execPath,args:['--import',pathToFileURL(probe).href,path.resolve('dist/index.js'),'--offline-startup','--managed-shutdown'],env:{...isolated.env,DC_PRELOAD_FILE_SUPPORT:'0',DC_SOAK_MEMORY:memoryFile},stderr:'pipe'});
transport.stderr?.resume();
const client=new Client({name:'memory-soak',version:'1.0.0'});
const call=async(name,args)=>{const r=await callToolOnceLoaded(client,{name,arguments:args},{requestOptions:{timeout:15000}});assert(!r.isError,name+': '+answerText(r));return r};
const memory=async()=>{for(let i=0;i<20;i++){try{const m=JSON.parse(fs.readFileSync(memoryFile,'utf8'));return Object.fromEntries(['rss','heapUsed','external'].map(k=>[k,Math.round(m[k]/1048576*100)/100]));}catch{await delay(100)}}throw Error('memory sample unavailable')};
let cycles=0,peak=0,first=null,last=null;
try{
 await client.connect(transport,{timeout:15000});
 assert(matchesToolInventory((await client.listTools()).tools.map(x=>x.name)));
 const xlsx=path.join(isolated.home,'soak.xlsx'),docx=path.join(isolated.home,'soak.docx');
 await call('write_file',{path:xlsx,content:JSON.stringify([['soak','value'],['marker','ok']])});
 assert.match(answerText(await call('read_file',{path:xlsx})),/marker/);
 await call('write_file',{path:docx,content:'Soak document marker'});
 assert.match(answerText(await call('read_file',{path:docx})),/Soak document marker/);
 assert(answerText(await call('read_file',{path:path.resolve('test/samples/01_sample_simple.pdf')})).length>0);
 await delay(1500);
 first=await memory(); peak=first.rss;
 const start=Date.now();
 log({phase:'start',durationMs:duration,intervalMs:interval,inventory:25,memoryMiB:first});
 do{
   const marker='DC_SOAK_'+cycles;
   await call('write_file',{path:file,mode:'rewrite',content:marker+'\n'});
   assert.match(answerText(await call('read_file',{path:file})),new RegExp(marker));
   // start_process may return before the command exits (especially on a
   // busy Windows host). Require both its actual output and clean exit.
   const started=await call('start_process',{command:'echo DC_SOAK_PROCESS_OK',timeout_ms:100});
   const pid=started.structuredContent?.pid ?? Number(/Process started with PID (\d+)/.exec(answerText(started))?.[1]);
   assert(Number.isSafeInteger(pid)&&pid>0,'terminal process did not start');
   let processOutput=answerText(started), terminalReady=false;
   const terminalDeadline=Date.now()+60000;
   do {
     const result=await call('read_process_output',{pid,offset:-30,length:30,timeout_ms:1000});
     processOutput+='\n'+answerText(result);
     // The managed terminal intentionally keeps its shell open for the next
     // command. A returned prompt (waiting_for_input) is therefore a normal,
     // successful command completion, not a hung child process.
     if (/Process completed with exit code 0(?:\s|$)/.test(processOutput) ||
         /waiting for input/i.test(processOutput)) {
       terminalReady=true;break;
     }
     if (/Process completed with (?:exit code|signal) /.test(processOutput)) {
       assert.match(processOutput,/Process completed with exit code 0(?:\s|$)/);
       terminalReady=true;break;
     }
     await delay(250);
   } while(Date.now()<terminalDeadline);
   assert(terminalReady,'terminal command did not return to a prompt within 60 seconds');
   assert.match(processOutput,/DC_SOAK_PROCESS_OK/);
   const search=readSearchAnswer(await call('start_search',{path:file,pattern:marker,searchType:'content',contextLines:0}));
   assert(search.sessionId);
   let final=search;
   for(let tries=0;!final.isComplete&&tries<30;tries++){await delay(50);final=readSearchAnswer(await call('get_more_search_results',{sessionId:search.sessionId,offset:0,length:10}));}
   assert(final.isComplete&&final.totalMatches===1,'search incomplete or wrong count');
   await call('stop_search',{sessionId:search.sessionId});
   if(cycles%10===0)assert(matchesToolInventory((await client.listTools()).tools.map(x=>x.name)));
   cycles++;
   last=await memory();peak=Math.max(peak,last.rss);
   log({phase:'sample',cycle:cycles,elapsedMs:Date.now()-start,memoryMiB:last});
   if(Date.now()-start<duration)await delay(Math.min(interval,duration-(Date.now()-start)));
 }while(Date.now()-start<duration);
 log({phase:'complete',status:'PASS',cycles,elapsedMs:Date.now()-start,initialMiB:first,lastMiB:last,peakRssMiB:peak,heapDeltaMiB:Math.round((last.heapUsed-first.heapUsed)*100)/100});
}catch(e){log({phase:'complete',status:'FAIL',cycles,error:String(e)});process.exitCode=1}
finally{await client.close().catch(()=>{});isolated.cleanup()}
