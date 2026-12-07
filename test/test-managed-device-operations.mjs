import assert from 'node:assert/strict';
import os from 'node:os';import path from 'node:path';import {promises as fs} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createWorkspaceService} from '../deploy/multi-client/device-workspace.mjs';
import {executeManagedTask} from '../deploy/multi-client/managed-jobs.mjs';
import {createPrivateWorkspaceRPC,callPrivateWorkspace,makeWorkspaceRouter} from '../deploy/multi-client/private-workspace-rpc.mjs';
import {createWebGateway,mintPairing,filePairingConsumer} from '../deploy/multi-client/web-gateway.mjs';
const d=await fs.mkdtemp(path.join(os.tmpdir(),'dc-managed-'));
const dirs={};for(const n of ['mac','win','ma','wa','auth']){dirs[n]=path.join(d,n);await fs.mkdir(dirs[n],{mode:0o700});}
await fs.writeFile(path.join(dirs.mac,'fixture.txt'),'synthetic source \u4e2d\u6587\n');
const mac=await createWorkspaceService({workspace:dirs.mac,approvalDirectory:dirs.ma});
const win=await createWorkspaceService({workspace:dirs.win,approvalDirectory:dirs.wa});
const key=randomBytes(32).toString('base64url');
const rpc=await createPrivateWorkspaceRPC({bind:'127.0.0.1',expectedPeer:'127.0.0.1',port:0,key,service:win,test:true});
const call=(operation,args,actor='alice')=>callPrivateWorkspace({url:rpc.url,key,actor,operation,args,test:true});
let g;
try{
 const request=(task,path)=>call('managed_request',{task,path});
 await assert.rejects(request('shell','bad.txt'));
 await assert.rejects(call('request_write',{operation:'mkdir',path:'bad',content:''}));
 const p=await request('system_inventory','inventory.txt');
 assert.equal(p.status,'pending_local_approval');await win.runNextManagedJob();await assert.rejects(fs.stat(path.join(dirs.win,'inventory.txt')));
 assert.equal((await win.decide(p.requestId,true)).status,'queued');
 assert.equal((await call('managed_status',{request_id:p.requestId})).status,'queued');
 await assert.rejects(call('managed_status',{request_id:p.requestId},'bob'));
 await win.runNextManagedJob();
 const result=await call('managed_status',{request_id:p.requestId});assert.equal(result.status,'completed');
 const report=await win.read('inventory.txt');assert.equal(report.sha256,result.sha256);assert.equal(JSON.parse(report.text).task,'system_inventory');
 const q=await request('performance_sample','cancel-queued.txt');await win.decide(q.requestId,true);
 assert.equal((await call('managed_cancel',{request_id:q.requestId})).status,'cancelled');
 await win.runNextManagedJob();await assert.rejects(fs.stat(path.join(dirs.win,'cancel-queued.txt')));
 const a=await request('performance_sample','cancel-running.txt');await win.decide(a.requestId,true);
 const running=win.runNextManagedJob();
 for(let i=0;i<50;i++){if((await call('managed_status',{request_id:a.requestId})).status==='running')break;await delay(30);}
 assert.equal((await call('managed_status',{request_id:a.requestId})).status,'running');
 assert.equal((await call('managed_cancel',{request_id:a.requestId})).status,'cancel_requested');
 await running;assert.equal((await call('managed_status',{request_id:a.requestId})).status,'cancelled');
 await assert.rejects(fs.stat(path.join(dirs.win,'cancel-running.txt')));
 const timed=await executeManagedTask({task:'performance_sample',workspace:dirs.win,cancelled:async()=>false,timeoutMs:100});assert.equal(timed.status,'timed_out');
 const stale=await request('system_inventory','recovery.txt');await win.decide(stale.requestId,true);
 await fs.rename(path.join(dirs.wa,stale.requestId+'.queued.json'),path.join(dirs.wa,stale.requestId+'.running.json'));
 await win.recoverManagedJobs();assert.equal((await call('managed_status',{request_id:stale.requestId})).status,'interrupted_uncertain');
 await assert.rejects(fs.stat(path.join(dirs.win,'recovery.txt')));
 console.log('PASS real subprocess, queued/running cancellation, timeout, recovery and actor isolation');
 const devices={list:()=>[{id:'mac',online:true},{id:'windows',online:true}],get:id=>({id,online:true})};
 const router=makeWorkspaceRouter(mac,{url:rpc.url,key,test:true},devices);
 const origin='https://dc-managed.example',resource=origin+'/mcp',redirect='https://oauth-redirect.googleusercontent.com/r/dc-managed-fixture';
 let legacy;
 async function connect(managed,consentGranted){
  g=await createWebGateway({workspace:dirs.mac,publicOrigin:origin,devices,workspaceRouter:router,advanced:true,extended:true,managed,authorizationDirectory:dirs.auth,consumePairing:filePairingConsumer(dirs.auth)});
  const req=(p,o={})=>fetch(g.url+p,{redirect:'manual',...o});
  const form=(p,data,h={})=>req(p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...h},body:new URLSearchParams(data)});
  const mcp=async(token,method,params)=>{const r=await req('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+token,'X-DC-Managed':'1'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});assert.equal(r.status,200);return (await r.json()).result;};
  if(managed&&legacy){
   assert.equal((await mcp(legacy.tokens.access_token,'tools/list',{})).tools.length,18);
   const ref=await form('/token',{...legacy.creds,grant_type:'refresh_token',refresh_token:legacy.tokens.refresh_token,resource});assert.equal(ref.status,200);
   assert.equal((await mcp((await ref.json()).access_token,'tools/list',{})).tools.length,18);
  }
  const reg=await req('/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});assert.equal(reg.status,201);
  const c=await reg.json(),creds={client_id:c.client_id,client_secret:c.client_secret};
  const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
  const q=new URLSearchParams({client_id:c.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',scope:'mcp',resource});
  const html=await (await req('/authorize?'+q)).text();assert.equal(html.includes('受控任务与跨设备文本复制权限'),managed);
  const ticket=html.match(/name="ticket" value="([^"]+)"/)[1],pairing=await mintPairing(dirs.auth);
  const consent=await form('/consent',{ticket,pairing,allow_extended:'yes',...(consentGranted?{allow_managed:'yes'}:{})},{Origin:origin});assert.equal(consent.status,200);
  const consentUrl=new URL((await consent.text()).match(/http-equiv="refresh" content="0;url=([^"]+)"/)[1].replaceAll('&amp;','&'));
  const tok=await form('/token',{...creds,grant_type:'authorization_code',code:consentUrl.searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect,resource});assert.equal(tok.status,200);const t=await tok.json();
  assert.equal((await mcp(t.access_token,'tools/list',{})).tools.length,consentGranted?22:18);
  const tool=(name,args)=>mcp(t.access_token,'tools/call',{name,arguments:args});
  const f=await mac.read('fixture.txt');
  const args={source_device_id:'mac',source:'fixture.txt',device_id:'windows',path:'copied.txt',expected_sha256:f.sha256};
  const copy=await tool('request_cross_device_text_copy',args);assert.equal(!!copy.isError,!consentGranted);
  if(consentGranted){
   const p=JSON.parse(copy.content[0].text);assert.equal(p.status,'pending_local_approval');await assert.rejects(fs.stat(path.join(dirs.win,'copied.txt')));
   assert.equal((await win.inspect(p.requestId)).content,f.text);
   await win.decide(p.requestId,true);assert.equal((await win.read('copied.txt')).sha256,f.sha256);
   const invalid=await tool('request_cross_device_text_copy',{...args,path:'wrong.txt',expected_sha256:'0'.repeat(64)});assert(invalid.isError);
   for(const device_id of ['mac','windows']){
    for(const extra of [{},{path:null},{path:''}]){
     const result=await tool('request_device_managed_task',{device_id,task:'performance_sample',...extra});
     assert(!result.isError);
     const auto=JSON.parse(result.content[0].text);assert.equal(auto.status,'pending_local_approval');assert(/^dc-performance-sample-[a-f0-9]{24}\.txt$/.test(auto.path));
     assert.equal(JSON.parse((await tool('cancel_device_managed_task',{device_id,request_id:auto.requestId})).content[0].text).status,'cancelled');
    }
   }
   for(const [extra,expected] of [[{path:'../escape.txt'},'invalid_report_path'],[{path:'report.json'},'invalid_report_path'],[{command:'echo'},'unexpected_arguments']]){
    const bad=await tool('request_device_managed_task',{device_id:'windows',task:'performance_sample',...extra});
    assert(bad.isError);assert.equal(JSON.parse(bad.content[0].text).error,expected);
   }
   const task=JSON.parse((await tool('request_device_managed_task',{device_id:'mac',task:'system_inventory',path:'mac-inventory.txt'})).content[0].text);assert.equal(task.status,'pending_local_approval');
   assert.equal(JSON.parse((await tool('cancel_device_managed_task',{device_id:'mac',request_id:task.requestId})).content[0].text).status,'cancelled');
  }
  if(!managed)legacy={creds,tokens:t};
  else assert.equal((await form('/revoke',{...creds,token:t.refresh_token})).status,200);
  await g.close();g=undefined;
 }
 await connect(false,false);await connect(true,false);await connect(true,true);
 console.log('PASS legacy grant, explicit opt-in, 22 tools, cross-device approval and SHA256');
}finally{if(g)await g.close();await rpc.close();await fs.rm(d,{recursive:true,force:true});}
