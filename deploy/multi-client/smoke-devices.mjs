// Local authenticated deployment smoke test. Only synthetic client credentials;
// never prints tokens, pairing codes, client secrets, or authorization URLs.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mintPairing} from './web-gateway.mjs';
const origin=process.env.DC_WEB_PUBLIC_ORIGIN,local=process.env.DC_SMOKE_URL,dir=process.env.DC_WEB_STATE_DIR;
if(!origin||!local||!dir||new URL(local).hostname!=='127.0.0.1')throw Error('Configure local smoke endpoint and private state directory');
const resource=origin+'/mcp',redirect='https://oauth-redirect.googleusercontent.com/r/dc-smoke-fixture';
const req=(p,o={})=>fetch(local+p,{redirect:'manual',...o,signal:AbortSignal.timeout(10000)});
const form=(p,d,h={})=>req(p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...h},body:new URLSearchParams(d)});
assert.equal((await req('/mcp')).status,401);
const reg=await req('/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
assert.equal(reg.status,201);const c=await reg.json(),creds={client_id:c.client_id,client_secret:c.client_secret};
let tokens;
try{
 const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
 const q=new URLSearchParams({client_id:c.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',scope:'mcp',resource});
 const p=await req('/authorize?'+q);assert.equal(p.status,200);const html=await p.text();assert(html.includes('系统与硬件摘要'));
 const ticket=html.match(/name="ticket" value="([^"]+)"/)[1],pairing=await mintPairing(dir);
 const grant=await form('/consent',{ticket,pairing,...(process.env.DC_SMOKE_EXTENDED==='1'?{allow_extended:'yes'}:{}),...(process.env.DC_SMOKE_MANAGED==='1'?{allow_managed:'yes'}:{}),...(process.env.DC_SMOKE_DESKTOP==='1'?{allow_desktop:'yes'}:{})},{Origin:origin});assert.equal(grant.status,303);
 const code=new URL(grant.headers.get('location')).searchParams.get('code');
 const response=await form('/token',{...creds,grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect,resource});assert.equal(response.status,200);tokens=await response.json();
 const rpc=async(method,params)=>{
  const r=await req('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+tokens.access_token},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  assert.equal(r.status,200);return (await r.json()).result;
 };
 const tools=(await rpc('tools/list',{})).tools;
 assert.equal(tools.length,process.env.DC_SMOKE_DESKTOP==='1'?23:process.env.DC_SMOKE_MANAGED==='1'?22:process.env.DC_SMOKE_EXTENDED==='1'?18:process.env.DC_SMOKE_ADVANCED==='1'?13:process.env.DC_SMOKE_WORKSPACE==='1'?9:4);
 const call=async(name,args)=>JSON.parse((await rpc('tools/call',{name,arguments:args})).content[0].text);
 let devices;
 for(let i=0;i<8;i++){devices=await call('list_connected_devices',{});if(devices.every(d=>d.online))break;await new Promise(r=>setTimeout(r,4000));}
 assert.equal(devices.length,2);assert(devices.every(d=>d.online),'Both devices must report');
 for(const id of ['mac','windows']){const v=await call('get_device_system_info',{device_id:id});assert(v.online&&v.snapshot.platform);console.log(JSON.stringify({id:v.id,online:v.online,cpu:v.snapshot.cpuModel,logicalCpus:v.snapshot.logicalCpus,memoryBytes:v.snapshot.memoryBytes,gpus:v.snapshot.gpus,lastSeen:v.lastSeen}));}
 if(process.env.DC_SMOKE_WORKSPACE==='1'){
   for(const id of ['mac','windows']){
     const list=await call('list_device_workspace',{device_id:id,path:'.'});assert(list.entries.some(e=>e.name==='connection-test.txt'));
     const f=await call('read_device_workspace_text',{device_id:id,path:'connection-test.txt'});assert(f.text.toLowerCase().includes('synthetic'));
     assert(/^[a-f0-9]{64}$/.test(f.sha256));
     const search=await call('search_device_workspace_text',{device_id:id,path:'.',query:'synthetic'});assert(search.matches.some(x=>x.path==='connection-test.txt'));
   }
   console.log('LIVE_AUTHENTICATED_BOTH_WORKSPACES_PASS');
 }
 if(process.env.DC_SMOKE_ADVANCED==='1'){
   for(const id of ['mac','windows']){
    const m=await call('get_device_live_metrics',{device_id:id});
    const p=await call('list_device_processes',{device_id:id,limit:5});
    const a=await call('list_device_installed_apps',{device_id:id,limit:5});
    assert(m.memory.totalBytes>0&&m.cpuUtilizationPercent>=0&&p.processes.length>0&&a.apps.length>0);
    console.log(JSON.stringify({id,cpu:m.cpuUtilizationPercent,memory:m.memory,gpus:m.gpus,processCount:p.processes.length,appCount:a.apps.length}));
   }
   console.log('LIVE_AUTHENTICATED_DEVICE_OPERATIONS_PASS');
 }
 if(process.env.DC_SMOKE_EXTENDED==='1'&&process.env.DC_SMOKE_BINARY_FILE){
   const fixture=process.env.DC_SMOKE_BINARY_FILE;
   if(!fixture||!/^dc-binary-smoke-[a-f0-9]+\.png$/.test(fixture))throw Error('Set an explicitly created synthetic fixture name');
   for(const id of ['mac','windows']){
    const info=await call('get_device_binary_info',{device_id:id,path:fixture});
    let offset=0;const sha=createHash('sha256');
    while(offset<info.bytes){
      const chunk=await call('read_device_binary_chunk',{device_id:id,path:fixture,offset,expected_sha256:info.sha256});
      assert(chunk.nextOffset>offset&&chunk.sha256===info.sha256);
      sha.update(Buffer.from(chunk.base64,'base64'));offset=chunk.nextOffset;
    }
    assert.equal(sha.digest('hex'),info.sha256);
    const proposed=await call('request_device_binary_copy',{device_id:id,source:fixture,path:fixture.replace('.png','-copy.png'),expected_sha256:info.sha256});
    assert.equal(proposed.status,'pending_local_approval');
    assert.equal((await call('cancel_device_operation',{device_id:id,request_id:proposed.requestId})).status,'cancelled');
    assert((await call('list_device_operation_history',{device_id:id,limit:10})).results.some(r=>r.requestId===proposed.requestId&&r.status==='cancelled'));
   }
   console.log('LIVE_EXTENDED_BOTH_DEVICES_PASS');
 }
 if(process.env.DC_SMOKE_MANAGED==='1'){
   for(const id of ['mac','windows']){
    const target='dc-job-smoke-'+randomBytes(8).toString('hex')+'.txt';
    const p=await call('request_device_managed_task',{device_id:id,task:'performance_sample',path:target});
    assert.equal(p.status,'pending_local_approval');
    assert.equal((await call('get_device_managed_task_status',{device_id:id,request_id:p.requestId})).status,'pending_local_approval');
    assert.equal((await call('cancel_device_managed_task',{device_id:id,request_id:p.requestId})).status,'cancelled');
   }
   const source=await call('read_device_workspace_text',{device_id:'mac',path:'connection-test.txt'});
   const target='dc-transfer-smoke-'+randomBytes(8).toString('hex')+'.txt';
   const copy=await call('request_cross_device_text_copy',{device_id:'windows',source_device_id:'mac',source:'connection-test.txt',path:target,expected_sha256:source.sha256});
   assert.equal(copy.status,'pending_local_approval');assert.equal((await call('cancel_device_operation',{device_id:'windows',request_id:copy.requestId})).status,'cancelled');
   console.log('LIVE_MANAGED_TASK_AND_CROSS_DEVICE_PROPOSAL_PASS');
 }
 if(process.env.DC_SMOKE_DESKTOP==='1'){
   for(const id of ['mac','windows']){
    const p=await call('request_device_desktop_action',{device_id:id,action:'open_workspace'});
    assert.equal(p.status,'pending_local_approval');
    assert.equal((await call('cancel_device_operation',{device_id:id,request_id:p.requestId})).status,'cancelled');
   }
   console.log('LIVE_DESKTOP_PROPOSAL_PASS');
 }
 console.log('LIVE_DEVICE_GATEWAY_PASS');
}finally{if(tokens){const r=await form('/revoke',{...creds,token:tokens.refresh_token});assert.equal(r.status,200);}}
