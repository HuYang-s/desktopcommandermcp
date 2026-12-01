// Dedicated workspaces only. All mutations need a local operator on the target device.
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import {collectMetrics,listProcesses,listInstalledApps} from './device-diagnostics.mjs';
import {executeManagedTask,managedTasks} from './managed-jobs.mjs';
import {performDesktopAction,desktopActions,DesktopCaptureUnavailable} from './desktop-actions.mjs';

const MAX=128*1024, WRITE_MAX=24*1024, TTL=10*60*1000, RETAIN=24*60*60*1000;
const denied=/^(?:\..*|.*(?:credential|secret|token|password|private[-_]?key).*)$/i;
const readExt=/\.(?:txt|md|csv|tsv|json|xml|yaml|yml|log|py|js|ts|tsx|rs|c|cpp|h|html|css|toml|ini)$/i;
const writeExt=/\.(?:txt|md|csv|tsv)$/i;
const binaryExt=/\.(?:pdf|png|jpe?g|webp|docx|xlsx|pptx)$/i;
const FILE_MAX=8*1024*1024, CHUNK=24*1024;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const actorOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const sha=b=>createHash('sha256').update(b).digest('hex');
function parts(v){
 if(typeof v!=='string'||v.length>512||v.includes('\\')||v.includes(':')||path.isAbsolute(v))throw Error('Use a relative path');
 if(v==='.')return [];
 const p=v.split('/');
 if(p.some(x=>!x||x==='.'||x==='..'||/[. ]$/.test(x)||denied.test(x)||/[\x00-\x1f\x7f]/.test(x)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x)))throw Error('Path denied');
 return p;
}
function inside(root,p){const r=path.relative(root,p);return r===''||!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);}
async function rootDirectory(v,privateDir=false){
 if(typeof v!=='string'||!path.isAbsolute(v))throw Error('Absolute dedicated directory required');
 const st=await fs.lstat(v),real=await fs.realpath(v);
 if(st.isSymbolicLink()||!st.isDirectory()||real===path.parse(real).root||real===await fs.realpath(os.homedir()))throw Error('Not a dedicated directory');
 if(privateDir&&process.platform!=='win32'&&((st.mode&0o077)!==0||st.uid!==process.getuid()))throw Error('Private state permissions required');
 return real;
}
async function resolve(root,value,missing=false){
 let p=root;const pp=parts(value);
 for(let i=0;i<pp.length;i++){
  p=path.join(p,pp[i]);let st;
  try{st=await fs.lstat(p);}catch(e){if(missing&&i===pp.length-1&&e.code==='ENOENT')return p;throw e;}
  if(st.isSymbolicLink()||i<pp.length-1&&!st.isDirectory())throw Error('Links and non-directory parents denied');
 }
 if(!inside(root,await fs.realpath(p)))throw Error('Outside workspace');
 return p;
}
async function read(root,p){
 const f=await resolve(root,p);
 if(!readExt.test(f))throw Error('Unsupported file type');
 const h=await fs.open(f,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
  const s=await h.stat();if(!s.isFile()||s.nlink!==1||s.size>MAX)throw Error('Not a supported regular file');
  const buffer=Buffer.alloc(MAX+1);let bytesRead=0;while(bytesRead<buffer.length){const n=await h.read(buffer,bytesRead,buffer.length-bytesRead,bytesRead);if(!n.bytesRead)break;bytesRead+=n.bytesRead;}
  if(bytesRead>MAX||buffer.subarray(0,bytesRead).includes(0))throw Error('Not a small text file');
  const data=buffer.subarray(0,bytesRead);
  return {path:p,text:new TextDecoder('utf-8',{fatal:true}).decode(data),sha256:sha(data),bytes:bytesRead};
 }finally{await h.close();}
}
function binaryIdentity(stat) {
 return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function binary(root, p, cached) {
 const file = await resolve(root, p);
 if (!binaryExt.test(file)) throw Error('Unsupported binary file type');
 const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
 try {
  const before = await handle.stat({bigint: true});
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(FILE_MAX)) {
   throw Error('Binary file unavailable or too large');
  }
  const identity = binaryIdentity(before);
  if (cached?.identity === identity) return cached;
  const buffer = Buffer.alloc(Number(before.size) + 1);
  let length = 0;
  while (length < buffer.length) {
   const {bytesRead} = await handle.read(buffer, length, buffer.length - length, length);
   if (!bytesRead) break;
   length += bytesRead;
  }
  const after = await handle.stat({bigint: true});
  if (BigInt(length) !== before.size || binaryIdentity(after) !== identity) {
   throw Error('File changed during read');
  }
  const data = buffer.subarray(0, length);
  return {data, sha256: sha(data), bytes: length, identity};
 } finally {
  await handle.close();
 }
}
async function atomic(file,data){
 const temp=file+'.'+randomUUID()+'.tmp';let h;
 try{h=await fs.open(temp,'wx',0o600);await h.writeFile(data);await h.sync();await h.close();h=null;await fs.rename(temp,file);}
 finally{if(h)await h.close().catch(()=>{});await fs.unlink(temp).catch(()=>{});}
}
const validateRequest=(r)=>{
 if(!r||!uuid.test(r.id)||!actorOK(r.actor)||!Number.isSafeInteger(r.createdAt)||r.expiresAt!==r.createdAt+TTL||!parts(r.path).length)throw Error('Invalid operation');
 if(['create','replace'].includes(r.operation)){
  if(r.provenance&&(r.operation!=='create'||!['mac','windows'].includes(r.provenance.device)||!writeExt.test(r.provenance.path)||!parts(r.provenance.path).length||!/^[a-f0-9]{64}$/.test(r.provenance.sha256)||sha(r.content)!==r.provenance.sha256))throw Error('Invalid transfer provenance');
  if(typeof r.content!=='string'||Buffer.byteLength(r.content)>WRITE_MAX||r.content.includes('\0')||!writeExt.test(r.path)||r.operation==='replace'&&!/^[a-f0-9]{64}$/.test(r.expectedSha256)||r.operation==='create'&&r.expectedSha256!==null)throw Error('Invalid text write');
 }else if(r.operation==='mkdir'){
  if(r.content!==''||r.expectedSha256!==null)throw Error('Invalid directory request');
 }else if(r.operation==='copy'){
  if(r.content!==''||!writeExt.test(r.path)||!writeExt.test(r.source)||!parts(r.source).length||r.source===r.path||!/^[a-f0-9]{64}$/.test(r.expectedSha256))throw Error('Invalid copy request');
 }else if(r.operation==='copy_binary'){
  if(r.content!==''||!binaryExt.test(r.path)||!binaryExt.test(r.source)||!parts(r.source).length||r.source===r.path||path.extname(r.path).toLowerCase()!==path.extname(r.source).toLowerCase()||!/^[a-f0-9]{64}$/.test(r.expectedSha256))throw Error('Invalid binary copy');
 }else if(r.operation==='desktop_action'){
  if(r.content!==''||r.expectedSha256!==null||!desktopActions.includes(r.action)||r.action==='capture_primary_screen'&&!r.path.endsWith('.png')||r.action!=='capture_primary_screen'&&r.path!=='desktop-action')throw Error('Invalid desktop action');
 }else if(r.operation==='managed_task'){
  if(r.content!==''||!r.path.endsWith('.txt')||r.expectedSha256!==null||!managedTasks.includes(r.task))throw Error('Invalid managed task');
 }else if(r.operation==='diagnostic_report'){
  if(r.content!==''||!r.path.endsWith('.txt')||r.expectedSha256!==null||!['metrics','processes','apps'].includes(r.task))throw Error('Invalid diagnostic task');
 }else throw Error('Invalid operation');
 return r;
};
async function exclusiveFile(file,data){
 const temp=file+'.'+randomUUID()+'.tmp';let h;
 try{h=await fs.open(temp,'wx',0o600);await h.writeFile(data);await h.sync();await h.close();h=null;await fs.link(temp,file);}
 finally{if(h)await h.close().catch(()=>{});await fs.unlink(temp).catch(()=>{});}
}
async function nonexistent(file){try{await fs.lstat(file);throw Error('Destination exists');}catch(e){if(e.code!=='ENOENT')throw e;}}
export async function createWorkspaceService({workspace,approvalDirectory,desktopExecutor=performDesktopAction}){
 const root=await rootDirectory(workspace),state=await rootDirectory(approvalDirectory,true);
 if(inside(root,state)||inside(state,root))throw Error('Approval state must be separate from workspace');
 // One immutable file per service. Eviction only costs a reread.
 let snapshot;
 let expiryTimer;
 async function readSnapshot(p, actor) {
  const cached = snapshot?.path === p && snapshot.actor === actor ? snapshot.file : undefined;
  const file = await binary(root, p, cached);
  clearTimeout(expiryTimer);
  snapshot = {path: p, actor, file};
  expiryTimer = setTimeout(() => { snapshot = undefined; }, 60_000);
  expiryTimer.unref();
  return file;
 }
 const record=(id,suffix)=>{if(!uuid.test(id))throw Error('Invalid request ID');return path.join(state,id+'.'+suffix+'.json');};
 async function get(id,suffix){try{const p=record(id,suffix);const s=await fs.lstat(p);if(!s.isFile()||s.isSymbolicLink()||s.size>64*1024)throw Error('Invalid operation state');return JSON.parse(await fs.readFile(p,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 async function cleanup(enforceCapacity=false){
  const files=await fs.readdir(state);let pending=0,retained=0;
  for(const file of files){
   if(!/^[a-f0-9-]{36}\.(pending|claimed|result|queued|running|cancel)\.json$/i.test(file))continue;
   const p=path.join(state,file);let s;try{s=await fs.lstat(p);}catch(e){if(e.code==='ENOENT')continue;throw e;}
   if(!s.isFile()||s.isSymbolicLink())continue;
   const age=Date.now()-s.mtimeMs;
   if(age>RETAIN)await fs.unlink(p).catch(()=>{});
   else{retained++;if(file.endsWith('.pending.json')&&age<TTL||file.endsWith('.queued.json')||file.endsWith('.running.json'))pending++;}
  }
  if(enforceCapacity&&retained>=200)throw Error("Approval history capacity reached");
  return pending;
 }
 async function finishManaged(r,status,hash){
  await atomic(record(r.id,'result'),JSON.stringify({id:r.id,actor:r.actor,operation:r.operation,path:r.path,task:r.task,...(r.authorizationMode?{authorizationMode:r.authorizationMode}:{}),status,completedAt:Date.now(),...(hash?{sha256:hash}:{})}));
 }
 // Owner-controlled policy, outside the shared workspace. Never writable by MCP.
 const directFile=path.join(state,'direct-policy.json'),lastDirect=new Map();
 async function directPolicy(){
  try{
   const st=await fs.lstat(directFile);
   if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>2048||process.platform!=='win32'&&((st.mode&0o077)!==0||st.uid!==process.getuid()))return null;
   const d=JSON.parse(await fs.readFile(directFile,'utf8'));
   if(![1,2,3].includes(d.version)||!Array.isArray(d.actorHashes)||d.actorHashes.length<1||d.actorHashes.length>8||!d.actorHashes.every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))||!Number.isSafeInteger(d.expiresAt)||d.expiresAt<=Date.now()||d.expiresAt>Date.now()+7*24*60*60*1000)return null;
   return d;
  }catch{return null;}
 }
 async function eligible(r){
  if(r.actor==='local-operator')return null;
  const d=await directPolicy();
  if(!d||!d.actorHashes.includes(sha(r.actor)))return null;
  if(d.version===3 && r.operation!=='managed_task')return null;
  const kind=r.operation==='managed_task'&&managedTasks.includes(r.task)?'managed':
   r.operation==='desktop_action'&&['open_workspace','open_calculator'].includes(r.action)?'desktop':
   r.operation==='desktop_action'&&r.action==='capture_primary_screen'&&d.version===2?'capture':
   r.operation==='replace'&&d.version===2?'replace':
   ['create','mkdir','copy','copy_binary','diagnostic_report'].includes(r.operation)?'workspace':null;
  return kind?sha(r.actor)+':'+kind:null;
 }
 async function submit(service,r,extra={}){
  const k=await eligible(r);
  if(k){
   const recent=(lastDirect.get(k)??[]).filter(t=>Date.now()-t<60000);
   if(recent.length>=(k.endsWith(':capture')?1:6))throw Error('Direct operation rate limited');
   lastDirect.set(k,[...recent,Date.now()]);
   r.authorizationMode='preauthorized';
  }
  await atomic(record(r.id,'pending'),JSON.stringify(r));
  const pending={requestId:r.id,status:'pending_local_approval',expiresAt:new Date(r.expiresAt).toISOString(),operation:r.operation,path:r.path,...extra};
  if(!k)return pending;
  // Recheck local policy before claiming the newly created, exact allowlisted request.
  if(!await eligible(r))return pending;
  const result=await service.decide(r.id,true,sha(JSON.stringify(r)));
  return {...pending,...result,authorizationMode:'preauthorized'};
 }
 let creating=false;
 return {
  async list(p='.',includeBinary=false){
   const f=await resolve(root,p),d=await fs.opendir(f),entries=[];let scanned=0,truncated=false;
   for await(const e of d){
    if(++scanned>2000||entries.length>=200){truncated=true;break;}
    try{parts(e.name);}catch{continue;}
    if(e.isSymbolicLink())continue;
    if(e.isDirectory()||e.isFile()&&(readExt.test(e.name)||includeBinary&&binaryExt.test(e.name)))entries.push({name:e.name,type:e.isDirectory()?'directory':'file'});
   }
   return {path:p,entries,truncated};
  },
  read:p=>read(root,p),
  async search(p,query){
   if(typeof query!=='string'||!query.trim()||query.length>120||/[\x00-\x1f]/.test(query))throw Error('Invalid search text');
   const q=query.toLowerCase(),start=await resolve(root,p);
   const stack=[{real:start,rel:p==='.'?'':p,depth:0}];let scanned=0,files=0,bytes=0;const matches=[];
   while(stack.length&&scanned<1000&&files<100&&bytes<2*1024*1024&&matches.length<50){
    const d=stack.pop(),dir=await fs.opendir(d.real);
    for await(const e of dir){
     if(++scanned>1000||files>=100||bytes>=2*1024*1024||matches.length>=50)break;
     try{parts(e.name);}catch{continue;}
     const rel=d.rel?d.rel+'/'+e.name:e.name;
     if(e.isSymbolicLink())continue;
     if(e.isDirectory()&&d.depth<4){stack.push({real:await resolve(root,rel),rel,depth:d.depth+1});continue;}
     if(!e.isFile()||!readExt.test(e.name))continue;
     files++;let v;try{v=await read(root,rel);}catch{continue;}
     bytes+=v.bytes;const lines=v.text.split(/\r?\n/);
     for(let i=0;i<lines.length&&matches.length<50;i++)if(lines[i].toLowerCase().includes(q))matches.push({path:rel,line:i+1,text:lines[i].slice(0,240)});
    }
   }
   return {matches,scannedFiles:files,bounded:true};
  },
  async binaryInfo(p,actor){const f=await readSnapshot(p,actor);return {path:p,bytes:f.bytes,sha256:f.sha256,chunkBytes:CHUNK};},
  async binaryChunk(p,offset,expected,actor){
   if(!Number.isSafeInteger(offset)||offset<0||!/^[a-f0-9]{64}$/.test(expected))throw Error('Invalid chunk request');
   const f=await readSnapshot(p,actor);
   if(f.sha256!==expected||offset>f.bytes)throw Error('File changed or offset invalid');
   const end=Math.min(offset+CHUNK,f.bytes);
   return {path:p,offset,nextOffset:end,eof:end===f.bytes,sha256:f.sha256,base64:f.data.subarray(offset,end).toString('base64')};
  },
  async cancel(actor,id){
   if(!actorOK(actor))throw Error('Invalid actor');
   const r=await this.inspect(id);if(r.actor!==actor)throw Error('Request not found');
   await fs.rename(record(id,'pending'),record(id,'claimed'));
   await atomic(record(id,'result'),JSON.stringify({id,actor,operation:r.operation,path:r.path,...(r.task?{task:r.task}:{}),...(r.authorizationMode?{authorizationMode:r.authorizationMode}:{}),status:'cancelled',completedAt:Date.now()}));
   await fs.unlink(record(id,'claimed')).catch(()=>{});
   return {requestId:id,status:'cancelled'};
  },
  async history(actor,limit){
   if(!actorOK(actor)||!Number.isInteger(limit)||limit<1||limit>50)throw Error('Invalid history query');
   await cleanup();const results=[];
   for(const file of await fs.readdir(state)){
    if(!file.endsWith('.result.json'))continue;
    const id=file.slice(0,-12);if(!uuid.test(id))continue;
    const r=await get(id,'result');if(r?.actor===actor)results.push({requestId:id,status:r.status,completedAt:r.completedAt,operation:r.operation??null,path:r.path??null});
   }
   return {results:results.sort((a,b)=>b.completedAt-a.completedAt).slice(0,limit)};
  },
  metrics:()=>collectMetrics(root),
  processes:limit=>listProcesses(limit),
  apps:(limit,offset)=>listInstalledApps(limit,offset),
  async requestAction(actor,args){
   if(creating)throw Error('Approval queue busy');creating=true;
   try{
    const createdAt=Date.now(),r=validateRequest({id:randomUUID(),actor,createdAt,expiresAt:createdAt+TTL,operation:args.operation,path:args.path,content:'',expectedSha256:args.expected_sha256??null,...(args.source?{source:args.source}:{}),...(args.task?{task:args.task}:{})});
    if(!['mkdir','copy','copy_binary','diagnostic_report','managed_task'].includes(r.operation))throw Error('Invalid action');
    if(await cleanup(true)>=20)throw Error('Too many pending requests');
    await nonexistent(await resolve(root,r.path,true));
    if(r.operation==='copy'&&(await read(root,r.source)).sha256!==r.expectedSha256)throw Error('Source changed');
    if(r.operation==='copy_binary'&&(await binary(root,r.source)).sha256!==r.expectedSha256)throw Error('Source changed');
    return await submit(this,r);
   }finally{creating=false;}
  },
  async requestDesktop(actor,args){
   if(creating)throw Error('Approval queue busy');creating=true;
   try{
    if(!desktopActions.includes(args.action)||args.action==='capture_primary_screen'&&typeof args.path!=='string'||args.action!=='capture_primary_screen'&&args.path!==undefined)throw Error('Invalid desktop action');
    const createdAt=Date.now(),r=validateRequest({id:randomUUID(),actor,createdAt,expiresAt:createdAt+TTL,operation:'desktop_action',action:args.action,path:args.path??'desktop-action',content:'',expectedSha256:null});
    if(await cleanup(true)>=20)throw Error('Too many pending requests');
    if(r.action==='capture_primary_screen')await nonexistent(await resolve(root,r.path,true));
    return await submit(this,r,{action:r.action});
   }finally{creating=false;}
  },
  async requestWrite(actor,args,provenance){
   if(!['create','replace'].includes(args.operation))throw Error('Invalid text write operation');
   if(creating)throw Error('Approval queue busy');creating=true;
   try{
    const createdAt=Date.now(),r=validateRequest({id:randomUUID(),actor,createdAt,expiresAt:createdAt+TTL,operation:args.operation,path:args.path,content:args.content,expectedSha256:args.expected_sha256??null,...(provenance?{provenance}:{})});
    if(await cleanup(true)>=20)throw Error('Too many pending requests');
    const f=await resolve(root,r.path,r.operation==='create');
    if(r.operation==='create'){try{await fs.lstat(f);throw Error('Destination exists');}catch(e){if(e.code!=='ENOENT')throw e;}}
    else if((await read(root,r.path)).sha256!==r.expectedSha256)throw Error('File changed; read again before proposing an edit');
    return await submit(this,r);
   }finally{creating=false;}
  },
  async managedStatus(actor,id){
   if(!actorOK(actor))throw Error('Invalid actor');
   for(const suffix of ['result','running','queued','claimed','pending']){
    const r=await get(id,suffix);
    if(r?.actor===actor&&r.operation==='managed_task'){
     const status=suffix==='result'?r.status:suffix==='running'?(await get(id,'cancel')?'cancel_requested':'running'):suffix==='queued'?'queued':suffix==='claimed'?'execution_uncertain':r.expiresAt<Date.now()?'expired':'pending_local_approval';
     return {requestId:id,status,task:r.task??null,path:r.path,...(r.sha256?{sha256:r.sha256}:{})};
    }
   }
   throw Error('Managed task not found');
  },
  async cancelManaged(actor,id){
   const current=await this.managedStatus(actor,id);
   if(current.status==='pending_local_approval')return this.cancel(actor,id);
   if(current.status==='queued'){
    const r=await get(id,'queued');
    if(!r||r.actor!==actor)return this.managedStatus(actor,id);
    try{await fs.rename(record(id,'queued'),record(id,'claimed'));}
    catch(e){if(e.code==='ENOENT')return this.managedStatus(actor,id);throw e;}
    await finishManaged(r,'cancelled');await fs.unlink(record(id,'claimed')).catch(()=>{});
    return {requestId:id,status:'cancelled'};
   }
   if(current.status==='running'||current.status==='cancel_requested'){
    await atomic(record(id,'cancel'),JSON.stringify({id,actor}));
    return {requestId:id,status:'cancel_requested'};
   }
   return current;
  },
  async recoverManagedJobs(){
   for(const f of await fs.readdir(state)){
    if(!f.endsWith('.running.json'))continue;
    const id=f.slice(0,-13);if(!uuid.test(id))continue;
    const r=await get(id,'running');if(!r||r.operation!=='managed_task')continue;
    if(!await get(id,'result'))await finishManaged(r,'interrupted_uncertain');
    await fs.unlink(record(id,'running')).catch(()=>{});
    await fs.unlink(record(id,'cancel')).catch(()=>{});
   }
  },
  async runNextManagedJob(stopping=()=>false){
   for(const f of await fs.readdir(state)){
    if(!f.endsWith('.queued.json'))continue;
    const id=f.slice(0,-12);if(!uuid.test(id))continue;
    try{await fs.rename(record(id,'queued'),record(id,'running'));}catch(e){if(e.code==='ENOENT')continue;throw e;}
    let r;
    try{
     r=validateRequest(await get(id,'running'));
     if(r.operation!=='managed_task'||r.id!==id)throw Error('Invalid job');
     if(await get(id,'result'))continue;
     if(!Number.isSafeInteger(r.approvedAt)||Date.now()-r.approvedAt>120000){await finishManaged(r,'expired');continue;}
     const f=await resolve(root,r.path,true);await nonexistent(f);
     const cancelled=async()=>stopping()||!!await get(id,'cancel');
     const out=await executeManagedTask({task:r.task,workspace:root,cancelled});
     if(out.status==='completed'){
      if(await cancelled()){await finishManaged(r,'cancelled');continue;}
      await exclusiveFile(await resolve(root,r.path,true),out.data);
      await finishManaged(r,'completed',out.sha256);
     }else await finishManaged(r,out.status);
    }catch{if(r?.id===id)await finishManaged(r,'failed_precondition_or_io');}
    finally{if(await get(id,'result')){await fs.unlink(record(id,'running')).catch(()=>{});await fs.unlink(record(id,'cancel')).catch(()=>{});}}
    return;
   }
  },
  async status(actor,id){
   if(!actorOK(actor))throw Error('Invalid actor');
   for(const suffix of ['result','running','queued','claimed','pending']){
    const r=await get(id,suffix);
    if(r&&r.actor===actor)return {requestId:id,status:suffix==='result'?r.status:suffix==='running'?'running':suffix==='queued'?'queued':suffix==='claimed'?'execution_uncertain':r.expiresAt<Date.now()?'expired':'pending_local_approval',...(suffix==='result'&&r.sha256?{sha256:r.sha256}:{})};
   }
   throw Error('Request not found');
  },
  // Local operator inventory only. Do not register these methods as MCP tools.
  async localAuthorizeDiagnostics(clientId) {
   if (!actorOK(clientId) || clientId === 'local-operator') throw Error('Invalid registered client ID');
   const policy = {version: 3, actorHashes: [sha(clientId)], expiresAt: Date.now()+24*60*60*1000};
   await exclusiveFile(directFile, JSON.stringify(policy));
   return this.localDirectStatus();
  },
  async localDirectStatus(){
   const policy = await directPolicy();
   const operations = policy ? [...managedTasks] : [];
   if (policy && policy.version !== 3) {
    operations.push('open_workspace','open_calculator','create','mkdir','copy','copy_binary','diagnostic_report');
    if (policy.version === 2) operations.push('replace','capture_primary_screen');
   }
   const configured = Boolean(policy) || await fs.lstat(directFile).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
   });
   return {enabled: Boolean(policy), configured, expiresAt: policy?.expiresAt ?? null,
    authorizedClients: policy?.actorHashes.length ?? 0, version: policy?.version ?? null, operations};
  },
  async localDisableDirect(){await fs.unlink(directFile).catch(e=>{if(e.code!=='ENOENT')throw e;});return {enabled:false};},
  async localOperations(){
   await cleanup();
   const rows=new Map(),priority=['pending','claimed','queued','running','result'];
   for(const name of await fs.readdir(state)){
    const match=name.match(/^([a-f0-9-]{36})\.(pending|claimed|queued|running|result)\.json$/i);
    if(!match||!uuid.test(match[1]))continue;
    const [,id,suffix]=match,r=await get(id,suffix);
    if(!r||r.id!==id||!actorOK(r.actor))continue;
    if(rows.has(id)&&rows.get(id).rank>=priority.indexOf(suffix))continue;
    const status=suffix==='result'?r.status:suffix==='pending'?(r.expiresAt<Date.now()?'expired':'pending_local_approval'):suffix==='claimed'?'execution_uncertain':suffix==='running'?(await get(id,'cancel')?'cancel_requested':'running'):'queued';
    rows.set(id,{id,actor:r.actor,operation:r.operation,path:r.path,task:r.task??null,action:r.action??null,authorizationMode:r.authorizationMode??null,status,at:r.completedAt??r.approvedAt??r.createdAt,expiresAt:r.expiresAt??null,rank:priority.indexOf(suffix)});
   }
   return {platform:process.platform,operations:[...rows.values()].sort((a,b)=>b.at-a.at).slice(0,200).map(({rank,...r})=>r)};
  },
  async localCancel(id){
   // This method is for the authenticated loopback UI, not for remote clients.
   const entry=(await this.localOperations()).operations.find(r=>r.id===id);
   if(!entry)throw Error('Operation not found');
   if(entry.status==='pending_local_approval')return this.cancel(entry.actor,id);
   if(entry.operation==='managed_task'&&['queued','running','cancel_requested'].includes(entry.status))return this.cancelManaged(entry.actor,id);
   throw Error('Operation no longer cancellable');
  },
  async pending(){
   await cleanup();const out=[];
   for(const n of await fs.readdir(state)){if(!n.endsWith('.pending.json'))continue;const id=n.slice(0,-13);if(!uuid.test(id))continue;const r=await get(id,'pending');if(r&&r.expiresAt>Date.now()){const {content,...rest}=validateRequest(r);out.push({...rest,bytes:Buffer.byteLength(content)});}}
   return out;
  },
  async inspect(id){const r=await get(id,'pending');if(!r||r.expiresAt<Date.now())throw Error('Request expired or missing');return validateRequest(r);},
  async decide(id,allow,expectedDigest){
   const r=await this.inspect(id);
   if(expectedDigest&&sha(JSON.stringify(r))!==expectedDigest)throw Error('Request changed after review');
   await fs.rename(record(id,'pending'),record(id,'claimed')); // single execution claim
   let result={id,actor:r.actor,operation:r.operation,path:r.path,...(r.task?{task:r.task}:{}),...(r.action?{action:r.action}:{}),...(r.authorizationMode?{authorizationMode:r.authorizationMode}:{}),status:'denied',completedAt:Date.now()};
   try{
    if(allow){
     if(r.operation==='desktop_action'){
      if(r.action==='capture_primary_screen')await nonexistent(await resolve(root,r.path,true));
      const out=await desktopExecutor({action:r.action,workspace:root,state});
      if(r.action==='capture_primary_screen'){
       if(out.status!=='completed'||!Buffer.isBuffer(out.data)||out.data.length<8||out.data.length>FILE_MAX||!out.data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Capture failed');
       await exclusiveFile(await resolve(root,r.path,true),out.data);
       result={...result,status:'completed',sha256:sha(out.data)};
      }else{
       if(out.status!=='launch_requested')throw Error('Launch failed');
       result={...result,status:'launch_requested'};
      }
      await atomic(record(id,'result'),JSON.stringify(result));await fs.unlink(record(id,'claimed')).catch(()=>{});
      return {requestId:id,status:result.status,sha256:result.sha256};
     }
     const f=await resolve(root,r.path,r.operation!=='replace');
     if(r.operation==='managed_task'){
      await nonexistent(f);
      await atomic(record(id,'queued'),JSON.stringify({...r,approvedAt:Date.now()}));
      await fs.unlink(record(id,'claimed')).catch(()=>{});
      return {requestId:id,status:'queued'};
     }
     let data=Buffer.from(r.content,'utf8');
     if(r.operation==='mkdir'){
      await fs.mkdir(f,{mode:0o700});
      result={...result,status:'completed'};
     }else{
      if(r.operation==='copy'){
       const source=await read(root,r.source);
       if(source.sha256!==r.expectedSha256)throw Error('Source changed after proposal');
       data=Buffer.from(source.text,'utf8');
       if(sha(data)!==source.sha256)throw Error('Unsupported encoding');
      }else if(r.operation==='copy_binary'){
       const source=await binary(root,r.source);if(source.sha256!==r.expectedSha256)throw Error('Source changed after proposal');data=source.data;
      }else if(r.operation==='diagnostic_report'){
       const output=r.task==='metrics'?await collectMetrics(root):r.task==='processes'?await listProcesses(20):await listInstalledApps(50);
       data=Buffer.from(JSON.stringify(output,null,2)+'\n');
       if(data.length>MAX)throw Error('Report too large');
      }
      if(r.operation==='replace'){
       const existing=await read(root,r.path);
       if(existing.sha256!==r.expectedSha256)throw Error('File changed after proposal');
       await atomic(f,data);
      }else await exclusiveFile(f,data);
      result={...result,status:'completed',sha256:sha(data)};
     }
    }
   }catch(e){result={...result,status:r.operation==='desktop_action'&&r.action==='capture_primary_screen'&&e instanceof DesktopCaptureUnavailable?'capture_unavailable':'failed_precondition_or_io'};}
   await atomic(record(id,'result'),JSON.stringify(result));await fs.unlink(record(id,'claimed')).catch(()=>{});
   return {requestId:id,status:result.status,sha256:result.sha256};
  }
 };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const service=await createWorkspaceService({workspace:process.env.DC_SHARED_WORKSPACE,approvalDirectory:process.env.DC_APPROVAL_DIR});
 const [action,id]=process.argv.slice(2);
 if(action==='authorize-diagnostics'){
  if(!actorOK(id) || process.argv.length!==4)throw Error('Provide one registered client ID');
  console.log(JSON.stringify(await service.localAuthorizeDiagnostics(id),null,2));
 }else if(action==='list')console.log(JSON.stringify(await service.pending(),null,2));
 else if(action==='inspect')console.log(JSON.stringify(await service.inspect(id),null,2));
 else if(action==='approve'||action==='deny'){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Local interactive terminal required');
  const r=await service.inspect(id);console.log(JSON.stringify(r,null,2));
  const rl=createInterface({input:process.stdin,output:process.stdout});
  const confirm=await rl.question('Type '+action+' '+id+' to confirm: ');rl.close();
  if(confirm!==action+' '+id)throw Error('Not confirmed');
  console.log(JSON.stringify(await service.decide(id,action==='approve',sha(JSON.stringify(r)))));
 }else throw Error('Use list, inspect, approve, deny or authorize-diagnostics');
}
