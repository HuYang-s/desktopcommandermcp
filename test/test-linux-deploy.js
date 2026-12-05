import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {runIfMain,skip} from './helpers/run-if-main.js';

export default async function run(){
  if(process.platform!=='linux')return skip('Linux launcher and procfs checks require Linux.');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dc-linux-deploy-'));
  const id='tunnel_linux_test';
  const launch=fileURLToPath(new URL('../deploy/linux/linux-tunnel.mjs',import.meta.url));
  const dir=path.join(tmp,'com.desktopcommandermcp.tunnel');
  const file=path.join(dir,id+'.key');
  const fake=path.join(tmp,'tunnel-client');
  const env={...process.env,XDG_CONFIG_HOME:tmp,TUNNEL_CLIENT:fake};
  delete env.CONTROL_PLANE_API_KEY;
  const call=(action,opts={})=>spawnSync(process.execPath,[launch,action,id],{env,encoding:'utf8',timeout:10000,...opts});
  const check=(r,pattern)=>{assert.equal(r.status,0,r.stderr);assert.match(r.stdout,pattern)};
  try{
    check(call('status'),/No API key is saved/);
    assert.equal(fs.statSync(dir).mode&0o777,0o700);
    const key='synthetic-only-test-key';
    check(call('save',{input:key+'\n'}),/An API key is saved/);
    assert.equal(fs.statSync(file).mode&0o777,0o600);
    assert.equal(fs.readFileSync(file,'utf8'),key+'\n');
    assert.doesNotMatch(call('status').stdout,/synthetic-only/);
    assert.notEqual(call('save',{input:'bad key\n'}).status,0);
    assert.equal(fs.readFileSync(file,'utf8'),key+'\n');
    fs.chmodSync(file,0o644);
    assert.notEqual(call('status').status,0);
    fs.chmodSync(file,0o600);
    check(call('delete'),/No API key is saved/);
    const target=path.join(tmp,'target');
    fs.writeFileSync(target,'unchanged');
    fs.symlinkSync(target,file);
    assert.notEqual(call('save',{input:key+'\n'}).status,0);
    assert.equal(fs.readFileSync(target,'utf8'),'unchanged');
    fs.unlinkSync(file);
    check(call('save',{input:key+'\n'}),/An API key is saved/);
    fs.writeFileSync(fake, '#!/usr/bin/env node\n'+
      "const fs=require('fs'); const a=process.argv.slice(2); if(!a[2].endsWith('.yaml'))process.exit(3); const p=JSON.parse(fs.readFileSync(a[2],'utf8')); "+
      "if(process.env.CONTROL_PLANE_API_KEY!=='synthetic-only-test-key'||p.control_plane.api_key!=='env:CONTROL_PLANE_API_KEY'||p.health.listen_addr!=='127.0.0.1:0'||p.control_plane.base_url!=='https://api.openai.com'||!p.mcp.commands[0].command.includes('--offline-startup')||JSON.stringify(p).includes('synthetic-only-test-key'))process.exit(2); "+
      "console.log(a[0]==='run'?'fixture run passed':'fixture doctor passed');\n",{mode:0o700});
    check(call('validate'),/preflight passed/);
    check(call('start'),/fixture run passed/);
    assert.equal(fs.readdirSync(dir).filter(x=>x.endsWith('.yaml')||x.endsWith('.json')).length,0);
    assert.notEqual(call('start',{env:{...env,CONTROL_PLANE_BASE_URL:'https://example.invalid'}}).status,0);
    check(call('delete'),/No API key is saved/);
    console.log('Linux credentials: mode, symlink rejection, invalid input, profile and sanitized launch PASS.');
    // A separate loopback owner and an unrelated PID must not be conflated.
    const listener=createServer();
    await new Promise((resolve,reject)=>listener.listen(0,'127.0.0.1',resolve).once('error',reject));
    try{
      const port=listener.address().port;
      const result=spawnSync(process.execPath,[fileURLToPath(new URL('../deploy/check-tunnel-health.mjs',import.meta.url)),'--client',fake,'--port',String(port),'--pid',String(process.pid+10000000)],{encoding:'utf8',timeout:5000,env});
      assert.equal(result.status,1);
      assert.match(result.stderr,/does not own/);
    }finally{listener.close()}
    console.log('Linux PID mismatch rejection PASS.');
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
runIfMain(import.meta.url,run);
