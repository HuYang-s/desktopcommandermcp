import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createWebGateway,mintPairing,filePairingConsumer } from '../deploy/multi-client/web-gateway.mjs';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dc-web-test-'));
const workspace=path.join(dir,'share'),state=path.join(dir,'state');
await fs.mkdir(workspace);await fs.writeFile(path.join(workspace,'demo.txt'),'web fixture');await fs.writeFile(path.join(dir,'outside.txt'),'not shared');
const origin='https://dc-fixture.example',resource=origin+'/mcp',audit=[];
const g=await createWebGateway({workspace,publicOrigin:origin,consumePairing:filePairingConsumer(state),audit:(event,client,details)=>audit.push({event,client,details})});
const get=(p,options={})=>fetch(g.url+p,{redirect:'manual',...options});
const form=(p,data,headers={})=>get(p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(data)});
const register=async redirect=>get('/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
const exchange=(c,data)=>form('/token',{client_id:c.client_id,client_secret:c.client_secret,...data});
const pass=msg=>console.log('PASS '+msg);
try {
 for(const origin of ['https://gemini.google.com','https://claude.ai']){
   for(const [route,method] of [['/mcp','POST'],['/register','POST'],['/token','POST'],['/.well-known/oauth-protected-resource/mcp','GET']]){
     const r=await get(route,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':method,'Access-Control-Request-Headers':'authorization,content-type,mcp-protocol-version'}});
     assert.equal(r.status,204,route);assert.equal(r.headers.get('access-control-allow-origin'),origin);
   }
   const r=await get('/mcp',{headers:{Origin:origin}});assert.equal(r.status,401);assert.equal(r.headers.get('access-control-allow-origin'),origin);assert(r.headers.get('access-control-expose-headers').includes('WWW-Authenticate'));
   const forbidden=await form('/consent',{ticket:'invalid',pairing:'invalid'},{Origin:origin});assert.equal(forbidden.status,403);
   const meta=await get('/.well-known/oauth-authorization-server',{headers:{Origin:origin}});assert.equal(meta.status,200);assert.equal(meta.headers.get('access-control-allow-origin'),origin);
 }
 for(const origin of ['null','https://gemini.google.com.attacker.example','https://evil.example']){
   const r=await get('/mcp',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST'}});assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null);
 }
 const unsupported=await get('/mcp',{method:'OPTIONS',headers:{Origin:'https://gemini.google.com','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'x-unknown'}});assert.equal(unsupported.status,403);
 pass('provider CORS preflights, exact origin, auth challenge and consent isolation');
 let r=await get('/mcp');assert.equal(r.status,401);assert(r.headers.get('www-authenticate').includes('/.well-known/oauth-protected-resource/mcp'));
 assert.equal((await r.json()).error,'authentication_required');
 r=await get('/mcp',{headers:{Authorization:'Bearer '+randomBytes(32).toString('base64url')}});assert.equal(r.status,401);assert(r.headers.get('www-authenticate').includes('error="invalid_token"'));assert.equal((await r.json()).error,'invalid_token');
 assert(audit.some(x=>x.event==='mcp_auth_missing'));assert(audit.some(x=>x.event==='mcp_auth_rejected'));
 const md=await (await get('/.well-known/oauth-authorization-server')).json();assert(md.code_challenge_methods_supported.includes('S256'));assert.equal(md.registration_endpoint,origin+'/register');
 for(const p of ['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'])assert.equal((await (await get(p)).json()).resource,resource);
 assert.equal((await register('https://attacker.example/callback')).status,400);pass('discovery, anonymous rejection, callback allowlist');
 const grants=[];
 for(const [name,redirect] of [['Claude','https://claude.ai/api/mcp/auth_callback'],['Gemini','https://oauth-redirect.googleusercontent.com/r/dc-fixture']]){
   r=await register(redirect);assert.equal(r.status,201);const c=await r.json();
   const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
   const query=new URLSearchParams({client_id:c.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state:'fixture-state',scope:'mcp',resource});
   const bad=new URLSearchParams(query);bad.set('resource','https://other.example/mcp');assert.equal((await get('/authorize?'+bad)).status,302);
   r=await get('/authorize?'+query);assert.equal(r.status,200);
   assert.equal(r.headers.get('referrer-policy'),'strict-origin');
   assert(r.headers.get('content-security-policy').includes("form-action 'self' "+new URL(redirect).origin));
   assert(!r.headers.get('content-security-policy').includes('evil.example'));
   const ticket=(await r.text()).match(/name="ticket" value="([^"]+)"/)[1];
   const pairing=await mintPairing(state);
   assert.equal((await form('/consent',{ticket,pairing},{Origin:'https://evil.example'})).status,403);
   assert.equal((await form('/consent',{ticket,pairing},{Origin:'null'})).status,403);
   assert.equal((await form('/consent',{ticket,pairing:'wrong'},{Origin:origin})).status,403);
   r=await form('/consent',{ticket,pairing},{Origin:origin});
   let callback;
   if(name==='Gemini'){
     assert.equal(r.status,200);
     assert.equal(r.headers.get('referrer-policy'),'no-referrer');
     const relay=await r.text();
     const href=relay.match(/http-equiv="refresh" content="0;url=([^"]+)"/)?.[1]?.replaceAll('&amp;','&');
     assert(href,'Gemini consent must return HTML meta-refresh relay');
     callback=new URL(href);
   }else{
     assert.equal(r.status,303);
     callback=new URL(r.headers.get('location'));
   }
   assert.equal(callback.origin+callback.pathname,redirect);assert.equal(callback.searchParams.get('state'),'fixture-state');
   const code=callback.searchParams.get('code');
   const base={grant_type:'authorization_code',code,redirect_uri:redirect,resource};
   assert.equal((await exchange(c,{...base,code_verifier:'wrong'})).status,400);
   r=await exchange(c,{...base,code_verifier:verifier});assert.equal(r.status,200);const tokens=await r.json();assert.equal(tokens.expires_in,3600);
   assert.equal((await exchange(c,{...base,code_verifier:verifier})).status,400);
   const client=new Client({name:name+'-fixture',version:'1'});
   await client.connect(new StreamableHTTPClientTransport(new URL(g.url+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+tokens.access_token}}}));
   assert.deepEqual((await client.listTools()).tools.map(x=>x.name).sort(),['list_workspace_directory','read_workspace_text']);
   assert.equal((await client.callTool({name:'read_workspace_text',arguments:{path:'demo.txt'}})).content[0].text,'web fixture');
   assert.equal((await client.callTool({name:'read_workspace_text',arguments:{path:'../outside.txt'}})).isError,true);
   assert.equal((await client.callTool({name:'start_process',arguments:{command:'echo test'}})).isError,true);
   await client.close();
   r=await exchange(c,{grant_type:'refresh_token',refresh_token:tokens.refresh_token,resource});assert.equal(r.status,200);const next=await r.json();assert.equal(next.refresh_token,tokens.refresh_token);assert.equal(next.expires_in,3600);assert.notEqual(next.access_token,tokens.access_token);
   grants.push({c,tokens,next});
   pass(name+' DCR, consent, PKCE, one-time code, tool call, refresh');
 }
 const a=grants[0],b=grants[1];
 assert.equal((await exchange(b.c,{grant_type:'refresh_token',refresh_token:a.tokens.refresh_token,resource})).status,400);
 r=await form('/revoke',{client_id:a.c.client_id,client_secret:a.c.client_secret,token:a.tokens.refresh_token});assert.equal(r.status,200);
 const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'fixture',version:'1'}}};
 const request=token=>get('/mcp',{method:'POST',headers:{Origin:'https://gemini.google.com','Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+token},body:JSON.stringify(init)});
 assert.equal((await request(a.next.access_token)).status,401);assert.equal((await request(b.next.access_token)).status,200);
 assert.equal((await exchange(a.c,{grant_type:'refresh_token',refresh_token:a.tokens.refresh_token,resource})).status,400);
 assert(audit.some(x=>x.event==='grant_revoked'));assert(audit.some(x=>x.event==='refresh_rejected'));assert(audit.some(x=>x.event==='token_refreshed'));pass('cross-client isolation and grant-wide revocation');
 const completions=audit.filter(x=>x.event==='mcp_request_finished').map(x=>x.details);
 assert(completions.some(x=>x.tool==='read_workspace_text'&&x.outcome==='http_ok'));
 assert(completions.some(x=>x.tool==='read_workspace_text'&&x.outcome==='rpc_error'));
 assert(completions.every(x=>Number.isInteger(x.durationMs)&&x.durationMs>=0&&Number.isInteger(x.httpStatus)));
 assert(!JSON.stringify(completions).includes('demo.txt'));
 assert(!JSON.stringify(completions).includes('web fixture'));
 pass('sanitized gateway completion and latency telemetry');
}finally{await g.close();await fs.rm(dir,{recursive:true,force:true});}
