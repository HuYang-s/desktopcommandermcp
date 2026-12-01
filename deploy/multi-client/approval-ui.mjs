// Local approval service. Never route it through the public MCP endpoint.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomBytes,timingSafeEqual,createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createWorkspaceService } from './device-workspace.mjs';
import { createLocalWindowSession } from './local-windows.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const equal=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const assets={
 '/':['approval-ui.html','text/html; charset=utf-8'],
 '/app.js':['approval-ui.js','text/javascript; charset=utf-8'],
 '/style.css':['approval-ui.css','text/css; charset=utf-8']
};
export async function createApprovalUI({service,port=0,lifetime=900000,windowSession=createLocalWindowSession()}){
 const token=randomBytes(32).toString('base64url'),started=Date.now();let active=0,server;
 const files={};for(const [url,[file,type]] of Object.entries(assets))files[url]={type,content:await readFile(new URL(file,import.meta.url))};
 server=http.createServer(async(req,res)=>{
  const reply=(status,data,type='application/json')=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});res.end(type==='application/json'?JSON.stringify(data):data);};
  const origin='http://127.0.0.1:'+server.address().port;
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(origin).host||req.headers.origin&&req.headers.origin!==origin)return reply(403,{error:'invalid_origin'});
  if(Date.now()-started>=lifetime)return reply(410,{error:'session_expired'});
  let u;try{u=new URL(req.url,origin);}catch{return reply(400,{error:'invalid_url'});}
  if(Object.hasOwn(files,u.pathname)&&req.method==='GET'&&!u.search){const a=files[u.pathname];return reply(200,a.content,a.type);}
  if(!equal(req.headers.authorization??'','Bearer '+token))return reply(401,{error:'authentication_required'});
  if(active>=4)return reply(429,{error:'busy'});active++;
  try{
   if(u.pathname==='/api/pending'&&req.method==='GET')return reply(200,await service.pending());
   if(u.pathname==='/api/operations'&&req.method==='GET')return reply(200,await service.localOperations());
   if(u.pathname==='/api/direct-policy'&&req.method==='GET')return reply(200,await service.localDirectStatus());
   if(['/api/direct-disable','/api/authorize-diagnostics'].includes(u.pathname)&&req.method==='POST'&&req.headers.origin===origin&&/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>1024)return reply(413,{error:'too_large'});chunks.push(c);}
    const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(u.pathname==='/api/authorize-diagnostics'){
     if(!d || Object.keys(d).length!==1 || typeof d.clientId!=='string')return reply(400,{error:'invalid_client'});
     return reply(200,await service.localAuthorizeDiagnostics(d.clientId));
    }
    if(!d||d.confirmation!=='DISABLE')return reply(400,{error:'confirmation_required'});
    return reply(200,await service.localDisableDirect());
   }
   if(u.pathname==='/api/windows'&&req.method==='GET')return reply(200,await windowSession.list());
   if(u.pathname==='/api/local-task'&&req.method==='POST'&&req.headers.origin===origin&&/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>4096)return reply(413,{error:'too_large'});chunks.push(c);}
    const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!d||Object.keys(d).length!==2||!['performance_sample','system_inventory'].includes(d.task)||typeof d.path!=='string'||!/^[-\w]{1,80}\.txt$/.test(d.path))return reply(400,{error:'invalid_task'});
    return reply(200,await service.requestAction('local-operator',{operation:'managed_task',task:d.task,path:d.path}));
   }
   if(u.pathname==='/api/window-activate'&&req.method==='POST'&&req.headers.origin===origin&&/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>4096)return reply(413,{error:'too_large'});chunks.push(c);}
    const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!d||Object.keys(d).length!==2||typeof d.id!=='string'||d.confirmation!==d.id.slice(-8))return reply(400,{error:'confirmation_required'});
    return reply(200,await windowSession.activate(d.id,d.confirmation));
   }
   if(u.pathname==='/api/request'&&req.method==='GET'){const request=await service.inspect(u.searchParams.get('id'));return reply(200,{request,digest:hash(request)});}
   if(u.pathname==='/api/cancel'&&req.method==='POST'&&req.headers.origin===origin&&/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>4096)return reply(413,{error:'too_large'});chunks.push(c);}
    const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!d||typeof d.id!=='string'||d.confirmation!==d.id.slice(-8))return reply(400,{error:'confirmation_required'});
    return reply(200,await service.localCancel(d.id));
   }
   if(u.pathname==='/api/decision'&&req.method==='POST'&&req.headers.origin===origin&&/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){
    const chunks=[];let count=0;for await(const c of req){count+=c.length;if(count>4096)return reply(413,{error:'too_large'});chunks.push(c);}
    const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!d||!['approve','deny'].includes(d.action)||typeof d.id!=='string'||d.action==='approve'&&d.confirmation!==d.id.slice(-8))return reply(400,{error:'confirmation_required'});
    const current=await service.inspect(d.id);
    if(d.digest!==hash(current))return reply(409,{error:'request_changed'});
    return reply(200,await service.decide(d.id,d.action==='approve',d.digest));
   }
   return reply(404,{error:'not_found'});
  }catch{return reply(400,{error:'request_unavailable'});}finally{active--;}
 });
 server.requestTimeout=5000;server.headersTimeout=5000;server.maxConnections=10;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 const url='http://127.0.0.1:'+server.address().port;
 const timer=setTimeout(()=>server.close(),lifetime);timer.unref();
 return {server,url,token,close:()=>{clearTimeout(timer);return new Promise(r=>server.close(()=>r()));}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const service=await createWorkspaceService({workspace:process.env.DC_SHARED_WORKSPACE,approvalDirectory:process.env.DC_APPROVAL_DIR});
 const ui=await createApprovalUI({service});
 const url=ui.url+'/#'+ui.token;
 if(process.platform==='darwin')execFile('/usr/bin/open',[url],{timeout:5000},e=>{if(e){console.error('Unable to open local browser');void ui.close();}});
 else if(process.platform==='win32')execFile(path.join(process.env.SystemRoot??'C:\\Windows','System32','rundll32.exe'),['url.dll,FileProtocolHandler',url],{windowsHide:true,timeout:5000},e=>{if(e){console.error('Unable to open local browser');void ui.close();}});
 else {await ui.close();throw Error('Local browser launch is supported on macOS and Windows');}
 console.error('Local approval panel opened for 15 minutes');
}
