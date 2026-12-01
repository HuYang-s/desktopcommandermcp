import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createGateway } from '../deploy/multi-client/workspace-gateway.mjs';
import { localClientConfig } from '../deploy/multi-client/local-config.mjs';
import { matchesToolInventory } from '../deploy/desktop-commander-tool-inventory.mjs';
const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'dc-multi-'));
const workspace=path.join(fixture,'share');
await fs.mkdir(workspace);
await fs.writeFile(path.join(workspace,'hello.txt'),'fixture only');
await fs.writeFile(path.join(workspace,'.env'),'not shared');
await fs.writeFile(path.join(workspace,'credentials.json'),'not shared');
await fs.writeFile(path.join(fixture,'outside.txt'),'outside');
try{await fs.symlink(path.join(fixture,'outside.txt'),path.join(workspace,'link.txt'));}catch(e){if(process.platform!=='win32')throw e;}
await fs.writeFile(path.join(workspace,'large.txt'),Buffer.alloc(130*1024,65));
const tokens={claude:randomBytes(32).toString('base64url'),gemini:randomBytes(32).toString('base64url')};
const gateway=await createGateway({workspace,tokens});
const clients=[];
try{
  const request=async(headers={})=>fetch(gateway.url,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}}})});
  assert.equal((await request()).status,401);
  assert.equal((await request({Authorization:'Bearer '+randomBytes(32).toString('base64url')})).status,401);
  assert.equal((await request({Authorization:'Bearer '+tokens.claude,Origin:'https://untrusted.example'})).status,403);
  console.log('PASS unauthorized and browser origin rejected');
  for(const [name,token] of Object.entries(tokens)){
    const c=new Client({name:name+'-fixture',version:'1'});
    const transport=new StreamableHTTPClientTransport(new URL(gateway.url),{requestInit:{headers:{Authorization:'Bearer '+token}}});
    await c.connect(transport);clients.push(c);
    const {tools}=await c.listTools();
    assert.deepEqual(tools.map(t=>t.name).sort(),['list_workspace_directory','read_workspace_text']);
    assert.equal((await c.callTool({name:'read_workspace_text',arguments:{path:'hello.txt'}})).content[0].text,'fixture only');
    for(const p of ['../outside.txt','.env','credentials.json','link.txt','large.txt',path.resolve(fixture,'outside.txt')]){
      const result=await c.callTool({name:'read_workspace_text',arguments:{path:p}});assert.equal(result.isError,true,p);
    }
    const list=JSON.parse((await c.callTool({name:'list_workspace_directory',arguments:{path:'.'}})).content[0].text);
    assert(!list.entries.some(x=>['.env','credentials.json','link.txt'].includes(x.name)));
    assert.equal((await c.callTool({name:'start_process',arguments:{command:'echo no'}})).isError,true);
    console.log('PASS '+name+' SDK handshake, tool discovery, read, confinement, no shell');
  }
  const sparse = path.join(workspace,'many');
  await fs.mkdir(sparse);
  for (let start = 0; start < 2001; start += 50) {
    const indices = Array.from({length: Math.min(50, 2001-start)}, (_, i) => start+i);
    await Promise.all(indices.map(i => fs.writeFile(path.join(sparse, i+'.bin'), '')));
  }
  const directory = await clients[0].callTool({name:'list_workspace_directory', arguments:{path:'many'}});
  assert.deepEqual(JSON.parse(directory.content[0].text), {entries:[],truncated:true});
  await Promise.all(clients.map(c=>c.close()));
  const spec=localClientConfig(process.cwd()).mcpServers['desktop-commander-local'];
  const direct=new Client({name:'local-client-fixture',version:'1'});
  const stdio=new StdioClientTransport({...spec,stderr:'pipe',env:{...process.env,DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'}});
  try{await direct.connect(stdio);const tools=await direct.listTools();assert(matchesToolInventory(tools.tools.map(t=>t.name)));console.log('PASS local stdio: 25 exact Desktop Commander tools');}finally{await direct.close();}
}finally{await Promise.allSettled(clients.map(c=>c.close()));await gateway.close();await fs.rm(fixture,{recursive:true,force:true});}
