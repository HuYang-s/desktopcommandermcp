import assert from 'node:assert/strict';
import os from 'node:os';import path from 'node:path';import {promises as fs} from 'node:fs';
import {createLocalWindowSession} from '../deploy/multi-client/local-windows.mjs';
import {createApprovalUI} from '../deploy/multi-client/approval-ui.mjs';
import {createWorkspaceService} from '../deploy/multi-client/device-workspace.mjs';
import {dispatchWorkspace} from '../deploy/multi-client/private-workspace-rpc.mjs';
const d=await fs.mkdtemp(path.join(os.tmpdir(),'dc-window-ui-')),workspace=path.join(d,'share'),approvalDirectory=path.join(d,'approval');
await fs.mkdir(workspace,{mode:0o700});await fs.mkdir(approvalDirectory,{mode:0o700});
const calls=[],provider=async(op,target)=>{if(op==='list')return [{pid:1234,identity:'123456',name:'Fixture <script>',frontmost:true}];calls.push(target);return {requested:true};};
const session=createLocalWindowSession({provider}),s=await createWorkspaceService({workspace,approvalDirectory});
const ui=await createApprovalUI({service:s,windowSession:session});let browser;
try{
 const auth={Authorization:'Bearer '+ui.token};
 const get=async()=>{const r=await fetch(ui.url+'/api/windows',{headers:auth});assert.equal(r.status,200);return (await r.json()).rows[0];};
 const post=(id,confirmation,extra={})=>fetch(ui.url+'/api/window-activate',{method:'POST',headers:{...auth,Origin:ui.url,'Content-Type':'application/json',...extra},body:JSON.stringify({id,confirmation})});
 assert.equal((await fetch(ui.url+'/api/windows')).status,401);
 const first=await get(),second=await get();assert.notEqual(first.id,second.id);assert(!('identity' in second));
 assert.equal((await post(first.id,first.id.slice(-8))).status,400);
 assert.equal((await post(second.id,'bad')).status,400);
 assert.equal((await post(second.id,second.id.slice(-8),{Origin:'https://evil.example'})).status,403);
 assert.equal(calls.length,0);
 await assert.rejects(dispatchWorkspace(s,'fixture','localWindows',{}));
 if(process.env.DC_BROWSER_EXECUTABLE){
  const {default:puppeteer}=await import('puppeteer');
  browser=await puppeteer.launch({headless:true,executablePath:process.env.DC_BROWSER_EXECUTABLE,userDataDir:path.join(d,'browser')});
  const page=await browser.newPage();await page.goto(ui.url+'/#'+ui.token,{waitUntil:'networkidle0'});
  await page.click('#windows-load');await page.waitForSelector('#windows-list article button');
  assert((await page.$eval('#windows-list',e=>e.textContent)).includes('Fixture <script>'));
  assert.equal(await page.$$eval('#windows-list script',x=>x.length),0);
  const label=await page.$eval('#windows-list button',e=>e.textContent);await page.click('#windows-list button');await page.type('#window-confirm',label.slice(-8));await page.click('#window-activate');
  await page.waitForFunction(()=>document.getElementById('msg').textContent.includes('系统接受激活请求'));
  console.log('PASS browser window inventory, literal names, explicit selection and activation');
 }else{assert.equal((await post(second.id,second.id.slice(-8))).status,200);}
 const propose=(task,path)=>fetch(ui.url+'/api/local-task',{method:'POST',headers:{...auth,Origin:ui.url,'Content-Type':'application/json'},body:JSON.stringify({task,path})});
 assert.equal((await propose('shell','bad.txt')).status,400);
 assert.equal((await propose('system_inventory','../bad.txt')).status,400);
 await assert.rejects(dispatchWorkspace(s,'fixture','local-task',{}));
 const proposal=await propose('system_inventory','local-test.txt');assert.equal(proposal.status,200);
 const job=await proposal.json();assert.equal(job.status,'pending_local_approval');
 const review=await s.inspect(job.requestId);assert.equal(review.actor,'local-operator');
 await assert.rejects(fs.stat(path.join(workspace,'local-test.txt')));
 await s.decide(job.requestId,true);await s.runNextManagedJob();
 const result=await s.managedStatus('local-operator',job.requestId);assert.equal(result.status,'completed');
 assert.equal(JSON.parse((await s.read('local-test.txt')).text).task,'system_inventory');
 console.log('PASS local task template validation, explicit approval, actual subprocess and report');
 assert.deepEqual(calls,[{pid:1234,identity:'123456'}]);assert.equal((await post(second.id,second.id.slice(-8))).status,400);
 const expired=createLocalWindowSession({provider,ttl:0}),e=(await expired.list()).rows[0];await assert.rejects(expired.activate(e.id,e.id.slice(-8)));
 console.log('PASS local-only access, stale identity and replay rejection, exact confirmation');
}finally{if(browser)await browser.close();await ui.close();await fs.rm(d,{recursive:true,force:true});}
