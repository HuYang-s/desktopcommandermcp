import express from 'express';
import http from 'node:http';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mcpAuthRouter, createOAuthMetadata } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { createGateway } from './workspace-gateway.mjs';
import { createDeviceRegistry, createReceiver, collectSnapshot, readAgentConfig } from './device-status.mjs';
import { openAuthorizationStore } from './oauth-store.mjs';
import { createWorkspaceService } from './device-workspace.mjs';
import { makeWorkspaceRouter } from './private-workspace-rpc.mjs';
import { startManagedWorker } from './managed-jobs.mjs';
import { createFullWorkerBridge, loadRemoteDevicesConfig } from './worker-bridge.mjs';
import { createAx7020AgentBridge } from './ax7020-agent-bridge.mjs';

const scope = 'mcp';
const RESTRICTED_MAX_BODY = 65536;
const FULL_WORKER_MAX_BODY = 64 * 1024 * 1024;
const envFullRefresh = Number(process.env.DC_OAUTH_REFRESH_SECONDS);
const FULL_ACCESS_REFRESH_SECONDS = Number.isFinite(envFullRefresh) && envFullRefresh >= 86400
  ? Math.round(envFullRefresh)
  : 10 * 365 * 86400;
const nonce = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const equal = (a,b) => { if(typeof a!=='string'||typeof b!=='string')return false; const left=Buffer.from(a),right=Buffer.from(b); return left.length===right.length&&timingSafeEqual(left,right); };
const safeString = value => typeof value === 'string' && value.length <= 2048;
const sec = () => Math.floor(Date.now()/1000);
const esc = v => String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isGoogleCallbackHost = hostname => /^oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com$/.test(hostname);
const validCallback = v => {
  if(!safeString(v))return false;
  let u;try{u=new URL(v);}catch{return false;}
  if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||u.search)return false;
  if(u.hostname==='claude.ai')return u.pathname==='/api/mcp/auth_callback';
  return isGoogleCallbackHost(u.hostname)&&/^\/[ra]\/[A-Za-z0-9_-]+$/.test(u.pathname);
};

