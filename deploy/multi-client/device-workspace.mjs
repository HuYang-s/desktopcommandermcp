// Dedicated workspaces only. All mutations need a local operator on the target device.
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import {collectMetrics,listProcesses,listInstalledApps} from './device-diagnostics.mjs';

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
async function binary(root,p){
 const f=await resolve(root,p);
 if(!binaryExt.test(f))throw Error('Unsupported binary file type');
 const h=await fs.open(f,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
  const before=await h.stat();
  if(!before.isFile()||before.nlink!==1||before.size>FILE_MAX)throw Error('Binary file unavailable or too large');
  const buffer=Buffer.alloc(before.size+1);let n=0;while(n<buffer.length){const r=await h.read(buffer,n,buffer.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}const data=buffer.subarray(0,n);const after=await h.stat();
  if(data.length>FILE_MAX||before.size!==after.size||before.mtimeMs!==after.mtimeMs||data.length!==before.size)throw Error('File changed during read');
  return {data,sha256:sha(data),bytes:data.length};
 }finally{await h.close();}
}
async function atomic(file,data){
 const temp=file+'.'+randomUUID()+'.tmp';let h;
 try{h=await fs.open(temp,'wx',0o600);await h.writeFile(data);await h.sync();await h.close();h=null;await fs.rename(temp,file);}
 finally{if(h)await h.close().catch(()=>{});await fs.unlink(temp).catch(()=>{});}
}
const validateRequest=(r)=>{
 if(!r||!uuid.test(r.id)||!actorOK(r.actor)||!Number.isSafeInteger(r.createdAt)||r.expiresAt!==r.createdAt+TTL||!parts(r.path).length)throw Error('Invalid operation');
 if(['create','replace'].includes(r.operation)){
  if(typeof r.content!=='string'||Buffer.byteLength(r.content)>WRITE_MAX||r.content.includes('\0')||!writeExt.test(r.path)||r.operation==='replace'&&!/^[a-f0-9]{64}$/.test(r.expectedSha256)||r.operation==='create'&&r.expectedSha256!==null)throw Error('Invalid text write');
 }else if(r.operation==='mkdir'){
  if(r.content!==''||r.expectedSha256!==null)throw Error('Invalid directory request');
 }else if(r.operation==='copy'){
  if(r.content!==''||!writeExt.test(r.path)||!writeExt.test(r.source)||!parts(r.source).length||r.source===r.path||!/^[a-f0-9]{64}$/.test(r.expectedSha256))throw Error('Invalid copy request');
 }else if(r.operation==='copy_binary'){
  if(r.content!==''||!binaryExt.test(r.path)||!binaryExt.test(r.source)||!parts(r.source).length||r.source===r.path||path.extname(r.path).toLowerCase()!==path.extname(r.source).toLowerCase()||!/^[a-f0-9]{64}$/.test(r.expectedSha256))throw Error('Invalid binary copy');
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
export async function createWorkspaceService({workspace,approvalDirectory}){
 const root=await rootDirectory(workspace),state=await rootDirectory(approvalDirectory,true);
 if(inside(root,state)||inside(state,root))throw Error('Approval state must be separate from workspace');
 const record=(id,suffix)=>{if(!uuid.test(id))throw Error('Invalid request ID');return path.join(state,id+'.'+suffix+'.json');};
 async function get(id,suffix){try{const p=record(id,suffix);const s=await fs.lstat(p);if(!s.isFile()||s.isSymbolicLink()||s.size>64*1024)throw Error('Invalid operation state');return JSON.parse(await fs.readFile(p,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 async function cleanup(enforceCapacity=false){
  const files=await fs.readdir(state);let pending=0,retained=0;
  for(const file of files){
   if(!/^[a-f0-9-]{36}\.(pending|claimed|result)\.json$/i.test(file))continue;
   const p=path.join(state,file);let s;try{s=await fs.lstat(p);}catch(e){if(e.code==='ENOENT')continue;throw e;}
   if(!s.isFile()||s.isSymbolicLink())continue;
   const age=Date.now()-s.mtimeMs;
   if(age>RETAIN)await fs.unlink(p).catch(()=>{});
   else{retained++;if(file.endsWith('.pending.json')&&age<TTL)pending++;}
  }
  if(enforceCapacity&&retained>=200)throw Error("Approval history capacity reached");
  return pending;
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
  async binaryInfo(p){const f=await binary(root,p);return {path:p,bytes:f.bytes,sha256:f.sha256,chunkBytes:CHUNK};},
  async binaryChunk(p,offset,expected){
   if(!Number.isSafeInteger(offset)||offset<0||!/^[a-f0-9]{64}$/.test(expected))throw Error('Invalid chunk request');
   const f=await binary(root,p);
   if(f.sha256!==expected||offset>f.bytes)throw Error('File changed or offset invalid');
   const end=Math.min(offset+CHUNK,f.bytes);
   return {path:p,offset,nextOffset:end,eof:end===f.bytes,sha256:f.sha256,base64:f.data.subarray(offset,end).toString('base64')};
  },
  async cancel(actor,id){
   if(!actorOK(actor))throw Error('Invalid actor');
   const r=await this.inspect(id);if(r.actor!==actor)throw Error('Request not found');
   await fs.rename(record(id,'pending'),record(id,'claimed'));
   await atomic(record(id,'result'),JSON.stringify({id,actor,operation:r.operation,path:r.path,status:'cancelled',completedAt:Date.now()}));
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
  apps:limit=>listInstalledApps(limit),
  async requestAction(actor,args){
   if(creating)throw Error('Approval queue busy');creating=true;
   try{
    const createdAt=Date.now(),r=validateRequest({id:randomUUID(),actor,createdAt,expiresAt:createdAt+TTL,operation:args.operation,path:args.path,content:'',expectedSha256:args.expected_sha256??null,...(args.source?{source:args.source}:{}),...(args.task?{task:args.task}:{})});
    if(!['mkdir','copy','copy_binary','diagnostic_report'].includes(r.operation))throw Error('Invalid action');
    if(await cleanup(true)>=20)throw Error('Too many pending requests');
    await nonexistent(await resolve(root,r.path,true));
    if(r.operation==='copy'&&(await read(root,r.source)).sha256!==r.expectedSha256)throw Error('Source changed');
    if(r.operation==='copy_binary'&&(await binary(root,r.source)).sha256!==r.expectedSha256)throw Error('Source changed');
    await atomic(record(r.id,'pending'),JSON.stringify(r));
    return {requestId:r.id,status:'pending_local_approval',expiresAt:new Date(r.expiresAt).toISOString(),operation:r.operation,path:r.path};
   }finally{creating=false;}
  },
  async requestWrite(actor,args){
   if(creating)throw Error('Approval queue busy');creating=true;
   try{
    const createdAt=Date.now(),r=validateRequest({id:randomUUID(),actor,createdAt,expiresAt:createdAt+TTL,operation:args.operation,path:args.path,content:args.content,expectedSha256:args.expected_sha256??null});
    if(await cleanup(true)>=20)throw Error('Too many pending requests');
    const f=await resolve(root,r.path,r.operation==='create');
    if(r.operation==='create'){try{await fs.lstat(f);throw Error('Destination exists');}catch(e){if(e.code!=='ENOENT')throw e;}}
    else if((await read(root,r.path)).sha256!==r.expectedSha256)throw Error('File changed; read again before proposing an edit');
    await atomic(record(r.id,'pending'),JSON.stringify(r));
    return {requestId:r.id,status:'pending_local_approval',expiresAt:new Date(r.expiresAt).toISOString(),operation:r.operation,path:r.path};
   }finally{creating=false;}
  },
  async status(actor,id){
   if(!actorOK(actor))throw Error('Invalid actor');
   for(const suffix of ['result','claimed','pending']){
    const r=await get(id,suffix);
    if(r&&r.actor===actor)return {requestId:id,status:suffix==='result'?r.status:suffix==='claimed'?'execution_uncertain':r.expiresAt<Date.now()?'expired':'pending_local_approval',...(suffix==='result'&&r.sha256?{sha256:r.sha256}:{})};
   }
   throw Error('Request not found');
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
   let result={id,actor:r.actor,operation:r.operation,path:r.path,status:'denied',completedAt:Date.now()};
   try{
    if(allow){
     const f=await resolve(root,r.path,r.operation!=='replace');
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
   }catch{result={...result,status:'failed_precondition_or_io'};}
   await atomic(record(id,'result'),JSON.stringify(result));await fs.unlink(record(id,'claimed')).catch(()=>{});
   return {requestId:id,status:result.status,sha256:result.sha256};
  }
 };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const service=await createWorkspaceService({workspace:process.env.DC_SHARED_WORKSPACE,approvalDirectory:process.env.DC_APPROVAL_DIR});
 const [action,id]=process.argv.slice(2);
 if(action==='list')console.log(JSON.stringify(await service.pending(),null,2));
 else if(action==='inspect')console.log(JSON.stringify(await service.inspect(id),null,2));
 else if(action==='approve'||action==='deny'){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Local interactive terminal required');
  const r=await service.inspect(id);console.log(JSON.stringify(r,null,2));
  const rl=createInterface({input:process.stdin,output:process.stdout});
  const confirm=await rl.question('Type '+action+' '+id+' to confirm: ');rl.close();
  if(confirm!==action+' '+id)throw Error('Not confirmed');
  console.log(JSON.stringify(await service.decide(id,action==='approve',sha(JSON.stringify(r)))));
 }else throw Error('Use list, inspect, approve or deny');
}
