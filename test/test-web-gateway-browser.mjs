// Real Chromium form navigation regression; uses synthetic data and aborts the vendor callback.
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomBytes,createHash } from 'node:crypto';
import puppeteer from 'puppeteer';
import { createWebGateway,mintPairing,filePairingConsumer } from '../deploy/multi-client/web-gateway.mjs';
const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'dc-browser-'));
const workspace=path.join(fixture,'share'),state=path.join(fixture,'state');
await fs.mkdir(workspace);await fs.writeFile(path.join(workspace,'demo.txt'),'browser fixture');
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
const origin='http://127.0.0.1:'+port,resource=origin+'/mcp';
const events=[];
const g=await createWebGateway({workspace,publicOrigin:origin,port,consumePairing:filePairingConsumer(state),audit:(event)=>events.push(event)});
let browser;
try{
  browser=await puppeteer.launch({headless:true,executablePath:process.env.DC_BROWSER_EXECUTABLE||undefined,userDataDir:path.join(fixture,'browser')});
  for(const [name,callback] of [['Gemini','https://oauth-redirect.googleusercontent.com/r/dc-browser-fixture'],['Claude','https://claude.ai/api/mcp/auth_callback']]){
    const registered=await fetch(origin+'/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[callback],token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
    assert.equal(registered.status,201);const client=await registered.json();
    const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
    const query=new URLSearchParams({client_id:client.client_id,redirect_uri:callback,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state:'browser-fixture',scope:'mcp',resource});
    const page=await browser.newPage();let observedOrigin,callbackUrl,consentStatus;
    await page.setRequestInterception(true);
    page.on('request',req=>{
      const url=new URL(req.url());
      if(url.origin===origin){
        if(url.pathname==='/consent'&&req.method()==='POST')observedOrigin=req.headers().origin;
        void req.continue().catch(()=>{});
      }else{
        if(url.origin+url.pathname===callback)callbackUrl=url;
        void req.abort().catch(()=>{});
      }
    });
    page.on('response',res=>{if(new URL(res.url()).pathname==='/consent')consentStatus=res.status();});
    const result=await page.goto(origin+'/authorize?'+query,{waitUntil:'domcontentloaded'});assert.equal(result.status(),200);
    const code=await mintPairing(state);
    await page.type('input[name=pairing]',code);
    await Promise.allSettled([page.waitForNavigation({timeout:8000}),page.click('button[type=submit]')]);
    for(let i=0;i<40&&!callbackUrl;i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(observedOrigin,origin,'browser must send same-origin consent header');
    assert.equal(consentStatus,name==='Gemini'?200:303);
    assert(callbackUrl,'browser must navigate to the validated callback');
    assert.equal(callbackUrl.searchParams.get('state'),'browser-fixture');
    const tokenRes=await fetch(origin+'/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:client.client_id,client_secret:client.client_secret,grant_type:'authorization_code',code:callbackUrl.searchParams.get('code'),code_verifier:verifier,redirect_uri:callback,resource})});
    assert.equal(tokenRes.status,200);
    const tokens=await tokenRes.json();
    const revoke=await fetch(origin+'/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:client.client_id,client_secret:client.client_secret,token:tokens.refresh_token})});assert.equal(revoke.status,200);
    await page.close();
    console.log('PASS '+name+' real browser form Origin, 303 callback, PKCE token and revocation');
  }
  assert(!events.some(e=>e.startsWith('origin_rejected')));
}finally{if(browser)await browser.close();await g.close();await fs.rm(fixture,{recursive:true,force:true});}
