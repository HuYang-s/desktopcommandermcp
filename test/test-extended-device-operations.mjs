import assert from 'node:assert/strict';
import os from 'node:os';import path from 'node:path';import {promises as fs} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {createWorkspaceService} from '../deploy/multi-client/device-workspace.mjs';
import {createPrivateWorkspaceRPC,callPrivateWorkspace,makeWorkspaceRouter} from '../deploy/multi-client/private-workspace-rpc.mjs';
import {createWebGateway,mintPairing,filePairingConsumer} from '../deploy/multi-client/web-gateway.mjs';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dc-ext-'));
const dirs={};for(const n of ['share','approval','auth','oldauth']){dirs[n]=path.join(dir,n);await fs.mkdir(dirs[n],{mode:0o700});}
const bytes=Buffer.concat([Buffer.from('%PDF-1.7\n'),randomBytes(75*1024)]); // synthetic binary fixture, not a real PDF
await fs.writeFile(path.join(dirs.share,'test.pdf'),bytes);
await fs.writeFile(path.join(dirs.share,'test.exe'),bytes);
await fs.writeFile(path.join(dirs.share,'large.pdf'),Buffer.alloc(8*1024*1024+1));
await fs.writeFile(path.join(dir,'outside.pdf'),bytes);
try{await fs.symlink(path.join(dir,'outside.pdf'),path.join(dirs.share,'link.pdf'));}catch(e){if(process.platform!=='win32')throw e;}
const s=await createWorkspaceService({workspace:dirs.share,approvalDirectory:dirs.approval});
const key=randomBytes(32).toString('base64url');
const rpc=await createPrivateWorkspaceRPC({bind:'127.0.0.1',expectedPeer:'127.0.0.1',port:0,key,service:s,test:true});
let g;
try{
 const call=(operation,args,actor='alice')=>callPrivateWorkspace({url:rpc.url,key,actor,operation,args,test:true});
 assert(!(await call('list',{path:'.'})).entries.some(x=>x.name==='test.pdf'));
 assert((await call('list_extended',{path:'.'})).entries.some(x=>x.name==='test.pdf'));
 const info=await call('binary_info',{path:'test.pdf'});
 assert.equal(info.bytes,bytes.length);assert.equal(info.sha256,createHash('sha256').update(bytes).digest('hex'));
 let offset=0;const chunks=[];
 while(offset<info.bytes){const c=await call('binary_chunk',{path:'test.pdf',offset,expected_sha256:info.sha256});assert(c.nextOffset>offset);chunks.push(Buffer.from(c.base64,'base64'));offset=c.nextOffset;assert.equal(c.eof,offset===info.bytes);}
 assert.deepEqual(Buffer.concat(chunks),bytes);
 for(const p of ['test.exe','large.pdf','../outside.pdf','link.pdf'])await assert.rejects(call('binary_info',{path:p}));
 await assert.rejects(call('binary_chunk',{path:'test.pdf',offset:-1,expected_sha256:info.sha256}));
 await assert.rejects(call('binary_chunk',{path:'test.pdf',offset:info.bytes+1,expected_sha256:info.sha256}));
 const copy=await call('request_action',{operation:'copy_binary',source:'test.pdf',path:'copied.pdf',expected_sha256:info.sha256});
 await assert.rejects(fs.stat(path.join(dirs.share,'copied.pdf')));
 assert.equal((await s.decide(copy.requestId,true)).status,'completed');
 assert.deepEqual(await fs.readFile(path.join(dirs.share,'copied.pdf')),bytes);
 const stale=await call('request_action',{operation:'copy_binary',source:'test.pdf',path:'stale.pdf',expected_sha256:info.sha256});
 await fs.appendFile(path.join(dirs.share,'test.pdf'),'changed');
 await assert.rejects(call('binary_chunk',{path:'test.pdf',offset:0,expected_sha256:info.sha256}));
 assert.equal((await s.decide(stale.requestId,true)).status,'failed_precondition_or_io');
 await assert.rejects(fs.stat(path.join(dirs.share,'stale.pdf')));
 const pending=await call('request_action',{operation:'mkdir',path:'cancelled'});
 await assert.rejects(call('cancel',{request_id:pending.requestId},'bob'));
 assert.equal((await call('cancel',{request_id:pending.requestId})).status,'cancelled');
 assert.equal((await call('status',{request_id:pending.requestId})).status,'cancelled');
 await assert.rejects(s.decide(pending.requestId,true));
 assert(!(await call('history',{limit:50},'bob')).results.length);
 assert((await call('history',{limit:50})).results.some(x=>x.requestId===pending.requestId&&x.path==='cancelled'));
 await assert.rejects(fs.stat(path.join(dirs.share,'cancelled')));
 const reviewed=await call('request_action',{operation:'mkdir',path:'reviewed'});
 await assert.rejects(s.decide(reviewed.requestId,true,'0'.repeat(64)));
 assert.equal((await s.decide(reviewed.requestId,false)).status,'denied');
 console.log('PASS binary chunk integrity, bounded reads, approved copy, stale data rejection, cancellation, history and review binding');
 const devices={list:()=>[{id:'mac',online:true},{id:'windows',online:true}],get:id=>({id,online:true})};
 const origin='https://dc-extended.example',resource=origin+'/mcp',redirect='https://oauth-redirect.googleusercontent.com/r/dc-extended-fixture';
 const router=makeWorkspaceRouter(s,{url:rpc.url,key,test:true},devices);
 let legacy;
 async function connect(extended,consentGranted=extended){
  const state=dirs.oldauth;
  g=await createWebGateway({workspace:dirs.share,publicOrigin:origin,devices,workspaceRouter:router,advanced:true,extended,authorizationDirectory:state,consumePairing:filePairingConsumer(state)});
  const req=(p,o={})=>fetch(g.url+p,{redirect:'manual',...o});
  const form=(p,data,h={})=>req(p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...h},body:new URLSearchParams(data)});
  assert.equal((await req('/mcp')).status,401);
  if(extended&&legacy){
    const list=async access=>{const r=await req('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+access,'X-DC-Extended':'1'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});assert.equal(r.status,200);return (await r.json()).result.tools;};
    assert.equal((await list(legacy.tokens.access_token)).length,13);
    const refreshed=await form('/token',{...legacy.creds,grant_type:'refresh_token',refresh_token:legacy.tokens.refresh_token,resource});assert.equal(refreshed.status,200);
    assert.equal((await list((await refreshed.json()).access_token)).length,13);
  }
  const reg=await req('/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});assert.equal(reg.status,201);
  const c=await reg.json(),creds={client_id:c.client_id,client_secret:c.client_secret};
  const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
  const q=new URLSearchParams({client_id:c.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',scope:'mcp',resource});
  const html=await (await req('/authorize?'+q)).text();assert.equal(html.includes('Office 文件的二进制内容'),extended);
  const ticket=html.match(/name="ticket" value="([^"]+)"/)[1],pairing=await mintPairing(state);
  const consent=await form('/consent',{ticket,pairing,...(consentGranted?{allow_extended:'yes'}:{})},{Origin:origin});assert.equal(consent.status,200);
  const consentUrl=new URL((await consent.text()).match(/http-equiv="refresh" content="0;url=([^"]+)"/)[1].replaceAll('&amp;','&'));
  const tok=await form('/token',{...creds,grant_type:'authorization_code',code:consentUrl.searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect,resource});assert.equal(tok.status,200);const t=await tok.json();
  const mcp=async(method,params)=>{const r=await req('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+t.access_token},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});assert.equal(r.status,200);return (await r.json()).result;};
  assert.equal((await mcp('tools/list',{})).tools.length,consentGranted?18:13);
  const tool=(name,args)=>mcp('tools/call',{name,arguments:{device_id:'windows',...args}});
  const r=await tool('get_device_binary_info',{path:'test.pdf'});assert.equal(!!r.isError,!consentGranted);
  const hidden=await tool('request_device_action',{operation:'copy_binary',source:'test.pdf',path:'bad.pdf',expected_sha256:info.sha256});assert(hidden.isError);
  if(consentGranted){
   const f=JSON.parse(r.content[0].text);
   const p=JSON.parse((await tool('request_device_binary_copy',{source:'test.pdf',path:'new.pdf',expected_sha256:f.sha256})).content[0].text);
   assert.equal(p.status,'pending_local_approval');
   assert.equal(JSON.parse((await tool('cancel_device_operation',{request_id:p.requestId})).content[0].text).status,'cancelled');
   assert(JSON.parse((await tool('list_device_operation_history',{limit:10})).content[0].text).results.some(x=>x.requestId===p.requestId));
   assert.equal((await tool('read_device_binary_chunk',{path:'test.pdf',offset:0,expected_sha256:f.sha256})).isError,undefined);
  }
  if(!extended)legacy={creds,tokens:t};
  else assert.equal((await form('/revoke',{...creds,token:t.refresh_token})).status,200);
  await g.close();g=undefined;
 }
 await connect(false);await connect(true,false);await connect(true,true);
 console.log('PASS persisted legacy 13-tool grant and refresh, unchecked consent 13 tools, explicit 18-tool consent, header spoof rejection');
}finally{if(g)await g.close();await rpc.close();await fs.rm(dir,{recursive:true,force:true});}