export function makeAuthorization({issuer, resource, consumePairing, audit=()=>{}, deviceInfo=false, workspaceAccess=false, advanced=false, extended=false, managed=false, desktop=false, fullAccess=false, fpgaAccess=false, store, accessSeconds=3600, refreshSeconds=7*86400}) {
  const clients=new Map(store?.initial.clients??[]), pending=new Map(), codes=new Map(), access=new Map(store?.initial.access??[]), refresh=new Map(store?.initial.refresh??[]);
  let failed=false;
  const assertStore=()=>{if(failed)throw Error('Authorization storage unavailable');};
  const persist=()=>{assertStore();try{store?.save({clients:[...clients],access:[...access],refresh:[...refresh]});}catch(e){failed=true;throw e;}};
  const prune=()=>{for(const map of [pending,codes,access,refresh])for(const [k,v] of map)if(v.expires<=sec())map.delete(k);};
  const audience = url => {if(url&&url.href!==resource.href)throw new InvalidGrantError('Resource does not match this MCP endpoint');};
  const scopes = xs => {if(xs?.some(x=>x!==scope))throw new InvalidScopeError('Only the configured mcp workspace grant is supported');return [scope];};
  const codeRecord=(client,code)=>{prune();if(!safeString(code))throw new InvalidGrantError('Invalid code');const v=codes.get(hash(code));if(!v||v.clientId!==client.client_id)throw new InvalidGrantError('Invalid or expired code');return v;};
  const evictOldest=(map,max)=>{while(map.size>=max){const oldest=map.keys().next().value;if(oldest===undefined)break;map.delete(oldest);}};
  const issue=(client,grant,refreshToken,allowExtended=false,allowManaged=false,allowDesktop=false,allowFullAccess=false,allowFpgaAccess=false)=>{
    assertStore();prune();
    if(fullAccess&&allowFullAccess===true){
      evictOldest(access,512);
      if(!refreshToken)evictOldest(refresh,128);
    }
    if(access.size>=512||!refreshToken&&refresh.size>=128)throw new InvalidGrantError('Grant capacity reached; revoke old grants');
    const accessToken=nonce(), rt=refreshToken??nonce(),now=sec();
    const effectiveRefreshSeconds=fullAccess&&allowFullAccess===true?Math.max(refreshSeconds,FULL_ACCESS_REFRESH_SECONDS):refreshSeconds;
    if(!refreshToken){
      refresh.set(hash(rt),{clientId:client.client_id,grant,extended:allowExtended===true,managed:allowManaged===true,desktop:allowDesktop===true,fullAccess:allowFullAccess===true,fpgaAccess:allowFpgaAccess===true,expires:now+effectiveRefreshSeconds});
    }else if(fullAccess&&allowFullAccess===true){
      const existing=refresh.get(hash(rt));
      if(existing)existing.expires=Math.max(existing.expires,now+effectiveRefreshSeconds);
    }
    const grantExpiry=refresh.get(hash(rt))?.expires;
    if(!Number.isSafeInteger(grantExpiry)||grantExpiry<=now)throw new InvalidGrantError('Refresh grant expired');
    const lifetime=Math.min(accessSeconds,grantExpiry-now);
    access.set(hash(accessToken),{clientId:client.client_id,grant,extended:allowExtended===true,managed:allowManaged===true,desktop:allowDesktop===true,fullAccess:allowFullAccess===true,fpgaAccess:allowFpgaAccess===true,expires:now+lifetime});
    persist();audit('token_issued',client.client_id);
    audit(refreshToken?'token_refreshed':'authorization_code_exchanged',client.client_id);
    return {access_token:accessToken,token_type:'Bearer',expires_in:lifetime,refresh_token:rt,scope};
  };
  const provider={
    clientsStore:{
      getClient:id=>{assertStore();return clients.get(id);},
      registerClient:client=>{
        assertStore();
        if(fullAccess)evictOldest(clients,64);
        if(clients.size>=64)throw new InvalidClientMetadataError('Client registration capacity reached');
        if(!Array.isArray(client.redirect_uris)||!client.redirect_uris.length||client.redirect_uris.length>6||!client.redirect_uris.every(validCallback))throw new InvalidClientMetadataError('Only registered Claude and Google callback URLs are accepted');
        if(!['none','client_secret_post'].includes(client.token_endpoint_auth_method??'client_secret_post'))throw new InvalidClientMetadataError('Unsupported token endpoint authentication method');
        if(client.grant_types?.some(t=>!['authorization_code','refresh_token'].includes(t))||client.response_types?.some(t=>t!=='code'))throw new InvalidClientMetadataError('Unsupported grant or response type');
        clients.set(client.client_id,client);persist();audit('client_registered',client.client_id);return client;
      }
    },
    async authorize(client,params,res){
      prune();audience(params.resource);scopes(params.scopes);
      if(!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)||!client.redirect_uris.includes(params.redirectUri)||!validCallback(params.redirectUri)||params.state!==undefined&&!safeString(params.state))throw new InvalidRequestError('Invalid authorization request');
      if(pending.size>=64)throw new InvalidRequestError('Too many pending requests');
      const ticket=nonce();pending.set(hash(ticket),{clientId:client.client_id,params,expires:sec()+300});
      const platform=params.redirectUri.startsWith('https://claude.ai/')?'Claude':'Gemini';
      // no-referrer on an HTML form document can turn its POST Origin into
      // "null" even for a same-origin form. Use strict-origin, which retains
      // only the origin (never the OAuth query string). Allow the validated
      // callback origin for the form's redirect, not arbitrary destinations.
      res.set('Referrer-Policy','strict-origin');
      res.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' "+new URL(params.redirectUri).origin+"; frame-ancestors 'none'");
      res.status(200).type('html').send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Desktop Commander 授权</title><style>body{font:16px system-ui;max-width:560px;margin:64px auto;padding:24px}input,button{font:inherit;padding:10px;margin:8px 0;width:100%;box-sizing:border-box}.warn{background:#fff3cd;border:1px solid #f0ad4e;padding:12px;border-radius:6px;margin:12px 0}</style><h1>授权 '+esc(platform)+'</h1><p>仅允许读取专门共享的工作区。'+(deviceInfo?'同时允许读取已登记设备的在线状态、系统与硬件摘要。':'')+''+(workspaceAccess?'可以读取和搜索两台设备各自指定的共享目录，并提出文本文件创建/替换申请；写入须目标电脑本地确认或由该电脑所有者预授权。':'不能修改文件。')+(advanced?'另外允许读取实时性能、进程名称与已安装软件名称；可申请创建目录、复制文本文件和生成诊断报告，每项变更须本机确认或预授权。':'')+(extended?'可选扩展权限：读取专用共享目录中的 PDF、图片和 Office 文件的二进制内容，申请同设备复制，撤销尚未执行的申请并查询自己的历史。文件复制须目标设备本机审批或预授权。':'')+(managed?'可选任务权限：申请启动固定诊断子进程，查询、取消自己的任务，以及在两台专用共享目录间申请复制小型文本。目标电脑须本机审批或预授权。':'')+(desktop?'可选桌面权限：提出打开计算器、共享文件夹或截取主屏幕的申请。需要目标电脑本机确认或由所有者预授权直接执行。截图可能包含敏感内容，将保存到共享目录供已授权客户端读取，仍受操作系统屏幕权限限制。':'')+(fullAccess?'未勾选完整无限制权限时，不能运行任意终端命令或访问其他目录。':'不能运行任意终端命令或访问其他目录。')+(fpgaAccess?' AX7020 FPGA 控制是独立的可选权限；物理输出仍受板载 CH66 硬件许可、任务时限和看门狗约束。':'')+'</p>'+(fullAccess?'<div class="warn"><strong>可选完整无限制权限（高权限）：</strong>勾选下方选项后，'+esc(platform)+' 将免审批直接调用已登记设备的完整 Desktop Commander Worker（全盘文件/PDF/Excel/DOCX 读写、任意终端命令与交互进程、全盘搜索、截屏、窗口控制与跨设备大文件传输）。请仅在本人完全信任的会话中开启。</div>':'')+'<p>在本机管理端生成一次性配对码，然后在此输入。不要使用你的 Google 或 Claude 密码。</p><form method="post" action="/consent"><input type="hidden" name="ticket" value="'+esc(ticket)+'"><label>一次性配对码<input type="password" name="pairing" required autocomplete="off" maxlength="128"></label>'+(extended?'<label><input style="width:auto" type="checkbox" name="allow_extended" value="yes">同时授予扩展文件与申请管理权限（默认不选）</label>':'')+(managed?'<label><input style="width:auto" type="checkbox" name="allow_managed" value="yes">同时授予受控任务与跨设备文本复制权限（默认不选）</label>':'')+(desktop?'<label><input style="width:auto" type="checkbox" name="allow_desktop" value="yes">同时授予桌面操作申请权限（默认不选）</label>':'')+(fullAccess?'<label><input style="width:auto" type="checkbox" name="allow_full_access" value="yes"><strong>同时授予完整无限制 Desktop Commander 权限（默认不选）</strong></label>':'')+(fpgaAccess?'<label><input style="width:auto" type="checkbox" name="allow_fpga_access" value="yes"><strong>同时授予 AX7020 FPGA 硬件控制权限（默认不选；必须同时勾选完整工具权限）</strong></label>':'')+'<button type="submit">同意上述访问权限</button></form><p>关闭此页面可取消授权。</p></html>');
    },
    async challengeForAuthorizationCode(client,code){return codeRecord(client,code).params.codeChallenge;},
    async exchangeAuthorizationCode(client,code,_verifier,redirect,resourceUrl){
      const v=codeRecord(client,code);audience(resourceUrl);
      if(redirect!==v.params.redirectUri)throw new InvalidGrantError('Redirect URI mismatch');
      codes.delete(hash(code));return issue(client,nonce(),undefined,extended&&v.extended===true,managed&&v.managed===true,desktop&&v.desktop===true,fullAccess&&v.fullAccess===true,fpgaAccess&&v.fpgaAccess===true);
    },
    async exchangeRefreshToken(client,token,requestedScopes,resourceUrl){
      prune();audience(resourceUrl);scopes(requestedScopes);
      const v=safeString(token)?refresh.get(hash(token)):null;
      if(!v||v.clientId!==client.client_id){audit('refresh_rejected',client.client_id);throw new InvalidGrantError('Invalid refresh token');}
      // Google persistent linking expects the same refresh token; fixed maximum lifetime.
      return issue(client,v.grant,token,v.extended===true,v.managed===true,v.desktop===true,v.fullAccess===true,fpgaAccess&&v.fpgaAccess===true);
    },
    async verifyAccessToken(token){
      assertStore();prune();const v=safeString(token)?access.get(hash(token)):null;
      if(!v)throw new InvalidTokenError('Invalid or expired access token');
      return {token,clientId:v.clientId,scopes:[scope],expiresAt:v.expires,resource,extended:extended&&v.extended===true,managed:managed&&v.managed===true,desktop:desktop&&v.desktop===true,fullAccess:fullAccess&&v.fullAccess===true,fpgaAccess:fpgaAccess&&v.fpgaAccess===true};
    },
    async revokeToken(client,request){
      if(!safeString(request.token))return;
      const v=access.get(hash(request.token))??refresh.get(hash(request.token));
      if(!v||v.clientId!==client.client_id)return;
      for(const map of [access,refresh])for(const [k,x] of map)if(x.grant===v.grant)map.delete(k);
      persist();audit('grant_revoked',client.client_id);
    }
  };
  const consent=async(req,res)=>{
    prune();const {ticket,pairing,allow_extended,allow_managed,allow_desktop,allow_full_access,allow_fpga_access}=req.body??{};
    if(!safeString(ticket)||!safeString(pairing))return res.status(400).send('Invalid consent');
    const record=pending.get(hash(ticket));
    if(!record)return res.status(400).send('Authorization request expired');
    if(!await consumePairing(pairing))return res.status(403).send('Invalid or expired pairing code');
    if(pending.get(hash(ticket))!==record)return res.status(409).send('Authorization request already consumed');
    pending.delete(hash(ticket));
    const code=nonce();codes.set(hash(code),{...record,extended:extended&&allow_extended==='yes',managed:managed&&allow_managed==='yes',desktop:desktop&&allow_desktop==='yes',fullAccess:fullAccess&&allow_full_access==='yes',fpgaAccess:fpgaAccess&&fullAccess&&allow_full_access==='yes'&&allow_fpga_access==='yes',expires:sec()+120});
    const redirect=new URL(record.params.redirectUri);redirect.searchParams.set('code',code);
    if(record.params.state!==undefined)redirect.searchParams.set('state',record.params.state);
    audit('consent_granted',record.clientId);
    // The Google relay may redirect to a second origin. End the form
    // navigation first so strict form-action CSP does not block the hop.
    if(isGoogleCallbackHost(redirect.hostname)){
      res.set('Cache-Control','no-store');
      res.set('Referrer-Policy','no-referrer');
      const target=esc(redirect.href);
      return res.status(200).type('html').send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url='+target+'"><title>授权成功</title><h1>授权成功</h1><p>正在返回 Gemini。如果未自动跳转，请点击下方链接，不要重复提交配对码。</p><p><a rel="noreferrer" href="'+target+'">继续返回 Gemini</a></p></html>');
    }
    return res.redirect(303,redirect.href);
  };
  return {provider,consent};
}

