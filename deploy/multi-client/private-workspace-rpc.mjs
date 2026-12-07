// Authenticated private RPC for a fixed workspace operation allowlist.
import http from 'node:http';
import path from 'node:path';
import { randomBytes,createHmac,timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readAgentConfig } from './device-status.mjs';
import { createWorkspaceService } from './device-workspace.mjs';
import { startManagedWorker } from './managed-jobs.mjs';

const MAX_REQ=65536,MAX_RES=1024*1024,WINDOW=30000;
const validKey=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const privateIP=x=>typeof x==='string'&&/^100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(x)&&x.split('.').every(p=>Number(p)<=255);
const allowedIP=(x,test)=>privateIP(x)||test&&x==='127.0.0.1';
const actorOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const signed=(key,direction,body)=>createHmac('sha256',key).update(direction+'\n').update(body).digest('hex');
const equal=(a,b)=>typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const validNonce=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{32}$/.test(x);
const own=(x,k)=>Object.hasOwn(x,k);
function exact(obj,required,optional=[]){
 return obj&&typeof obj==='object'&&!Array.isArray(obj)&&required.every(k=>own(obj,k))&&Object.keys(obj).every(k=>required.includes(k)||optional.includes(k));
}
export async function dispatchWorkspace(service,actor,operation,args){
 if(!actorOK(actor))throw Error('Invalid client identity');
 switch(operation){
  case 'list':if(exact(args,['path']))return service.list(args.path);break;
  case 'list_extended':if(exact(args,['path']))return service.list(args.path,true);break;
  case 'read':if(exact(args,['path']))return service.read(args.path);break;
  case 'search':if(exact(args,['path','query']))return service.search(args.path,args.query);break;
  case 'request_write':if(exact(args,['operation','path','content'],['expected_sha256']))return service.requestWrite(actor,args);break;
  case 'status':if(exact(args,['request_id']))return service.status(actor,args.request_id);break;
  case 'metrics':if(exact(args,[]))return service.metrics();break;
  case 'processes':if(exact(args,['limit']))return service.processes(args.limit);break;
  case 'apps':if(exact(args,['limit'],['offset']))return service.apps(args.limit,args.offset);break;
  case 'binary_info':if(exact(args,['path']))return service.binaryInfo(args.path,actor);break;
  case 'binary_chunk':if(exact(args,['path','offset','expected_sha256']))return service.binaryChunk(args.path,args.offset,args.expected_sha256,actor);break;
  case 'cancel':if(exact(args,['request_id']))return service.cancel(actor,args.request_id);break;
  case 'history':if(exact(args,['limit']))return service.history(actor,args.limit);break;
  case 'managed_request':if(exact(args,['task','path']))return service.requestAction(actor,{...args,operation:'managed_task'});break;
  case 'transfer_write':if(exact(args,['path','content','source_device_id','source','sha256']))return service.requestWrite(actor,{operation:'create',path:args.path,content:args.content},{device:args.source_device_id,path:args.source,sha256:args.sha256});break;
  case 'managed_status':if(exact(args,['request_id']))return service.managedStatus(actor,args.request_id);break;
  case 'desktop_request':if(exact(args,['action'],['path']))return service.requestDesktop(actor,args);break;
  case 'managed_cancel':if(exact(args,['request_id']))return service.cancelManaged(actor,args.request_id);break;
  case 'request_action':
   if(args?.operation==='mkdir'&&exact(args,['operation','path'])||['copy','copy_binary'].includes(args?.operation)&&exact(args,['operation','path','source','expected_sha256'])||args?.operation==='diagnostic_report'&&exact(args,['operation','path','task']))return service.requestAction(actor,args);
   break;
  default:break;
 }
 throw Error('Unknown operation or invalid arguments');
}
async function bounded(stream,limit){
 const chunks=[];let size=0;
 for await(const chunk of stream){size+=chunk.length??chunk.byteLength;if(size>limit)throw Error('Message too large');chunks.push(Buffer.from(chunk));}
 return Buffer.concat(chunks);
}
export async function createPrivateWorkspaceRPC({bind,expectedPeer,port=8770,key,service,test=false}){
 if(!allowedIP(bind,test)||!allowedIP(expectedPeer,test)||!validKey(key))throw Error('Private peer and separate random key required');
 const seen=new Map();let active=0;
 const server=http.createServer(async(req,res)=>{
  const reject=status=>{res.writeHead(status,{'Cache-Control':'no-store'});res.end();};
  if(req.socket.remoteAddress!==expectedPeer||req.headers.host!==bind+':'+server.address().port||req.url!=='/workspace-rpc'||req.method!=='POST'||req.headers.origin!==undefined)return reject(403);
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))return reject(415);
  if(Number(req.headers['content-length']??0)>MAX_REQ)return reject(413);
  if(active>=4)return reject(429);active++;
  try{
   const body=await bounded(req,MAX_REQ);
   if(!equal(req.headers['x-dc-signature'],signed(key,'request',body)))return reject(401);
   const d=JSON.parse(body.toString('utf8')),now=Date.now();
   for(const [k,v] of seen)if(v<now)seen.delete(k);
   if(!exact(d,['nonce','timestamp','actor','operation','args'])||!validNonce(d.nonce)||!Number.isSafeInteger(d.timestamp)||Math.abs(now-d.timestamp)>WINDOW||seen.has(d.nonce)||!actorOK(d.actor))return reject(400);
   if(seen.size>=2048)return reject(429);seen.set(d.nonce,now+2*WINDOW);
   let result;
   try{result={nonce:d.nonce,ok:true,value:await dispatchWorkspace(service,d.actor,d.operation,d.args)};}
   catch{result={nonce:d.nonce,ok:false,error:'Workspace operation denied or unavailable'};}
   let data=Buffer.from(JSON.stringify(result));
   if(data.length>MAX_RES)data=Buffer.from(JSON.stringify({nonce:d.nonce,ok:false,error:'Response too large'}));
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-DC-Signature':signed(key,'response',data)});res.end(data);
  }catch{if(!res.headersSent)reject(400);else res.destroy();}finally{active--;}
 });
 server.requestTimeout=10000;server.headersTimeout=5000;server.maxConnections=12;
 await new Promise((r,j)=>{server.once('error',j);server.listen(port,bind,r);});
 return {server,url:'http://'+bind+':'+server.address().port+'/workspace-rpc',close:()=>new Promise(r=>server.close(r))};
}
export async function callPrivateWorkspace({url,key,actor,operation,args,test=false}){
 const u=new URL(url);
 if(!allowedIP(u.hostname,test)||u.protocol!=='http:'||u.pathname!=='/workspace-rpc'||u.username||u.password||u.search||u.hash||!validKey(key)||!actorOK(actor))throw Error('Invalid private endpoint');
 const nonce=randomBytes(24).toString('base64url');
 const data=Buffer.from(JSON.stringify({nonce,timestamp:Date.now(),actor,operation,args}));
 if(data.length>MAX_REQ)throw Error('Message too large');
 // Fixed read-only process/app inventories and preauthorized slow actions use the
 // longer bounded budget (PowerShell itself has a 25s deadline). Other operations retain 8s.
 const timeout=['processes','apps','request_action','desktop_request','metrics'].includes(operation)?32000:8000;
 const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-DC-Signature':signed(key,'request',data)},body:data,redirect:'error',signal:AbortSignal.timeout(timeout)});
 if(r.status!==200||!r.body)throw Error('Device workspace unavailable');
 const bytes=await bounded(r.body,MAX_RES);
 if(!equal(r.headers.get('x-dc-signature'),signed(key,'response',bytes)))throw Error('Unverified device reply');
 const result=JSON.parse(bytes.toString('utf8'));
 if(result.nonce!==nonce||result.ok!==true)throw Error('Device workspace operation denied or unavailable');
 return result.value;
}
export function makeWorkspaceRouter(local,remote,devices){
 return async(device,actor,operation,args)=>{
  if(device==='mac')return dispatchWorkspace(local,actor,operation,args);
  if(device!=='windows'||!devices.get('windows').online)throw Error('Device offline or unknown');
  return callPrivateWorkspace({...remote,actor,operation,args});
 };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const c=await readAgentConfig(process.env.DC_WORKSPACE_AGENT_CONFIG);
 const service=await createWorkspaceService(c);
 const server=await createPrivateWorkspaceRPC({...c,service});
 const worker=await startManagedWorker(service);
 console.error('Private workspace agent ready');
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>void (async()=>{await worker.close();await server.close();process.exit(0);})());
}
