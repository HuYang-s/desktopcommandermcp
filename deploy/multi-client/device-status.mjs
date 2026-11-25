// Fixed-schema device telemetry; no remote shell, arbitrary command or file access.
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const exec=promisify(execFile);
const MAX=16384, TTL=90_000;
const string=(x,n=160)=>typeof x==='string'?x.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,n):'';
const integer=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const sig=(key,body)=>createHmac('sha256',key).update(body).digest('hex');
const safeEqual=(a,b)=>typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const validKey=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const privateIP=x=>typeof x==='string'&&/^100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.(?:\d{1,3})\.(?:\d{1,3})$/.test(x)&&x.split('.').every(p=>Number(p)<=255);
export function sanitizeSnapshot(s){
 if(!s||!['win32','darwin','linux'].includes(s.platform)||!Number.isSafeInteger(s.sampledAt))throw Error('Invalid device report');
 return {sampledAt:s.sampledAt,platform:s.platform,osRelease:string(s.osRelease),architecture:string(s.architecture,32),cpuModel:string(s.cpuModel),logicalCpus:integer(s.logicalCpus),memoryBytes:integer(s.memoryBytes),freeMemoryBytes:integer(s.freeMemoryBytes),diskTotalBytes:integer(s.diskTotalBytes),diskFreeBytes:integer(s.diskFreeBytes),nodeVersion:string(s.nodeVersion,32),gpus:Array.isArray(s.gpus)?s.gpus.slice(0,8).map(x=>string(x,120)):[]};
}
export async function collectSnapshot(workspace){
 let gpus=[];
 try{
  if(process.platform==='darwin'){
   const {stdout}=await exec('/usr/sbin/system_profiler',['SPDisplaysDataType','-json'],{timeout:8000,maxBuffer:256*1024});
   gpus=(JSON.parse(stdout).SPDisplaysDataType??[]).map(x=>x.sppci_model??x._name??'');
  }else if(process.platform==='win32'){
   const shell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
   const {stdout}=await exec(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_VideoController | ForEach-Object {$_.Name}'],{windowsHide:true,timeout:8000,maxBuffer:65536});
   gpus=stdout.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  }
 }catch{}
 const disk=await fs.statfs(workspace);
 return sanitizeSnapshot({sampledAt:Date.now(),platform:process.platform,osRelease:os.release(),architecture:os.arch(),cpuModel:os.cpus()[0]?.model,logicalCpus:os.cpus().length,memoryBytes:os.totalmem(),freeMemoryBytes:os.freemem(),diskTotalBytes:disk.blocks*disk.bsize,diskFreeBytes:disk.bavail*disk.bsize,nodeVersion:process.version,gpus});
}
export function createDeviceRegistry({localId='mac',localLabel='Mac',remoteId='windows',remoteLabel='Windows'}={}){
 const entries=new Map([[localId,{label:localLabel}],[remoteId,{label:remoteLabel}]]);
 return {update(id,s,now=Date.now()){const entry=entries.get(id);if(!entry)throw Error('Unknown device');const clean=sanitizeSnapshot(s);if(Math.abs(clean.sampledAt-now)>TTL||entry.snapshot&&clean.sampledAt<=entry.snapshot.sampledAt)throw Error('Stale or replayed report');entry.snapshot=clean;entry.receivedAt=now;},
 list(now=Date.now()){return [...entries].map(([id,e])=>({id,label:e.label,online:!!e.snapshot&&now-e.receivedAt<TTL,lastSeen:e.receivedAt?new Date(e.receivedAt).toISOString():null}));},
 get(id,now=Date.now()){const e=entries.get(id);if(!e)throw Error('Unknown device');return {...this.list(now).find(x=>x.id===id),snapshot:e.snapshot&&now-e.receivedAt<TTL?e.snapshot:null};}};
}
export async function createReceiver({bind,port=8769,key,registry,remoteId='windows',expectedPeer,test=false}){
 if(!(privateIP(bind)||test&&bind==='127.0.0.1')||!validKey(key)||!(privateIP(expectedPeer)||test&&expectedPeer==='127.0.0.1'))throw Error('Private Tailscale addresses and random key required');
 let inFlight=0;
 const server=http.createServer(async(req,res)=>{
  const done=(status)=>{res.writeHead(status,{'Cache-Control':'no-store'});res.end();};
  if(req.socket.remoteAddress!==expectedPeer||req.headers.host!==bind+':'+server.address().port||req.url!=='/report'||req.method!=='POST'||req.headers.origin!==undefined)return done(403);
  if(inFlight>=4)return done(429);inFlight++;
  try{
   const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>MAX)return done(413);chunks.push(c);}
   const body=Buffer.concat(chunks);
   if(!safeEqual(req.headers['x-dc-signature'],sig(key,body)))return done(401);
   const d=JSON.parse(body.toString('utf8'));if(d.id!==remoteId)return done(403);
   registry.update(remoteId,d.snapshot);return done(204);
  }catch{return done(400);}finally{inFlight--;}
 });
 server.requestTimeout=10000;server.headersTimeout=5000;server.maxConnections=8;
 await new Promise((r,j)=>{server.once('error',j);server.listen(port,bind,r);});
 return {server,url:'http://'+bind+':'+server.address().port+'/report',close:()=>new Promise(r=>server.close(r))};
}
export async function sendReport({url,key,id='windows',snapshot,test=false}){
 const u=new URL(url);
 if(u.protocol!=='http:'||u.pathname!=='/report'||u.search||u.hash||u.username||u.password||!(privateIP(u.hostname)||test&&u.hostname==='127.0.0.1')||!validKey(key))throw Error('Invalid private receiver');
 const body=Buffer.from(JSON.stringify({id,snapshot:sanitizeSnapshot(snapshot)}));
 const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-DC-Signature':sig(key,body)},body,redirect:'error',signal:AbortSignal.timeout(8000)});
 if(r.status!==204)throw Error('Report rejected: '+r.status);
}
export async function readAgentConfig(filename){
 const stat=await fs.lstat(filename);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8192||(process.platform!=='win32'&&(stat.mode&0o077)!==0))throw Error('Agent config must be a private regular file');
 const d=JSON.parse(await fs.readFile(filename,'utf8'));if(!validKey(d.key))throw Error('Invalid agent key');return d;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const c=await readAgentConfig(process.env.DC_DEVICE_AGENT_CONFIG);
 let running=false;
 async function tick(){if(running)return;running=true;try{await sendReport({...c,snapshot:await collectSnapshot(c.workspace)});console.error('Device report sent');}catch(e){console.error('Device report failed: '+e.message);}finally{running=false;}}
 await tick();setInterval(tick,25000);
}
