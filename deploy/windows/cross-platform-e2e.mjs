import assert from 'node:assert/strict';
import { matchesToolInventory } from '../desktop-commander-tool-inventory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { pathToFileURL, fileURLToPath } from 'node:url';

const out = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(out, '../..');
const reportFile = path.resolve(process.argv[2] ?? 'cross-platform-e2e-results.json');
const load = p => import(pathToFileURL(path.join(repo,p)).href);
const { Client } = await load('node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
const { StdioClientTransport } = await load('node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
const { createTestEnv } = await load('test/helpers/test-env.js');
const { waitForProcessExit } = await load('test/helpers/wait-for-process-exit.js');
const { callToolOnceLoaded } = await load('test/helpers/heavy-packages.js');
const report = { timestamp: new Date().toISOString(), platform: os.platform(), arch: os.arch(), node: process.version, checks: [], clients: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const asText = r => r.content?.map(c => c.text ?? '').join('\n') ?? '';
const check = async (name, fn) => {
  const t = performance.now();
  try {
    const evidence = await fn();
    report.checks.push({ name, status: 'pass', ms: Math.round(performance.now()-t), evidence });
    console.log('PASS', name, JSON.stringify(evidence));
  } catch (e) {
    report.checks.push({ name, status: 'fail', ms: Math.round(performance.now()-t), error: String(e) });
    console.log('FAIL', name, String(e));
  }
};
const test = createTestEnv();
const root = path.join(test.home,'工作 空间');
const outside = path.join(test.home,'outside.txt');
await fs.mkdir(root);
await fs.writeFile(outside,'OUTSIDE_FIXTURE');
const cfg = path.join(test.home,'.claude-server-commander');
await fs.mkdir(cfg);
await fs.writeFile(path.join(cfg,'config.json'),JSON.stringify({
  allowedDirectories:[root], blockedCommands:['whoami'], telemetryEnabled:false,
  pendingWelcomeOnboarding:false,welcomeOnboardingEligible:false
}));
const clients = [];
async function connect(name) {
  const transport = new StdioClientTransport({
    command:process.execPath,args:['--import',pathToFileURL(path.join(repo,'dist/runtime/tunnel-worker-env.js')).href,path.join(repo,'dist/index.js'),'--offline-startup','--managed-shutdown'],
    env:test.env, stderr:'pipe'
  });
  let stderrBytes=0;
  transport.stderr?.on('data', chunk => {stderrBytes+=chunk.length;});
  const client = new Client({name,version:'1.0.0'});
  const handle = {client,transport,errors:[],name};
  clients.push(handle);
  client.onerror = e=>handle.errors.push(String(e));
  const t=performance.now();
  await client.connect(transport,{timeout:15000});
  const handshakeMs=Math.round(performance.now()-t);
  const {tools}=await client.listTools();
  const record={name,pid:transport.pid,handshakeMs,readyMs:Math.round(performance.now()-t),toolCount:tools.length,errors:handle.errors};
  report.clients.push(record);
  handle.record=record;
  handle.tools=tools;
  handle.stderrBytes=()=>stderrBytes;
  return handle;
}
async function call(h,name,args={},allowLoad=false){
  const params={name,arguments:args};
  const result=allowLoad?await callToolOnceLoaded(h.client,params,{timeoutMs:15000}):await h.client.callTool(params);
  assert(!result.isError, name+': '+asText(result));
  return result;
}
const txt=async(h,name,args,allowLoad)=>asText(await call(h,name,args,allowLoad));
async function search(h,args){
  let answer=await txt(h,'start_search',args);
  const id=/session: (\S+)/i.exec(answer)?.[1];
  assert(id,answer);
  for(let i=0;i<50&&!/Status: COMPLETED/.test(answer);i++){
    await sleep(100);
    answer=await txt(h,'get_more_search_results',{sessionId:id,offset:0,length:100});
  }
  assert.match(answer,/Status: COMPLETED/);
  return answer;
}
const file=path.join(root,'中文 文件.txt');
const moved=path.join(root,'nested','移动 文件.txt');
const pids=new Set();
try{
  const h=await connect('cross-platform-e2e-primary');
  await check('MCP handshake and tool schemas',async()=>{
    assert(matchesToolInventory(h.tools.map(t => t.name)), 'Unexpected Desktop Commander tool inventory');
    assert(h.tools.every(t=>t.inputSchema?.type==='object'));
    report.toolSchemas=h.tools.map(t=>({name:t.name,inputSchema:t.inputSchema}));
    return {tools:h.tools.map(t=>t.name),handshakeMs:h.record.handshakeMs,readyMs:h.record.readyMs};
  });
  await check('Unicode path create, write, append, edit, move, read',async()=>{
    await call(h,'create_directory',{path:path.dirname(moved)});
    await call(h,'write_file',{path:file,content:'alpha\n'});
    await call(h,'write_file',{path:file,content:'中文 marker\n',mode:'append'});
    await call(h,'edit_block',{file_path:file,old_string:'alpha',new_string:'beta'});
    assert.equal(await fs.readFile(file,'utf8'),'beta\n中文 marker\n');
    await call(h,'move_file',{source:file,destination:moved});
    assert.equal(await fs.readFile(moved,'utf8'),'beta\n中文 marker\n');
    assert.match(await txt(h,'read_file',{path:moved}),/中文 marker/);
    assert.match(await txt(h,'list_directory',{path:root,depth:2}),/移动 文件.txt/);
    return {bytes:(await fs.stat(moved)).size};
  });
  await check('Large file paging and multi-file read',async()=>{
    const big=path.join(root,'large.txt');
    await fs.writeFile(big,Array.from({length:100000},(_,i)=>'row-'+i+' '+ 'x'.repeat(70)).join('\n'));
    const page=await txt(h,'read_file',{path:big,offset:99990,length:5});
    assert.match(page,/row-99990/);assert.match(page,/row-99994/);assert.doesNotMatch(page,/row-99995/);
    const both=await txt(h,'read_multiple_files',{paths:[moved,big]});
    assert.match(both,/中文 marker/);assert.match(both,/row-0/);
    return {bytes:(await fs.stat(big)).size,lines:100000};
  });
  await check('Search by name and Unicode content',async()=>{
    const a=await search(h,{path:root,pattern:'移动 文件.txt',searchType:'files'});
    const b=await search(h,{path:root,pattern:'中文 marker',searchType:'content',literalSearch:true,contextLines:0});
    assert.match(a,/移动 文件.txt/);assert.match(b,/中文 marker/);
    return {fileMatch:true,contentMatch:true};
  });
  await check('Terminal process and paginated output',async()=>{
    const r=await call(h,'start_process',{command: process.platform === 'win32' ? 'Write-Output E2E_OK' : "printf 'E2E_OK\\n'",timeout_ms:3000});
    assert.match(asText(r),/E2E_OK/);
    const pid=r.structuredContent?.pid??Number(/PID (\d+)/.exec(asText(r))?.[1]);
    assert(pid>0);
    assert.match(await txt(h,'read_process_output',{pid,offset:-1,length:1,timeout_ms:1000}),/E2E_OK/);
    return {pid};
  });
  await check('Interactive process lifecycle',async()=>{
    const r=await call(h,'start_process',{command:'node -e "process.stdin.pipe(process.stdout)"' ,timeout_ms:200});
    const pid=r.structuredContent?.pid??Number(/PID (\d+)/.exec(asText(r))?.[1]);
    assert(pid>0);pids.add(pid);
    let output=await txt(h,'interact_with_process',{pid,input:'INTERACTIVE_OK\n',timeout_ms:1000,wait_for_prompt:false});
    assert.match(output,/Input sent/);
    for(let i=0;i<10&&!/INTERACTIVE_OK/.test(output);i++) {
      output+=await txt(h,'read_process_output',{pid,timeout_ms:1000});
    }
    assert.match(output,/INTERACTIVE_OK/);
    assert.match(await txt(h,'list_sessions',{}),new RegExp(String(pid)));
    await call(h,'force_terminate',{pid});
    await waitForProcessExit(pid);
    pids.delete(pid);
    return {pid,terminated:true};
  });
  await check('Allowed-directory and configured command restrictions',async()=>{
    const r=await h.client.callTool({name:'read_file',arguments:{path:outside}});
    const t=asText(r);
    assert.doesNotMatch(t,/OUTSIDE_FIXTURE/);assert.match(t,/denied|not allowed|outside|permission/i);
    const blocked=await h.client.callTool({name:'start_process',arguments:{command:'whoami',timeout_ms:1000}});
    assert.match(asText(blocked),/not allowed|blockedCommands/i);
    return {outsideReadRejected:true,configuredCommandRejected:true};
  });
  await check('DOCX write and read',async()=>{
    const f=path.join(root,'report.docx');
    await call(h,'write_file',{path:f,content:'# MACDOCXMARKER\n\nDocument body'},true);
    const b=await fs.readFile(f);
    assert.equal(b.subarray(0,2).toString(),'PK');
    assert.match(await txt(h,'read_file',{path:f},true),/MACDOCXMARKER/);
    return {bytes:b.length};
  });
  await check('XLSX write and read',async()=>{
    const f=path.join(root,'data.xlsx');
    await call(h,'write_file',{path:f,content:JSON.stringify([['name','value'],['MACXLSXMARKER',42]])},true);
    const b=await fs.readFile(f);
    assert.equal(b.subarray(0,2).toString(),'PK');
    const read=await txt(h,'read_file',{path:f},true);
    assert.match(read,/MACXLSXMARKER/);assert.match(read,/42/);
    return {bytes:b.length};
  });
  await check('PDF generation and readback',async()=>{
    const f=path.join(root,'report.pdf');
    await call(h,'write_pdf',{path:f,content:'# MACPDFMARKER\n\nLocal PDF test.'},true);
    const b=await fs.readFile(f);
    assert.equal(b.subarray(0,5).toString(),'%PDF-');
    assert.match(await txt(h,'read_file',{path:f},true),/MACPDFMARKER/);
    return {bytes:b.length};
  });
  await check('Three concurrent SDK clients and 90 validated writes/readbacks',async()=>{
    const extra=await Promise.all([connect('cross-platform-e2e-second'),connect('cross-platform-e2e-third')]);
    await Promise.all([h,...extra].map(async(c,j)=>{
      for(let i=0;i<30;i++){
        const f=path.join(root,'parallel-'+j+'-'+i+'.txt');
        const value='client-'+j+'-item-'+i;
        await call(c,'write_file',{path:f,content:value});
        assert.equal(await fs.readFile(f,'utf8'),value);
        assert((await txt(c,'read_file',{path:f})).includes(value));
      }
    }));
    return {clients:3,files:90,mcpCalls:180};
  });
} catch(e) {
  report.fatal=String(e);console.error(e);
} finally {
  for(const pid of pids) {try{process.kill(pid,'SIGTERM')}catch{}}
  for(const h of clients){
    h.record && (h.record.stderrBytes=h.stderrBytes());
    try{await h.client.close()}catch(e){h.errors.push(String(e))}
  }
  await sleep(150);
  await check('SDK server process cleanup and protocol integrity',async()=>{
    for(const r of report.clients){
      assert.deepEqual(r.errors,[]);
      if(r.pid)await waitForProcessExit(r.pid);
    }
    return {exited:report.clients.length,protocolErrors:0};
  });
  test.cleanup();
  await fs.writeFile(reportFile,JSON.stringify(report,null,2)+'\n');
  const failed=report.checks.filter(c=>c.status==='fail').length;
  console.log('SUMMARY',JSON.stringify({passed:report.checks.length-failed,failed,fatal:report.fatal}));
  process.exitCode=failed||report.fatal?1:0;
}
