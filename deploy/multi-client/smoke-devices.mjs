// Local authenticated deployment smoke test. Only synthetic client credentials;
// never prints tokens, pairing codes, client secrets, or authorization URLs.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mintPairing} from './web-gateway.mjs';
const origin=process.env.DC_WEB_PUBLIC_ORIGIN,local=process.env.DC_SMOKE_URL,dir=process.env.DC_WEB_STATE_DIR;
if(!origin||!local||!dir||new URL(local).hostname!=='127.0.0.1')throw Error('Configure local smoke endpoint and private state directory');
const full=process.env.DC_SMOKE_FULL==='1';
if(full&&(!['DC_SMOKE_WORKSPACE','DC_SMOKE_ADVANCED','DC_SMOKE_EXTENDED','DC_SMOKE_MANAGED','DC_SMOKE_DESKTOP'].every(k=>process.env[k]==='1')||!process.env.DC_SMOKE_BINARY_FILE))throw Error('Full smoke requires every capability and a synthetic binary fixture');
const resource=origin+'/mcp',redirect='https://oauth-redirect.googleusercontent.com/r/dc-smoke-fixture';
const req=(p,o={},timeout=10000)=>fetch(local+p,{redirect:'manual',...o,signal:AbortSignal.timeout(timeout)});
const form=(p,d,h={})=>req(p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...h},body:new URLSearchParams(d)});
assert.equal((await req('/mcp')).status,401);
const reg=await req('/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
assert.equal(reg.status,201);const c=await reg.json(),creds={client_id:c.client_id,client_secret:c.client_secret};
let tokens,call;
const exercised=new Set(),pending=new Map();
try{
 const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
 const q=new URLSearchParams({client_id:c.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',scope:'mcp',resource});
 const p=await req('/authorize?'+q);assert.equal(p.status,200);const html=await p.text();assert(html.includes('系统与硬件摘要'));
 const ticket=html.match(/name="ticket" value="([^"]+)"/)[1],pairing=await mintPairing(dir);
 const grant=await form('/consent',{ticket,pairing,...(process.env.DC_SMOKE_EXTENDED==='1'?{allow_extended:'yes'}:{}),...(process.env.DC_SMOKE_MANAGED==='1'?{allow_managed:'yes'}:{}),...(process.env.DC_SMOKE_DESKTOP==='1'?{allow_desktop:'yes'}:{})},{Origin:origin});assert(grant.status===200||grant.status===303);
 const grantHref=grant.status===303?grant.headers.get('location'):(await grant.text()).match(/http-equiv="refresh" content="0;url=([^"]+)"/)[1].replaceAll('&amp;','&');
 const code=new URL(grantHref).searchParams.get('code');
 const response=await form('/token',{...creds,grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect,resource});assert.equal(response.status,200);tokens=await response.json();
 const rpc=async(method,params)=>{
  const r=await req('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+tokens.access_token},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})},method==='tools/call'&&['list_device_processes','list_device_installed_apps'].includes(params.name)?40000:10000);
  assert.equal(r.status,200);return (await r.json()).result;
 };
 const tools=(await rpc('tools/list',{})).tools;
 assert.equal(tools.length,process.env.DC_SMOKE_DESKTOP==='1'?23:process.env.DC_SMOKE_MANAGED==='1'?22:process.env.DC_SMOKE_EXTENDED==='1'?18:process.env.DC_SMOKE_ADVANCED==='1'?13:process.env.DC_SMOKE_WORKSPACE==='1'?9:4);
 const raw=async(name,args)=>{
  const result=await rpc('tools/call',{name,arguments:args});
  assert.equal(result?.isError??false,false,'Tool failed: '+name);
  assert.equal(typeof result?.content?.[0]?.text,'string','Missing tool result: '+name);
  exercised.add(name);
  return result.content[0].text;
 };
 call=async(name,args)=>JSON.parse(await raw(name,args));
 const track=(device,p,cancel='cancel_device_operation')=>{
  assert.equal(p.status,'pending_local_approval');
  pending.set(p.requestId,{device,cancel});
  return p;
 };
 const cancel=async p=>{
  const item=pending.get(p.requestId);
  assert(item);
  assert.equal((await call(item.cancel,{device_id:item.device,request_id:p.requestId})).status,'cancelled');
  pending.delete(p.requestId);
 };
 if(full){
  const list=await raw('list_workspace_directory',{path:'.'});
  assert(list.includes('connection-test.txt'));
  assert((await raw('read_workspace_text',{path:'connection-test.txt'})).toLowerCase().includes('synthetic'));
  for(const id of ['mac','windows']){
   const unique='dc-full-smoke-'+randomBytes(12).toString('hex');
   const write=track(id,await call('request_device_text_write',{device_id:id,operation:'create',path:unique+'.txt',content:'synthetic smoke fixture'}));
   assert.equal((await call('get_device_operation_status',{device_id:id,request_id:write.requestId})).status,'pending_local_approval');
   await cancel(write);
   const mkdir=track(id,await call('request_device_action',{device_id:id,operation:'mkdir',path:unique}));
   assert.equal((await call('get_device_operation_status',{device_id:id,request_id:mkdir.requestId})).status,'pending_local_approval');
   await cancel(mkdir);
  }
 }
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
    const proposed=track(id,await call('request_device_binary_copy',{device_id:id,source:fixture,path:fixture.replace('.png','-copy.png'),expected_sha256:info.sha256}));
    await cancel(proposed);
    assert((await call('list_device_operation_history',{device_id:id,limit:10})).results.some(r=>r.requestId===proposed.requestId&&r.status==='cancelled'));
   }
   console.log('LIVE_EXTENDED_BOTH_DEVICES_PASS');
 }
 if(process.env.DC_SMOKE_MANAGED==='1'){
   for(const id of ['mac','windows']){
    const p=track(id,await call('request_device_managed_task',{device_id:id,task:'performance_sample'}),'cancel_device_managed_task');
    assert(/^dc-performance-sample-[a-f0-9]{24}\.txt$/.test(p.path));
    assert.equal(p.status,'pending_local_approval');
    assert.equal((await call('get_device_managed_task_status',{device_id:id,request_id:p.requestId})).status,'pending_local_approval');
    await cancel(p);
   }
   const source=await call('read_device_workspace_text',{device_id:'mac',path:'connection-test.txt'});
   const target='dc-transfer-smoke-'+randomBytes(8).toString('hex')+'.txt';
   const copy=track('windows',await call('request_cross_device_text_copy',{device_id:'windows',source_device_id:'mac',source:'connection-test.txt',path:target,expected_sha256:source.sha256}));
   await cancel(copy);
   console.log('LIVE_MANAGED_TASK_AND_CROSS_DEVICE_PROPOSAL_PASS');
 }
 if(process.env.DC_SMOKE_DESKTOP==='1'){
   for(const id of ['mac','windows']){
    const p=track(id,await call('request_device_desktop_action',{device_id:id,action:'open_workspace',path:'.'}));
    await cancel(p);
   }
   console.log('LIVE_DESKTOP_PROPOSAL_PASS');
 }
 if(full){
  assert.deepEqual([...exercised].sort(),tools.map(t=>t.name).sort());
  console.log('LIVE_FULL_TOOL_COVERAGE_PASS '+exercised.size+'/'+tools.length);
 }
 console.log('LIVE_DEVICE_GATEWAY_PASS');
}finally{
 if(tokens){
  // Never leave a synthetic pending action just because a later assertion failed.
  for(const [request_id,item] of pending){
   try{await call(item.cancel,{device_id:item.device,request_id});}catch{console.error('Synthetic proposal cleanup failed; inspect local queue');}
  }
  const r=await form('/revoke',{...creds,token:tokens.refresh_token});assert.equal(r.status,200);
 }
}
