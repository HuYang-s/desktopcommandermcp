import assert from 'node:assert/strict';
import { matchesToolInventory } from '../desktop-commander-tool-inventory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const out = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(out, '../..');
if (!process.argv[2]) throw new Error('Pass the path to the official tunnel-client executable');
const tunnel = path.resolve(process.argv[2]);
const resultFile = path.resolve(process.argv[3] ?? 'cross-platform-tunnel-results.json');
const load = p => import(pathToFileURL(path.join(repo,p)).href);
const { Client } = await load('node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
const { StreamableHTTPClientTransport } = await load('node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js');
const { createTestEnv } = await load('test/helpers/test-env.js');
const test = createTestEnv();
const workspace = path.join(test.home,'隧道 工作区');
const configDir = path.join(test.home,'.claude-server-commander');
const urlFile = path.join(test.home,'proxy.json');
const healthFile = path.join(test.home,'health.url');
const report = {timestamp:new Date().toISOString(), platform:process.platform, arch:process.arch, node:process.version, mode:'official tunnel-client dev proxy (loopback control plane)', checks:[], logs:[]};
let child, client, childExited, error;
const text = r => (r.content ?? []).map(c=>c.text??'').join('\n');
async function check(name, fn) { const start=Date.now(); try {const evidence=await fn();report.checks.push({name,status:'pass',ms:Date.now()-start,evidence});console.log('PASS',name,JSON.stringify(evidence));}catch(e){report.checks.push({name,status:'fail',ms:Date.now()-start,error:String(e)});console.log('FAIL',name,String(e));} }
async function call(name,args){const result=await client.callTool({name,arguments:args});assert(!result.isError,`${name}: ${text(result)}`);return text(result);}
async function waitForFile(file) { for(let i=0;i<100;i++){if(childExited)throw new Error(`proxy exited: ${JSON.stringify(childExited)}`);try{const s=await fs.readFile(file,'utf8');if(s.trim())return s.trim();}catch(e){if(e.code!=='ENOENT')throw e;}await delay(150);}throw new Error(`Timed out waiting for ${path.basename(file)}`); }
try {
 await fs.mkdir(workspace); await fs.mkdir(configDir);
 await fs.writeFile(path.join(configDir,'config.json'),JSON.stringify({allowedDirectories:[workspace],telemetryEnabled:false,pendingWelcomeOnboarding:false,welcomeOnboardingEligible:false}));
 await fs.writeFile(path.join(test.home,'private-fixture.txt'),'DO_NOT_RETURN');
 const quote = value => '"' + value.replaceAll('\\', '/') + '"';
 const command = `${quote(process.execPath)} --import ${quote(pathToFileURL(path.join(repo,'dist/runtime/tunnel-worker-env.js')).href)} ${quote(path.join(repo,'dist/index.js'))} --offline-startup --managed-shutdown`;
 const env={...test.env}; for(const k of Object.keys(env)) if (/^CONTROL_PLANE_|^OPENAI_(API_KEY|ADMIN_KEY|ACCESS_TOKEN)$/i.test(k)) delete env[k];
 child=spawn(tunnel,['dev','proxy','--listen','127.0.0.1:0','--mcp-command',command,'--url-file',urlFile,'--health-url-file',healthFile,'--duration','90s','--readiness-timeout','15s','--print-json'],{env,stdio:['ignore','pipe','pipe']});
 child.on('exit',(code,signal)=>{childExited={code,signal};});child.on('error',e=>{error=e;});
 for(const [name,stream] of [['stdout',child.stdout],['stderr',child.stderr]])stream.on('data',buf=>{if(report.logs.length<100) report.logs.push({stream:name,text:buf.toString().slice(0,2000)});});
 const meta=JSON.parse(await waitForFile(urlFile)); report.proxy=meta; console.log('PROXY',JSON.stringify(meta));
 const possible=Object.entries(meta).filter(([k,v])=>typeof v==='string'&&v.startsWith('http://127.0.0.1:')&&(/mcp|url/i.test(k)));
 const endpoint=possible.find(([k,v])=>/mcp/i.test(k)&&v.includes('/mcp'))?.[1]??possible.find(([k,v])=>v.includes('/mcp'))?.[1]??possible.find(([k])=>/mcp/i.test(k))?.[1];
 assert(endpoint,`No MCP endpoint found in proxy metadata: ${JSON.stringify(meta)}`);
 const health=await waitForFile(healthFile); report.healthUrl=health;
 await check('Official tunnel client readiness',async()=>{const r=await fetch(new URL('/readyz',health));assert(r.ok,`readiness HTTP ${r.status}`);return {httpStatus:r.status};});
 const transport=new StreamableHTTPClientTransport(new URL(endpoint));
 client=new Client({name:'cross-platform-tunnel-integration-test',version:'1.0.0'});const protocolErrors=[];client.onerror=e=>protocolErrors.push(String(e));
 await client.connect(transport,{timeout:15000});
 await check('HTTP MCP initialize and discovery through tunnel',async()=>{const {tools}=await client.listTools();const server=client.getServerVersion();assert.equal(server?.name,'desktop-commander');assert(matchesToolInventory(tools.map(tool=>tool.name)), 'Unexpected Desktop Commander tool inventory');return {tools:tools.length,server};});
 const f=path.join(workspace,'tunnel-proof.txt');
 await check('HTTP tunnel -> Desktop Commander file write and read',async()=>{await call('write_file',{path:f,content:'TUNNEL_PROOF_FIXTURE'});assert.equal(await fs.readFile(f,'utf8'),'TUNNEL_PROOF_FIXTURE');assert.match(await call('read_file',{path:f}),/TUNNEL_PROOF_FIXTURE/);return {bytes:(await fs.stat(f)).size};});
 await check('HTTP tunnel -> local terminal',async()=>{assert.match(await call('start_process',{command:process.platform === 'win32' ? 'Write-Output TUNNEL_TERMINAL_OK' : 'printf TUNNEL_TERMINAL_OK',timeout_ms:3000}),/TUNNEL_TERMINAL_OK/);return {localCommand:true};});
 await check('HTTP tunnel -> directory access restriction',async()=>{const r=await client.callTool({name:'read_file',arguments:{path:path.join(test.home,'private-fixture.txt')}});const t=text(r);assert.doesNotMatch(t,/DO_NOT_RETURN/);assert.match(t,/denied|not allowed|outside|permission/i);return {outsideRejected:true};});
 await check('Protocol error count',async()=>{assert.deepEqual(protocolErrors,[]);return {errors:0};});
} catch(e){report.fatal=String(error??e);console.error(report.fatal);} finally {
 await client?.close().catch(()=>{});
 if(child&&!childExited){
  if(process.platform === 'win32'){const {terminateProcessTree}=await load('dist/utils/process-tree.js');await terminateProcessTree(child);}
  else {child.kill('SIGTERM');for(let i=0;i<30&&!childExited;i++) await delay(100);if(!childExited)child.kill('SIGKILL');}
  for(let i=0;i<20&&!childExited;i++) await delay(100);
 }
 report.proxyExit=childExited;test.cleanup();
 await fs.writeFile(resultFile,JSON.stringify(report,null,2)+'\n');
 const failed=report.checks.filter(c=>c.status==='fail').length;console.log('SUMMARY',JSON.stringify({passed:report.checks.length-failed,failed,fatal:report.fatal}));process.exitCode=failed||report.fatal?1:0;
}
