import http from 'node:http';
import { timingSafeEqual,createHash,randomBytes } from 'node:crypto';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const MAX_BYTES = 128 * 1024;
const MAX_BODY = 64 * 1024;
const MAX_ENTRIES = 200;
const TOOL_DEFS = [
  {name:'list_workspace_directory',description:'List immediate files in the explicitly shared workspace.',inputSchema:{type:'object',properties:{path:{type:'string',description:'Relative workspace directory, or "."'}},required:['path'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
  {name:'read_workspace_text',description:'Read a UTF-8 text file in the explicitly shared workspace, up to 128 KiB.',inputSchema:{type:'object',properties:{path:{type:'string',description:'Relative workspace file path'}},required:['path'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
];
const DENIED = /^(?:\..*|.*(?:credentials?|secrets?|tokens?|passwords?|private[-_]?key).*)$/i;
const SAFE_EXT = /\.(?:txt|md|csv|tsv|json|xml|yaml|yml|log|py|js|ts|tsx|rs|c|cpp|h|html|css|toml|ini)$/i;
function response(text, isError=false) { return {content:[{type:'text',text}],...(isError?{isError:true}:{})}; }
function same(a,b) { const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y); }
function relativeParts(value) {
  if(typeof value!=='string'||value.length>1024||value.includes('\\')||value.includes(':')||value.includes('\0')||path.isAbsolute(value))throw Error('Use a relative workspace path');
  if(value==='.')return [];
  const parts=value.split('/');
  if(parts.some(p=>!p||p==='..'||p==='.'||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)||DENIED.test(p)||/[\x00-\x1f]/.test(p)))throw Error('Path is not permitted');
  return parts;
}
async function confined(root,value) {
  const parts=relativeParts(value);
  let current=root;
  for(const part of parts) {
    current=path.join(current,part);
    const st=await fs.lstat(current);
    if(st.isSymbolicLink())throw Error('Links are not permitted');
  }
  const real=await fs.realpath(current);
  const rel=path.relative(root,real);
  if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('Outside workspace');
  return real;
}
export async function createGateway({workspace, tokens, port=0, devices, workspaceRouter, advanced=false, extended=false, managed=false, desktop=false, audit=()=>{}}) {
  const tools=devices?[...TOOL_DEFS,
    {name:'list_connected_devices',description:'List the independently registered Mac and Windows agents, using recent authenticated heartbeats. This is not the original Desktop Commander Remote service.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
    {name:'get_device_system_info',description:'Read a device hardware and OS summary from its latest authenticated heartbeat. Offline devices have no current snapshot.',inputSchema:{type:'object',properties:{device_id:{type:'string',enum:['mac','windows']}},required:['device_id'],additionalProperties:false},annotations:{readOnlyHint:true}}
  ]:[...TOOL_DEFS];
  if(workspaceRouter){
    const device={type:'string',enum:['mac','windows']},relative={type:'string',description:'Relative path inside that device’s dedicated shared directory'};
    const add=(name,description,properties,required,readOnly=true)=>tools.push({name,description,inputSchema:{type:'object',properties:{device_id:device,...properties},required:['device_id',...required],additionalProperties:false},annotations:{readOnlyHint:readOnly,destructiveHint:name==='request_device_text_write',idempotentHint:readOnly}});
    add('list_device_workspace','List files in the selected device’s dedicated workspace.',{path:relative},['path']);
    add('read_device_workspace_text','Read a small UTF-8 file and SHA256 for optimistic concurrency.',{path:relative},['path']);
    add('search_device_workspace_text','Bounded literal search within the selected dedicated workspace.',{path:relative,query:{type:'string'}},['path','query']);
    add('request_device_text_write','Propose creation or replacement of a small TXT/MD/CSV/TSV file. Creation and replacement may execute immediately under scoped local preauthorization; replacement requires the current SHA256, otherwise it fails.',{operation:{type:'string',enum:['create','replace']},path:relative,content:{type:'string'},expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['operation','path','content'],false);
    add('get_device_operation_status','Get the status of your own proposed operation; a pending request is not an executed operation.',{request_id:{type:'string'}},['request_id']);
    if(desktop){
      add('request_device_desktop_action','Propose opening the dedicated shared folder or Calculator (omit path), or capturing the primary screen to a new PNG (path required). Actions may execute immediately under scoped local preauthorization; otherwise local approval is required. Screen capture may contain private content and requires extended file permission and native OS screen access. Launch request is not confirmation of a visible app.',{action:{type:'string',enum:['open_workspace','open_calculator','capture_primary_screen']},path:{type:'string',description:'Only for capture_primary_screen: new relative .png filename. Omit for open_workspace or open_calculator.'}},['action'],false);
    }
    if(managed){
      add('request_device_managed_task','Submit a fixed diagnostic subprocess. If the owner has preauthorized this client it queues directly; otherwise local approval is required. A new .txt report path is optional: if omitted the server generates a unique filename. Never executes arbitrary commands.',{path:{type:'string',description:'Optional new relative .txt report filename; omit to generate one automatically'},task:{type:'string',enum:['performance_sample','system_inventory']}},['task'],false);
      add('get_device_managed_task_status','Read the state of your own fixed diagnostic task.',{request_id:{type:'string'}},['request_id']);
      add('cancel_device_managed_task','Cancel your own pending or queued diagnostic task, or request termination of its running managed subprocess.',{request_id:{type:'string'}},['request_id'],false);
      add('request_cross_device_text_copy','Propose copying a small UTF-8 TXT/MD/CSV/TSV file from the other device to this destination device. Source SHA256 must match. Destination local preauthorization or approval required; no overwrite.',{source_device_id:device,source:relative,path:relative,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['source_device_id','source','path','expected_sha256'],false);
    }
    if(extended){
      add('get_device_binary_info','Get size and SHA256 of a supported non-executable document or image in the dedicated workspace (up to 8 MiB).',{path:relative},['path']);
      add('read_device_binary_chunk','Read up to 24 KiB as base64 with an expected SHA256. Use exact nextOffset to continue; not a downloadable attachment.',{path:relative,offset:{type:'integer',minimum:0},expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['path','offset','expected_sha256']);
      add('cancel_device_operation','Cancel only your own still-pending operation. Does not cancel an already executing operation.',{request_id:{type:'string'}},['request_id'],false);
      add('list_device_operation_history','Return up to 50 of your own completed, denied, cancelled or failed operations; no file contents.',{limit:{type:'integer',minimum:1,maximum:50}},['limit']);
      add('request_device_binary_copy','Submit a same-device non-overwriting document/image copy under local preauthorization or approval, with identical extension and source SHA256. Up to 8 MiB.',{source:relative,path:relative,expected_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['source','path','expected_sha256'],false);
    }
    if(advanced){
      add('get_device_live_metrics','Sample CPU, memory, disk and available GPU telemetry. Unsupported readings are null or empty, not zero.',{},[]);
      add('list_device_processes','List top processes by resident memory; names and IDs only, no arguments or environment.',{limit:{type:'integer',minimum:1,maximum:50}},['limit']);
      add('list_device_installed_apps','List registered applications and available versions. Use nextOffset to paginate; no installation paths or product keys.',{limit:{type:'integer',minimum:1,maximum:100},offset:{type:'integer',minimum:0,maximum:500}},['limit']);
      add('request_device_action','Propose a directory creation, non-overwriting text copy, or fixed diagnostic report. Requires target-device local preauthorization or approval. No shell, delete, install, or arbitrary executable.',{operation:{type:'string',enum:['mkdir','copy','diagnostic_report']},path:relative,source:relative,expected_sha256:{type:'string'},task:{type:'string',enum:['metrics','processes','apps']}},['operation','path'],false);
    }
  }
  if(typeof workspace!=='string'||!path.isAbsolute(workspace))throw Error('An absolute dedicated workspace is required');
  const root=await fs.realpath(workspace);
  if(!(await fs.stat(root)).isDirectory()||root===path.parse(root).root||root===await fs.realpath((await import('node:os')).default.homedir()))throw Error('Choose a dedicated workspace, not a drive root');
  const entries=Object.entries(tokens??{});
  if(entries.length<1||entries.some(([name,key])=>!/^[a-z][a-z0-9_-]{1,31}$/.test(name)||typeof key!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(key))||new Set(entries.map(([,v])=>v)).size!==entries.length)throw Error('Use distinct random base64url tokens (at least 43 characters)');
  let inflight=0;
  const server=http.createServer(async(req,res)=>{
    const reject=(code,msg)=>{if(!res.headersSent){res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:msg}));}else res.destroy();};
    if(req.url!=='/mcp')return reject(404,'Not found');
    if(!['POST','GET','DELETE'].includes(req.method))return reject(405,'Method not allowed');
    if(req.headers.host!=='127.0.0.1:'+server.address().port||req.headers.origin!==undefined)return reject(403,'Host or origin not permitted');
    const token=String(req.headers.authorization??'').match(/^Bearer ([A-Za-z0-9_-]{43,128})$/)?.[1];
    if(!token||!entries.some(([,key])=>same(key,token))){res.setHeader('WWW-Authenticate','Bearer');return reject(401,'Authentication required');}
    if(req.method!=='POST')return reject(405,'Stateless endpoint supports POST only');
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))return reject(415,'JSON required');
    if(inflight>=8)return reject(429,'Busy');
    inflight++;
    let transport, mcp;
    try {
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY){reject(413,'Request too large');return;}chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reject(400,'Invalid JSON');}
      if(!body||Array.isArray(body)||typeof body!=='object')return reject(400,'Single JSON-RPC message required');
      mcp=new Server({name:'desktop-commander-workspace',version:'0.1.0'},{capabilities:{tools:{}}});
      const extendedNames=new Set(['get_device_binary_info','read_device_binary_chunk','cancel_device_operation','list_device_operation_history','request_device_binary_copy']);
      const extendedGrant=extended&&req.headers['x-dc-extended']==='1';
      const managedNames=new Set(['request_device_managed_task','get_device_managed_task_status','cancel_device_managed_task','request_cross_device_text_copy']);
      const managedGrant=managed&&req.headers['x-dc-managed']==='1';
      const desktopGrant=desktop&&req.headers['x-dc-desktop']==='1';
      mcp.setRequestHandler(ListToolsRequestSchema,async()=>({tools:tools.filter(t=>(extendedGrant||!extendedNames.has(t.name))&&(managedGrant||!managedNames.has(t.name))&&(desktopGrant||t.name!=='request_device_desktop_action'))}));
      mcp.setRequestHandler(CallToolRequestSchema,async({params})=>{
        try {
          const operations={list_device_workspace:extendedGrant?'list_extended':'list',read_device_workspace_text:'read',search_device_workspace_text:'search',request_device_text_write:'request_write',get_device_operation_status:'status',...(advanced?{get_device_live_metrics:'metrics',list_device_processes:'processes',list_device_installed_apps:'apps',request_device_action:'request_action'}:{}),...(extendedGrant?{get_device_binary_info:'binary_info',read_device_binary_chunk:'binary_chunk',cancel_device_operation:'cancel',list_device_operation_history:'history',request_device_binary_copy:'request_action'}:{})};
          if(managedGrant&&workspaceRouter&&params.name==='request_cross_device_text_copy'){
            const actor=req.headers['x-dc-oauth-client'],a=params.arguments;
            if(typeof actor!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(actor)||!a||Object.keys(a).length!==5||!['mac','windows'].includes(a.device_id)||!['mac','windows'].includes(a.source_device_id)||a.device_id===a.source_device_id||typeof a.source!=='string'||typeof a.path!=='string'||!/\.(txt|md|csv|tsv)$/i.test(a.source)||!/\.(txt|md|csv|tsv)$/i.test(a.path)||!/^[a-f0-9]{64}$/.test(a.expected_sha256))return response('Invalid copy request',true);
            try{
              const source=await workspaceRouter(a.source_device_id,actor,'read',{path:a.source});
              if(source.sha256!==a.expected_sha256||typeof source.text!=='string'||Buffer.byteLength(source.text)>24*1024||createHash('sha256').update(source.text,'utf8').digest('hex')!==a.expected_sha256)return response('Source changed or exceeds text copy limit',true);
              const proposal=await workspaceRouter(a.device_id,actor,'transfer_write',{path:a.path,content:source.text,source_device_id:a.source_device_id,source:a.source,sha256:a.expected_sha256});
              return response(JSON.stringify({...proposal,sourceDevice:a.source_device_id,sourceSha256:a.expected_sha256,destinationDevice:a.device_id}));
            }catch{return response('Cross-device copy denied or unavailable',true);}
          }
          if(desktopGrant)operations.request_device_desktop_action='desktop_request';
          if(managedGrant)Object.assign(operations,{request_device_managed_task:'managed_request',get_device_managed_task_status:'managed_status',cancel_device_managed_task:'managed_cancel'});
          if(workspaceRouter&&Object.hasOwn(operations,params.name)){
            const actor=req.headers['x-dc-oauth-client'];
            if(typeof actor!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(actor)||!params.arguments)return response('Client identity or arguments missing',true);
            const {device_id,...args}=params.arguments;
            const isManaged=params.name==='request_device_managed_task',isDesktop=params.name==='request_device_desktop_action';
            const invalid=(code,message)=>{audit('proposal_rejected_'+code,actor);return response(JSON.stringify({error:code,message,retryable:false}),true);};
            if(isManaged||isDesktop){
              if(!['mac','windows'].includes(device_id))return invalid('invalid_device','device_id must be mac or windows.');
              const allowed=isManaged?['task','path']:['action','path'];
              if(Object.keys(args).some(k=>!allowed.includes(k)))return invalid('unexpected_arguments','Use only the documented device_id, '+(isManaged?'task and optional path.':'action and conditional path.'));
              if(isManaged){
                if(!['performance_sample','system_inventory'].includes(args.task))return invalid('invalid_task','task must be performance_sample or system_inventory.');
                if(args.path===undefined||args.path===null||args.path==='')args.path='dc-'+args.task.replaceAll('_','-')+'-'+randomBytes(12).toString('hex')+'.txt';
                try{if(!/\.txt$/.test(args.path)||!relativeParts(args.path).length)throw Error();}catch{return invalid('invalid_report_path','Use a new relative .txt filename, or omit path for automatic naming.');}
              }else{
                if(!['open_workspace','open_calculator','capture_primary_screen'].includes(args.action))return invalid('invalid_desktop_action','action must be open_workspace, open_calculator or capture_primary_screen.');
                if(args.action==='capture_primary_screen'){
                  if(!extendedGrant)return invalid('extended_permission_required','Screenshot requires extended file permission.');
                  try{if(!/\.png$/.test(args.path)||!relativeParts(args.path).length)throw Error();}catch{return invalid('invalid_capture_path','A new relative .png filename is required for screenshot.');}
                }else{
                  if(args.path===undefined||args.path===null||args.path===''||args.action==='open_workspace'&&args.path==='.')delete args.path;
                  else return invalid('unexpected_path','Omit path for this action. It only opens the configured workspace or Calculator.');
                }
              }
            }
            if(params.name==='request_device_action'&&!['mkdir','copy','diagnostic_report'].includes(args.operation))return response('Operation not permitted',true);
            if(params.name==='request_device_binary_copy'){
              if(Object.hasOwn(args,'operation'))return response('Unexpected argument',true);
              args.operation='copy_binary';
            }
            try{
              const result=await workspaceRouter(device_id,actor,operations[params.name],args);
              if(result.authorizationMode==='preauthorized')audit('direct_'+(isManaged?'managed':isDesktop?'desktop':'workspace')+'_'+device_id,actor);
              else if(isManaged||isDesktop)audit('proposal_created_'+(isManaged?'managed':'desktop')+'_'+device_id,actor);
              return response(JSON.stringify(result));
            }catch(e){
              if(e?.message==='Direct operation rate limited')return response(JSON.stringify({error:'rate_limited',message:'Direct operation limit reached; retry after one minute.',retryable:true}),true);
              if(isManaged||isDesktop){
                // Only fixed, non-sensitive classifications; never log arguments, paths, or raw errors.
                const map={'Approval queue busy':['approval_busy','Approval queue busy; try again shortly.'],'Too many pending requests':['approval_limit','Too many pending requests; review or cancel existing requests.'],'Approval history capacity reached':['history_limit','Approval history capacity reached.'],'Destination exists':['destination_exists','Choose a new filename or omit the report path.'],'Device offline or unknown':['device_offline','Target device is offline.'],'Device workspace operation denied or unavailable':['device_rejected','Target device rejected the proposal. Check local queue or service status.']};
                const [code,message]=Object.hasOwn(map,e?.message)?map[e.message]:['proposal_unavailable','Could not create the proposal. Check target agent and shared directory; do not assume execution.'];
                audit('proposal_rejected_'+code,actor);
                return response(JSON.stringify({error:code,message,retryable:code==='approval_busy'||code==='device_offline'}),true);
              }
              return response('Device workspace operation denied or unavailable',true);
            }
          }
          if(devices&&params.name==='list_connected_devices'&&Object.keys(params.arguments??{}).length===0)return response(JSON.stringify(devices.list()));
          if(devices&&params.name==='get_device_system_info'&&Object.keys(params.arguments??{}).length===1)return response(JSON.stringify(devices.get(params.arguments.device_id)));
          if(!TOOL_DEFS.some(t=>t.name===params.name)||!params.arguments||Object.keys(params.arguments).length!==1)return response('Tool or arguments not permitted',true);
          const p=await confined(root,params.arguments.path);
          if(params.name==='list_workspace_directory'){
            const entries = [];
            let scanned = 0;
            let truncated = false;
            for await (const entry of await fs.opendir(p)) {
              if (++scanned > 2000) {
                truncated = true;
                break;
              }
              if (DENIED.test(entry.name) || entry.isSymbolicLink()) continue;
              if (!entry.isDirectory() && !(entry.isFile() && SAFE_EXT.test(entry.name))) continue;
              if (entries.length === MAX_ENTRIES) {
                truncated = true;
                break;
              }
              entries.push({name: entry.name, type: entry.isDirectory() ? 'directory' : 'file'});
            }
            return response(JSON.stringify({entries, truncated}));
          }
          if(!SAFE_EXT.test(p))return response('Only supported text file extensions are permitted',true);
          const handle=await fs.open(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
          try {const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>MAX_BYTES)return response('File is not a supported small text file',true);const buf=Buffer.alloc(MAX_BYTES+1);const {bytesRead}=await handle.read(buf,0,buf.length,0);if(bytesRead>MAX_BYTES||buf.subarray(0,bytesRead).includes(0))return response('File is too large or binary',true);return response(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,bytesRead)));}finally{await handle.close();}
        }catch{return response('Workspace path or file is not accessible',true);}
      });
      transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      await mcp.connect(transport);
      await transport.handleRequest(req,res,body);
    }catch{reject(500,'Request failed');}
    finally{inflight--;if(mcp)await mcp.close().catch(()=>{});}
  });
  server.requestTimeout=15000;server.headersTimeout=10000;server.maxConnections=32;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return {server,url:'http://127.0.0.1:'+server.address().port+'/mcp',close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const workspace=process.env.DC_SHARED_WORKSPACE;
  const tokens=JSON.parse(process.env.DC_GATEWAY_TOKENS??'{}');
  const port=Number(process.env.DC_GATEWAY_PORT??'8766');
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port');
  const gateway=await createGateway({workspace,tokens,port});
  console.error('Read-only MCP gateway listening at '+gateway.url);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void gateway.close().then(()=>process.exit(0)));
}
