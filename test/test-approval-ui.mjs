import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {createWorkspaceService} from '../deploy/multi-client/device-workspace.mjs';
import {createApprovalUI} from '../deploy/multi-client/approval-ui.mjs';
const d=await fs.mkdtemp(path.join(os.tmpdir(),'dc-approval-'));
const workspace=path.join(d,'share'),approvalDirectory=path.join(d,'approvals');
await fs.mkdir(workspace,{mode:0o700});await fs.mkdir(approvalDirectory,{mode:0o700});
const service=await createWorkspaceService({workspace,approvalDirectory});
const ui=await createApprovalUI({service});let browser;
try{
 const p=await service.requestWrite('fixture',{operation:'create',path:'example.txt',content:'synthetic approval fixture <script>not executable</script>'});
 const auth={Authorization:'Bearer '+ui.token};
 assert.equal((await fetch(ui.url+'/api/pending')).status,401);
 assert.equal((await fetch(ui.url+'/api/pending',{headers:{...auth,Origin:'https://attacker.example'}})).status,403);
 const q=await (await fetch(ui.url+'/api/request?id='+p.requestId,{headers:auth})).json();
 const decide=(data,origin=ui.url)=>fetch(ui.url+'/api/decision',{method:'POST',headers:{...auth,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
 assert.equal((await decide({id:p.requestId,digest:q.digest,action:'approve',confirmation:'incorrect'})).status,400);
 assert.equal((await decide({id:p.requestId,digest:'bad',action:'approve',confirmation:p.requestId.slice(-8)})).status,409);
 await assert.rejects(fs.stat(path.join(workspace,'example.txt')));
 if(process.env.DC_BROWSER_EXECUTABLE){
  const {default:puppeteer}=await import('puppeteer');
  browser=await puppeteer.launch({headless:true,executablePath:process.env.DC_BROWSER_EXECUTABLE,userDataDir:path.join(d,'browser')});
  const page=await browser.newPage();
  await page.goto(ui.url+'/#'+ui.token,{waitUntil:'networkidle0'});
  await page.waitForSelector('#list article button');
  await page.click('#list article button');
  await page.waitForFunction(()=>document.getElementById('detail').hidden===false);
  assert.equal(await page.$eval('#content',e=>e.textContent),q.request.content);
  await page.type('#confirm',p.requestId.slice(-8));await page.click('#approve');
  await page.waitForFunction(()=>document.getElementById('msg').textContent.includes('completed'),{timeout:8000});
  // The server requires the exact Origin on decision POST, and the real browser write succeeded.
  console.log('PASS real browser local approval, literal text rendering and explicit confirmation');
 }else{
  const r=await decide({id:p.requestId,digest:q.digest,action:'approve',confirmation:p.requestId.slice(-8)});
  assert.equal(r.status,200);assert.equal((await r.json()).status,'completed');
 }
 assert.equal((await service.read('example.txt')).text,q.request.content);
 console.log('PASS private approval UI authentication, cross-origin rejection, immutable preview and write');
}finally{if(browser)await browser.close();await ui.close();await fs.rm(d,{recursive:true,force:true});}
