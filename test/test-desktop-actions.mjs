import assert from 'node:assert/strict';
import os from 'node:os';import path from 'node:path';import {promises as fs} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {DesktopCaptureUnavailable} from '../deploy/multi-client/desktop-actions.mjs';
import {createWorkspaceService} from '../deploy/multi-client/device-workspace.mjs';
import {createWebGateway,mintPairing,filePairingConsumer} from '../deploy/multi-client/web-gateway.mjs';
import {dispatchWorkspace} from '../deploy/multi-client/private-workspace-rpc.mjs';
import {createApprovalUI} from '../deploy/multi-client/approval-ui.mjs';
const d=await fs.mkdtemp(path.join(os.tmpdir(),'dc-desktop-')),workspace=path.join(d,'share'),approvalDirectory=path.join(d,'approvals'),auth=path.join(d,'auth');
for(const p of [workspace,approvalDirectory,auth])await fs.mkdir(p,{mode:0o700});
let captureUnavailable=false;
const calls=[],png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WioAAAAASUVORK5CYII=','base64');
const service=await createWorkspaceService({workspace,approvalDirectory,desktopExecutor:async({action})=>{if(captureUnavailable&&action==='capture_primary_screen')throw new DesktopCaptureUnavailable();calls.push(action);return action==='capture_primary_screen'?{status:'completed',data:png}:{status:'launch_requested'};}});
const devices={list:()=>[{id:'mac',online:true}],get:id=>({id,online:true})};
const router=(device,actor,operation,args)=>dispatchWorkspace(service,actor,operation,args);
const origin='https://dc-desktop.example',resource=origin+'/mcp',redirect='https://oauth-redirect.googleusercontent.com/r/dc-desktop-fixture';
let g,ui;
try{
 const p=await service.requestDesktop('alice',{action:'open_calculator'});assert.equal(p.status,'pending_local_approval');assert.equal(calls.length,0);
 assert.equal((await service.decide(p.requestId,true)).status,'launch_requested');assert.deepEqual(calls,['open_calculator']);
 const deny=await service.requestDesktop('alice',{action:'capture_primary_screen',path:'denied.png'});await service.decide(deny.requestId,false);assert.equal(calls.length,1);
 await assert.rejects(service.requestDesktop('alice',{action:'capture_primary_screen',path:'../escape.png'}));
 await assert.rejects(service.requestDesktop('alice',{action:'shell'}));
 await assert.rejects(service.requestDesktop('alice',{action:'open_workspace',path:'arbitrary'}));
 const capture=await service.requestDesktop('alice',{action:'capture_primary_screen',path:'screen.png'});
 await assert.rejects(fs.stat(path.join(workspace,'screen.png')));
 ui=await createApprovalUI({service});
 const headers={Authorization:'Bearer '+ui.token};
 const detail=await (await fetch(ui.url+'/api/request?id='+capture.requestId,{headers})).json();
 assert.equal(detail.request.action,'capture_primary_screen');
 const r=await fetch(ui.url+'/api/decision',{method:'POST',headers:{...headers,Origin:ui.url,'Content-Type':'application/json'},body:JSON.stringify({id:capture.requestId,digest:detail.digest,action:'approve',confirmation:capture.requestId.slice(-8)})});
 assert.equal(r.status,200);assert.equal((await r.json()).status,'completed');
 assert.deepEqual(await fs.readFile(path.join(workspace,'screen.png')),png);
 await assert.rejects(service.requestDesktop('alice',{action:'capture_primary_screen',path:'screen.png'}));
 assert.deepEqual(calls,['open_calculator','capture_primary_screen']);
 captureUnavailable=true;
 const unavailable=await service.requestDesktop('alice',{action:'capture_primary_screen',path:'unavailable.png'});
 assert.equal((await service.decide(unavailable.requestId,true)).status,'capture_unavailable');
 assert.equal((await service.status('alice',unavailable.requestId)).status,'capture_unavailable');
 await assert.rejects(fs.stat(path.join(workspace,'unavailable.png')));
 captureUnavailable=false;
 console.log('PASS native capture error classified without creating a file');
 console.log('PASS desktop actions require local approval, no arbitrary commands, non-overwrite and synthetic PNG publication');
 g=await createWebGateway({workspace,publicOrigin:origin,devices,workspaceRouter:router,advanced:true,extended:true,managed:true,desktop:true,authorizationDirectory:auth,consumePairing:filePairingConsumer(auth)});
 const req=(p,o={})=>fetch(g.url+p,{redirect:'manual',...o});
 const form=(p,data,h={})=>req(p,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...h},body:new URLSearchParams(data)});
 for(const [desktop,extended,managed,count] of [[false,true,true,22],[true,false,false,14],[true,true,true,23]]){
  const reg=await req('/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});assert.equal(reg.status,201);
  const c=await reg.json(),creds={client_id:c.client_id,client_secret:c.client_secret};
  const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
  const q=new URLSearchParams({client_id:c.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',scope:'mcp',resource});
  const html=await (await req('/authorize?'+q)).text();assert(html.includes('桌面操作申请权限'));
  const ticket=html.match(/name="ticket" value="([^"]+)"/)[1],pairing=await mintPairing(auth);
  const consent=await form('/consent',{ticket,pairing,...(desktop?{allow_desktop:'yes'}:{}),...(extended?{allow_extended:'yes'}:{}),...(managed?{allow_managed:'yes'}:{})},{Origin:origin});assert.equal(consent.status,200);
  const consentUrl=new URL((await consent.text()).match(/http-equiv="refresh" content="0;url=([^"]+)"/)[1].replaceAll('&amp;','&'));
  const tok=await form('/token',{...creds,grant_type:'authorization_code',code:consentUrl.searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect,resource});assert.equal(tok.status,200);const t=await tok.json();
  const mcp=async(method,params)=>{const r=await req('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+t.access_token,'X-DC-Desktop':'1'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});assert.equal(r.status,200);return (await r.json()).result;};
  assert.equal((await mcp('tools/list',{})).tools.length,count);
  const tool=(args)=>mcp('tools/call',{name:'request_device_desktop_action',arguments:{device_id:'mac',...args}});
  const open=await tool({action:'open_workspace'});assert.equal(!!open.isError,!desktop);
  if(desktop){const o=JSON.parse(open.content[0].text);assert.equal(o.status,'pending_local_approval');await service.decide(o.requestId,false);}
  if(desktop){
   for(const path of [null,'','.']){
    const response=await tool({action:'open_workspace',path});assert(!response.isError);
    const proposal=JSON.parse(response.content[0].text);assert.equal(proposal.status,'pending_local_approval');await service.decide(proposal.requestId,false);
   }
   const invalid=await tool({action:'open_workspace',path:'/Applications'});assert(invalid.isError);assert.equal(JSON.parse(invalid.content[0].text).error,'unexpected_path');
   const unknown=await tool({action:'open_workspace',command:'anything'});assert(unknown.isError);assert.equal(JSON.parse(unknown.content[0].text).error,'unexpected_arguments');
   if(extended){const bad=await tool({action:'capture_primary_screen'});assert(bad.isError);assert.equal(JSON.parse(bad.content[0].text).error,'invalid_capture_path');}
  }
  const screen=await tool({action:'capture_primary_screen',path:'new-screen.png'});assert.equal(!!screen.isError,!(desktop&&extended));
  if(desktop&&extended)await service.decide(JSON.parse(screen.content[0].text).requestId,false);
  assert.equal(calls.length,2);
  assert.equal((await form('/revoke',{...creds,token:t.refresh_token})).status,200);
 }
 console.log('PASS independent desktop consent, header spoof rejection, capture needs binary grant, 23-tool discovery');
}finally{if(ui)await ui.close();if(g)await g.close();await fs.rm(d,{recursive:true,force:true});}