// The pairing file is created by the local administrator and atomically claimed
// before validation. No remote endpoint can mint a pairing code.
export async function privateStateDirectory(directory,workspace){
  if(!directory||!path.isAbsolute(directory))throw Error('Use an absolute private state directory');
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const raw=await fs.lstat(directory);
  if(!raw.isDirectory()||raw.isSymbolicLink())throw Error('State directory must be a real directory');
  const real=await fs.realpath(directory);
  if(process.platform!=='win32'&&(raw.mode&0o077)!==0)throw Error('State directory permissions must be 0700');
  if(process.platform!=='win32'&&typeof process.getuid==='function'&&raw.uid!==process.getuid())throw Error('State directory must belong to the current user');
  if(workspace){
    const shared=await fs.realpath(workspace);
    const inside=(a,b)=>{const rel=path.relative(a,b);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
    if(inside(shared,real)||inside(real,shared))throw Error('State and shared workspace must be separate directories');
  }
  return real;
}

export async function mintPairing(directory){
  directory=await privateStateDirectory(directory);
  const code=nonce(),target=path.join(directory,'pairing.json'),temp=target+'.'+nonce();
  await fs.writeFile(temp,JSON.stringify({hash:hash(code),expires:sec()+600}),{mode:0o600,flag:'wx'});
  await fs.rename(temp,target);
  return code;
}
export function filePairingConsumer(directory){
  return async code=>{
    if(!/^[A-Za-z0-9_-]{43}$/.test(code))return false;
    const target=path.join(directory,'pairing.json'),claim=target+'.claim-'+nonce();
    // Do not consume a correct code for an invalid guess.
    try{
      const first=JSON.parse(await fs.readFile(target,'utf8'));
      if(first.expires<=sec()||!equal(first.hash,hash(code)))return false;
      await fs.rename(target,claim);
      const claimed=JSON.parse(await fs.readFile(claim,'utf8'));
      return claimed.expires>sec()&&equal(claimed.hash,hash(code));
    }catch{return false;}finally{await fs.unlink(claim).catch(()=>{});}
  };
}
export async function createWebGateway({workspace,publicOrigin,port=0,consumePairing,audit=()=>{},devices,authorizationDirectory,workspaceRouter,advanced=false,extended=false,managed=false,desktop=false,fullWorker=false,fullWorkerBridge,fullWorkerOptions={}}){
  const issuer=new URL(publicOrigin);
  if(issuer.port&&issuer.protocol==='https:'&&issuer.port!=='443')throw Error('Public HTTPS must use standard port 443');
  if(issuer.pathname!=='/'||issuer.search||issuer.hash||issuer.username||issuer.password||!(issuer.protocol==='https:'||issuer.protocol==='http:'&&issuer.hostname==='127.0.0.1'))throw Error('Use a canonical HTTPS origin (loopback HTTP only for local tests)');
  const resource=new URL('/mcp',issuer), metadataUrl=new URL('/.well-known/oauth-protected-resource/mcp',issuer);
  const fullEnabled=Boolean(fullWorker||fullWorkerBridge);
  const store=authorizationDirectory?openAuthorizationStore(authorizationDirectory,resource.href,JSON.stringify({policy:advanced?"device-operations-v2":workspaceRouter?"device-workspace-approved-write-v1":devices?"workspace+device-info-v1":"workspace-v1",workspace:await fs.realpath(workspace)})):undefined;
  const backendToken=nonce();
  const backend=await createGateway({workspace,tokens:{web_gateway:backendToken},devices,workspaceRouter,advanced,extended,managed,desktop,audit});
  const ownsBridge=fullEnabled&&!fullWorkerBridge;
  let bridge=fullWorkerBridge??null;
  let fpgaAgent=null;
  if(fullEnabled&&fullWorkerOptions.fpgaAgentConfig?.key){
    try{fpgaAgent=createAx7020AgentBridge({key:fullWorkerOptions.fpgaAgentConfig.key,deviceId:'ax7020'});}
    catch(e){await backend.close();throw e;}
  }
  if(ownsBridge){
    try{bridge=await createFullWorkerBridge({...fullWorkerOptions,fpgaAgent,audit});}
    catch(e){await fpgaAgent?.close();await backend.close();throw e;}
  }
  const app=express();app.disable('x-powered-by');app.set('trust proxy',false);
  const auth=makeAuthorization({issuer,resource,consumePairing,audit,deviceInfo:!!devices,workspaceAccess:!!workspaceRouter,advanced,extended,managed,desktop,fullAccess:fullEnabled,fpgaAccess:!!fpgaAgent,store});
  const options={provider:auth.provider,issuerUrl:issuer,resourceServerUrl:resource,scopesSupported:[scope],resourceName:fullEnabled?'Desktop Commander full multi-device gateway':workspaceRouter?'Desktop Commander approved device workspace':'Desktop Commander read-only workspace'};
  let active=0, consentAttempts=0, consentWindow=sec(), server;
  const lastAuthFailure=new Map();
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",'X-Frame-Options':'DENY'});
    const local='127.0.0.1:'+server?.address()?.port;
    if(req.headers.host!==issuer.host&&req.headers.host!==local)return res.status(403).json({error:'invalid_host'});
    // Exact provider origins, only on protocol endpoints. Browser origin is
    // never an identity credential; /mcp still requires an OAuth access token.
    // The consent form remains strictly same-origin.
    const origin=req.headers.origin;
    const providerOrigins=new Set(['https://gemini.google.com','https://claude.ai']);
    const protocolMethods={
      '/mcp':['GET','POST','DELETE'],
      '/register':['POST'],'/token':['POST'],'/revoke':['POST'],
      '/healthz':['GET'],
      '/.well-known/oauth-authorization-server':['GET'],
      '/.well-known/oauth-protected-resource':['GET'],
      '/.well-known/oauth-protected-resource/mcp':['GET'],
      '/.well-known/openid-configuration':['GET']
    };
    const methods=Object.hasOwn(protocolMethods,req.path)?protocolMethods[req.path]:null;
    if(origin&&origin!==issuer.origin){
      if(!providerOrigins.has(origin)||!methods){
        // Log only normalized origin host (not URL, query, or secrets).
        let hostname=origin==='null'?'null':'invalid';
        try{hostname=new URL(origin).hostname.slice(0,253);}catch{}
        const route=['/authorize','/consent','/mcp','/register','/token','/revoke','/healthz'].includes(req.path)?req.path:methods?'metadata':'other';
        const verb=['GET','POST','OPTIONS','DELETE'].includes(req.method)?req.method:'OTHER';
        audit('origin_rejected_'+hostname+'_'+verb+'_'+route,'browser');
        return res.status(403).json({error:'invalid_origin'});
      }
    }
    if(origin&&(origin===issuer.origin||providerOrigins.has(origin))&&methods){
      const allowedHeaders=['authorization','content-type','accept','mcp-protocol-version','mcp-session-id','last-event-id','x-requested-with','x-goog-api-client'];
      res.vary('Origin');
      res.set('Access-Control-Allow-Origin',origin);
      const originalSetHeader=res.setHeader.bind(res);
      res.setHeader=(name,value)=>originalSetHeader(name,String(name).toLowerCase()==='access-control-allow-origin'?origin:value);
      res.set('Access-Control-Expose-Headers','WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id, Retry-After');
      if(req.method==='OPTIONS'){
        res.vary('Access-Control-Request-Method');res.vary('Access-Control-Request-Headers');
        const requested=String(req.headers['access-control-request-method']??'').toUpperCase();
        const headers=String(req.headers['access-control-request-headers']??'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
        if(!methods.includes(requested)||headers.some(x=>!allowedHeaders.includes(x)))return res.status(403).json({error:'invalid_preflight'});
        return res.status(204).set({'Access-Control-Allow-Methods':methods.join(', '),'Access-Control-Allow-Headers':allowedHeaders.join(', '),'Access-Control-Max-Age':'300'}).end();
      }
      if(!methods.includes(req.method))return res.status(405).set('Allow',methods.join(', ')).end();
    }
    // Do not let the SDK's internal wildcard CORS middleware widen our policy.
    // Trust the direct socket only for the global rate limit; never XFF.
    delete req.headers['x-forwarded-for'];
    delete req.headers['forwarded'];
    const maxLen=fullEnabled&&req.path==='/mcp'?FULL_WORKER_MAX_BODY:RESTRICTED_MAX_BODY;
    if(Number(req.headers['content-length']??0)>maxLen)return res.status(413).json({error:'request_too_large'});
    next();
  });
  app.get('/healthz',(_req,res)=>res.json({status:'ok',mode:fullEnabled?'full-worker-unrestricted':desktop?'device-operations-desktop':managed?'device-operations-managed':extended?'device-operations-extended':advanced?'device-operations':workspaceRouter?'approved-workspace':'read-only',fullAccessAvailable:fullEnabled,fpgaAgentAvailable:!!fpgaAgent,fpgaAgentOnline:fpgaAgent?.status().online??false}));
  if(fpgaAgent){
    app.post('/ax7020/agent/:action',async(req,res)=>fpgaAgent.handleHttp(req,res,req.params.action));
  }
  app.get('/.well-known/oauth-protected-resource',(_req,res)=>res.json({resource:resource.href,authorization_servers:[issuer.href],scopes_supported:[scope],bearer_methods_supported:['header']}));
  app.get('/.well-known/openid-configuration',(_req,res)=>res.json(createOAuthMetadata(options)));
  app.post('/consent',express.urlencoded({extended:false,limit:'4kb'}),async(req,res)=>{
    if(sec()-consentWindow>=60){consentWindow=sec();consentAttempts=0;}
    if(++consentAttempts>30)return res.status(429).send('Too many attempts');
    if(req.headers.origin!==issuer.origin)return res.status(403).send('Invalid consent origin');
    await auth.consent(req,res);
  });
  app.use(mcpAuthRouter(options));
  app.all('/mcp',async(req,res)=>{
    const header=req.headers.authorization;
    const fail=()=>{
      const missing=header===undefined;
      const kind=missing?'mcp_auth_missing':'mcp_auth_rejected',now=sec();
      if(now-(lastAuthFailure.get(kind)??0)>=60){lastAuthFailure.set(kind,now);audit(kind,'unauthenticated');}
      const challenge='Bearer resource_metadata="'+metadataUrl.href+'", scope="mcp"'+(missing?'':', error="invalid_token", error_description="Access token invalid or expired"');
      res.set('WWW-Authenticate',challenge);
      return res.status(401).json({error:missing?'authentication_required':'invalid_token'});
    };
    const token=String(header??'').match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];let identity;
    try{identity=await auth.provider.verifyAccessToken(token);}catch{return fail();}
    if(req.method!=='POST')return res.status(405).set('Allow','POST').end();
    if(!req.is('application/json'))return res.status(415).json({error:'json_required'});
    const useFull=fullEnabled&&identity.fullAccess===true&&bridge!==null;
    const maxConcurrency=useFull?128:8;
    if(active>=maxConcurrency)return res.status(429).json({error:'busy'});active++;
    const started=performance.now();let operationName='invalid_request',toolName, outcome='invalid_request';
    try{
      const reqLimit=useFull?FULL_WORKER_MAX_BODY:RESTRICTED_MAX_BODY;
      const chunks=[];let bytes=0;for await(const c of req){bytes+=c.length;if(bytes>reqLimit)return res.status(413).json({error:'request_too_large'});chunks.push(c);}
      const body=Buffer.concat(chunks);
      let operation;try{operation=JSON.parse(body.toString('utf8'));}catch{return res.status(400).json({error:'invalid_json'});}
      if(!operation||Array.isArray(operation)||typeof operation!=='object')return res.status(400).json({error:'invalid_request'});
      const method=['initialize','notifications/initialized','tools/list','tools/call','ping'].includes(operation.method)?operation.method:'other';
      operationName=method;
      audit('mcp_'+method,identity.clientId);
      if(method==='tools/call'){
        const name=operation.params?.name;
        if(useFull){
          toolName=typeof name==='string'&&/^[a-z0-9_]{1,64}$/.test(name)?name:'unknown';
        }else{
          const names=['list_workspace_directory','read_workspace_text','list_connected_devices','get_device_system_info','list_device_workspace','read_device_workspace_text','search_device_workspace_text','request_device_text_write','get_device_operation_status','get_device_live_metrics','list_device_processes','list_device_installed_apps','request_device_action','get_device_binary_info','read_device_binary_chunk','cancel_device_operation','list_device_operation_history','request_device_binary_copy','request_device_managed_task','get_device_managed_task_status','cancel_device_managed_task','request_cross_device_text_copy','request_device_desktop_action'];
          toolName=names.includes(name)?name:'unknown';
        }
        audit('tool_'+toolName,identity.clientId);
      }
      const targetUrl=useFull?bridge.url:backend.url;
      const targetToken=useFull?bridge.token:backendToken;
      const upstreamTimeout=useFull?305000:(['list_device_processes','list_device_installed_apps','request_device_action','request_device_desktop_action','get_device_live_metrics'].includes(toolName)?35000:10000);
      const upstream=await fetch(targetUrl,{method:'POST',headers:{Authorization:'Bearer '+targetToken,'Content-Type':'application/json',Accept:'application/json, text/event-stream','X-DC-OAuth-Client':identity.clientId,'X-DC-Extended':identity.extended?'1':'0','X-DC-Managed':identity.managed?'1':'0','X-DC-Desktop':identity.desktop?'1':'0','X-DC-FPGA-Access':identity.fpgaAccess?'1':'0',...(req.headers['mcp-protocol-version']?{'MCP-Protocol-Version':String(req.headers['mcp-protocol-version'])}:{})},body,signal:AbortSignal.timeout(upstreamTimeout)});
      res.status(upstream.status);const ct=upstream.headers.get('content-type');if(ct)res.set('Content-Type',ct);
      const response=Buffer.from(await upstream.arrayBuffer());
      outcome=upstream.ok?'http_ok':'http_error';
      if(upstream.ok&&ct?.includes('application/json')){
        try{
          const decoded=JSON.parse(response.toString('utf8'));
          if(decoded?.error||decoded?.result?.isError===true)outcome='rpc_error';
        }catch{outcome='invalid_response';}
      }
      res.send(response);
    }catch(e){outcome=e?.name==='TimeoutError'?'upstream_timeout':'gateway_unavailable';if(!res.headersSent)res.status(502).json({error:'gateway_unavailable'});else res.end();}
    finally{
      active--;
      // Keep only bounded labels and duration. Never log arguments, results,
      // tokens or request IDs. The status is transport status, not task completion.
      audit('mcp_request_finished',identity.clientId,{method:operationName,...(toolName?{tool:toolName}:{}),...(useFull?{mode:'full'}:{}),outcome,httpStatus:res.statusCode,durationMs:Math.round(performance.now()-started)});
    }
  });
  app.use((_req,res)=>res.status(404).json({error:'not_found'}));
  app.use((_err,_req,res,_next)=>res.status(400).json({error:'invalid_request'}));
  server=http.createServer(app);server.requestTimeout=fullEnabled?315000:40000;server.headersTimeout=15000;server.maxConnections=fullEnabled?256:64;
  try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}
  catch(e){if(ownsBridge&&bridge)await bridge.close();await fpgaAgent?.close();await backend.close();throw e;}
  return {server,url:'http://127.0.0.1:'+server.address().port,resource:resource.href,close:async()=>{await new Promise(r=>server.close(r));if(ownsBridge&&bridge)await bridge.close();await fpgaAgent?.close();await backend.close();}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const directory=await privateStateDirectory(process.env.DC_WEB_STATE_DIR,process.env.DC_SHARED_WORKSPACE);
  if(process.argv[2]==='pair'){console.log(await mintPairing(directory));}
  else{
    const workspace=process.env.DC_SHARED_WORKSPACE,publicOrigin=process.env.DC_WEB_PUBLIC_ORIGIN;
    const port=Number(process.env.DC_WEB_PORT??'8767');
    if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port');
    let devices,receiver,timer;
    if(process.env.DC_DEVICE_RECEIVER_CONFIG){
      const c=await readAgentConfig(process.env.DC_DEVICE_RECEIVER_CONFIG);
      devices=createDeviceRegistry();
      let sampling=false;
      const tick=async()=>{if(sampling)return;sampling=true;try{devices.update('mac',await collectSnapshot(workspace));}catch{console.error('Local device sample failed');}finally{sampling=false;}};
      await tick();
      receiver=await createReceiver({...c,registry:devices});
      timer=setInterval(tick,25000);
    }
    let workspaceRouter,worker;
    if(process.env.DC_WORKSPACE_REMOTE_CONFIG){
      if(!devices)throw Error('Device registry required');
      const remote=await readAgentConfig(process.env.DC_WORKSPACE_REMOTE_CONFIG);
      const local=await createWorkspaceService({workspace,approvalDirectory:process.env.DC_APPROVAL_DIR});
      workspaceRouter=makeWorkspaceRouter(local,remote,devices);
      if(process.env.DC_MANAGED_DEVICE_OPS==='1')worker=await startManagedWorker(local);
    }
    const advanced=process.env.DC_ADVANCED_DEVICE_OPS==="1";
    if(advanced&&!workspaceRouter)throw Error("Advanced operations require dedicated workspace routing");
    const extended=process.env.DC_EXTENDED_DEVICE_OPS==="1";
    if(extended&&!advanced)throw Error("Extended operations require advanced mode");
    const managed=process.env.DC_MANAGED_DEVICE_OPS==="1";
    if(managed&&!extended)throw Error("Managed operations require extended mode");
    const desktop=process.env.DC_DESKTOP_DEVICE_OPS==="1";
    if(desktop&&!managed)throw Error("Desktop operations require managed mode");
    const fullWorker=process.env.DC_UNRESTRICTED_FULL_WORKER==="1";
    let fullWorkerOptions={};
    if(fullWorker){
      const remoteDevices=process.env.DC_FULL_WORKER_REMOTES_CONFIG
        ?await loadRemoteDevicesConfig(process.env.DC_FULL_WORKER_REMOTES_CONFIG)
        :{};
      let fpgaAgentConfig=null;
      const fpgaConfigPath=process.env.DC_AX7020_AGENT_CONFIG||path.join(directory,'ax7020-agent.json');
      try{fpgaAgentConfig=await readAgentConfig(fpgaConfigPath);}
      catch(e){if(e?.code!=='ENOENT')throw e;}
      fullWorkerOptions={
        remoteDevices,
        ...(process.env.DC_DEFAULT_DEVICE?{defaultDevice:process.env.DC_DEFAULT_DEVICE}:{}),
        ...(fpgaAgentConfig?{fpgaAgentConfig}:{}),
      };
    }
    const gateway=await createWebGateway({workspace,publicOrigin,port,devices,workspaceRouter,advanced,extended,managed,desktop,fullWorker,fullWorkerOptions,authorizationDirectory:directory,consumePairing:filePairingConsumer(directory),audit:(event,client,details)=>console.error(JSON.stringify({time:new Date().toISOString(),event,client,...details}))});
    console.error('Web MCP origin configured: '+gateway.resource+' (loopback listener only'+(fullWorker?', full-worker enabled':'')+')');
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>void (async()=>{if(timer)clearInterval(timer);await worker?.close();await gateway.close();if(receiver)await receiver.close();process.exit(0);})());
  }
}
