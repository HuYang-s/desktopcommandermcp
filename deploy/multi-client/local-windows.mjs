// Local-only application/window discovery. No remote MCP route, titles, contents,
// keyboard injection, arbitrary executable paths, or force-focus bypass.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
const exec=promisify(execFile);
async function invoke(operation,target){
 const env={...process.env};
 let file,args;
 if(process.platform==='darwin'){
  file='/usr/bin/osascript';
  args=['-l','JavaScript',fileURLToPath(new URL('local-window-mac.js',import.meta.url)),operation,...(target?[String(target.pid),target.identity]:[])];
 }else if(process.platform==='win32'){
  file=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  args=['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('local-window-win.ps1',import.meta.url)),operation];
  if(target){env.DC_LOCAL_TARGET_PID=String(target.pid);env.DC_LOCAL_TARGET_ID=target.identity;}
 }else throw Error('Unsupported platform');
 const {stdout}=await exec(file,args,{timeout:10000,maxBuffer:256*1024,windowsHide:true,shell:false,env});
 return JSON.parse(stdout);
}
export function createLocalWindowSession({provider=invoke,ttl=60000}={}){
 let snapshot=new Map(),generation=0,expires=0;
 return {
  async list(){
   const g=++generation;const raw=await provider('list');
   if(!Array.isArray(raw))throw Error('Invalid window inventory');
   if(g!==generation)throw Error('Inventory superseded');
   snapshot=new Map();expires=Date.now()+ttl;
   const rows=[];
   for(const r of raw.slice(0,200)){
    if(!Number.isSafeInteger(r.pid)||r.pid<=0||typeof r.identity!=='string'||!/^\d+(?:--?\d+)?$/.test(r.identity)||typeof r.name!=='string')continue;
    const id=randomBytes(16).toString('hex');
    const name=r.name.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,120);
    snapshot.set(id,{pid:r.pid,identity:r.identity});
    rows.push({id,pid:r.pid,name,frontmost:r.frontmost===true});
   }
   return {platform:process.platform,expiresAt:expires,rows,scope:process.platform==='darwin'?'regular applications':'visible main windows'};
  },
  async activate(id,confirmation){
   if(typeof id!=='string'||confirmation!==id.slice(-8)||Date.now()>=expires||!snapshot.has(id))throw Error('Invalid or stale local selection');
   const target=snapshot.get(id);snapshot.clear();generation++;expires=0;
   const r=await provider('activate',target);
   return {status:r?.requested===true?'activation_requested':'activation_not_confirmed'};
  }
 };
}
export async function listLocalWindows(){return createLocalWindowSession().list();}
