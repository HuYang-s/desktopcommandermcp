'use strict';
const secret=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
const $=id=>document.getElementById(id);
let selected=null,cancelSelected=null,filter='pending',busy=false,refreshing=false;
const labels={pending_local_approval:'待审批',queued:'排队中',running:'运行中',cancel_requested:'取消请求中',execution_uncertain:'执行状态不确定',completed:'已完成',launch_requested:'已请求启动',cancelled:'已取消',denied:'已拒绝',expired:'已过期',failed:'失败',failed_precondition_or_io:'条件或读写失败',capture_unavailable:'截图不可用，请检查屏幕录制权限及交互式显示会话',timed_out:'超时',output_limit:'输出超限',interrupted_uncertain:'中断，结果待核实'};
const status=x=>labels[x]??x;
const active=x=>['queued','running','cancel_requested','execution_uncertain'].includes(x);
const cancelable=x=>x.status==='pending_local_approval'||x.operation==='managed_task'&&['queued','running'].includes(x.status);
async function api(route,body){
 const r=await fetch(route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+secret,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store'});
 if(!r.ok)throw Error('操作失败（HTTP '+r.status+'），请刷新或重新打开本机控制中心。');
 return r.json();
}
function message(s){$('msg').textContent=s;}
function button(text,fn){const b=document.createElement('button');b.textContent=text;b.onclick=()=>Promise.resolve(fn()).catch(e=>message(e.message));return b;}
function hide(){selected=null;cancelSelected=null;$('detail').hidden=true;$('cancel-detail').hidden=true;}
async function load(quiet=false){
 if(refreshing||busy)return;
 refreshing=true;
 try{
  const data=await api('/api/operations'),items=data.operations;
  const direct=await api('/api/direct-policy');$('direct-state').textContent=direct.enabled?({1:'常规操作免逐次审批',2:'全部现有操作免逐次审批',3:'仅系统清单和性能采样免逐次审批'}[direct.version])+' · '+direct.authorizedClients+' 个客户端 · 到期 '+new Date(direct.expiresAt).toLocaleString():'已关闭 · 需要逐次审批';$('direct-disable').disabled=!direct.configured;
  $('diagnostics-policy').hidden=direct.configured;
  $('diagnostics-enable').disabled=direct.configured;
  const pending=items.filter(x=>x.status==='pending_local_approval'),running=items.filter(x=>active(x.status)),history=items.filter(x=>x.status!=='pending_local_approval'&&!active(x.status));
  $('stats').replaceChildren();
  for(const [label,value] of [['待审批',pending.length],['执行中 / 待核实',running.length],['历史',history.length],['本机平台',data.platform]]){
   const box=document.createElement('div'),t=document.createElement('span'),v=document.createElement('strong');box.className='stat';t.textContent=label;v.textContent=value;box.append(t,v);$('stats').append(box);
  }
  const rows=filter==='pending'?pending:filter==='active'?running:filter==='history'?history:items;
  $('list').replaceChildren();
  for(const i of rows){
   const a=document.createElement('article'),title=document.createElement('strong'),p=document.createElement('p');
   title.textContent=status(i.status)+(i.authorizationMode==='preauthorized'?' · 预授权':'')+' · '+i.operation+' · '+i.path;
   p.textContent=(i.task??i.action??'')+' | '+i.actor+' | '+i.id.slice(-8)+' | '+new Date(i.at).toLocaleString();
   a.append(title,p);
   if(i.status==='pending_local_approval')a.append(button('查看 '+i.id.slice(-8),()=>show(i.id)));
   if(cancelable(i))a.append(button('取消 '+i.id.slice(-8),()=>showCancel(i)));
   $('list').append(a);
  }
  if(!quiet)message(rows.length?rows.length+' 项操作':'当前没有匹配的操作。');
 }finally{refreshing=false;}
}
async function show(id){
 const r=await api('/api/request?id='+encodeURIComponent(id));hide();selected=r;
 $('meta').textContent='申请者：'+r.request.actor+' | '+r.request.operation+' | '+r.request.path+' | '+r.request.id+' | 原文件 SHA256：'+(r.request.expectedSha256||'新文件');
 if(r.request.provenance)$('meta').textContent+=' | 源设备：'+r.request.provenance.device+' | 源文件：'+r.request.provenance.path+' | 源 SHA256：'+r.request.provenance.sha256;
 $('content').textContent=r.request.operation==='desktop_action'?(r.request.action==='capture_primary_screen'?'警告：批准后截取主屏幕并保存到共享目录。请先隐藏敏感窗口。目标：'+r.request.path:'请求本机打开：'+r.request.action+'。启动请求不代表窗口已经显示。'):r.request.operation==='mkdir'?'创建目录：'+r.request.path:['copy','copy_binary'].includes(r.request.operation)?'复制 '+r.request.source+' → '+r.request.path+'\n源 SHA256: '+r.request.expectedSha256:['diagnostic_report','managed_task'].includes(r.request.operation)?'执行固定诊断：'+r.request.task+'\n报告：'+r.request.path:r.request.content;
 $('confirm').value='';$('detail').hidden=false;
}
function showCancel(i){hide();cancelSelected=i;$('cancel-meta').textContent=status(i.status)+' · '+i.operation+' · '+i.path+' · '+i.id;$('cancel-confirm').value='';$('cancel-detail').hidden=false;}
async function decide(action){
 if(!selected||busy)return;
 const {request,digest}=selected;
 if(action==='approve'&&$('confirm').value!==request.id.slice(-8)){message('确认编号不匹配。');return;}
 busy=true;$('approve').disabled=$('deny').disabled=true;
 let r;
 try{r=await api('/api/decision',{id:request.id,digest,action,confirmation:$('confirm').value});hide();}
 finally{busy=false;$('approve').disabled=$('deny').disabled=false;}
 await load();message('处理结果：'+r.status+'（'+status(r.status)+'）');
}
async function cancel(){
 if(!cancelSelected||busy)return;
 const i=cancelSelected;
 if($('cancel-confirm').value!==i.id.slice(-8)){message('确认编号不匹配。');return;}
 busy=true;$('cancel-submit').disabled=true;let r;
 try{r=await api('/api/cancel',{id:i.id,confirmation:$('cancel-confirm').value});hide();}
 finally{busy=false;$('cancel-submit').disabled=false;}
 await load();message('取消结果：'+status(r.status));
}
for(const b of document.querySelectorAll('[data-filter]'))b.onclick=()=>{filter=b.dataset.filter;for(const t of document.querySelectorAll('[data-filter]'))t.setAttribute('aria-pressed',String(t===b));hide();load().catch(e=>message(e.message));};
$('reload').onclick=()=>load().catch(e=>message(e.message));
$('approve').onclick=()=>decide('approve').catch(e=>message(e.message));
$('deny').onclick=()=>decide('deny').catch(e=>message(e.message));
$('close-detail').onclick=$('cancel-close').onclick=hide;
$('cancel-submit').onclick=()=>cancel().catch(e=>message(e.message));
$('local-task-path').value='report-'+new Date().toISOString().replace(/[^0-9]/g,'').slice(0,14)+'.txt';
$('local-task-create').onclick=async()=>{
 if(busy)return;
 busy=true;$('local-task-create').disabled=true;
 let r;
 try{r=await api('/api/local-task',{task:$('local-task-type').value,path:$('local-task-path').value});}
 catch(e){message(e.message);}
 finally{busy=false;$('local-task-create').disabled=false;}
 if(r){filter='pending';for(const b of document.querySelectorAll('[data-filter]'))b.setAttribute('aria-pressed',String(b.dataset.filter==='pending'));await load();await show(r.requestId);message('已创建本机任务，等待确认。');}
};
$('diagnostics-enable').onclick=async()=>{
 const clientId=$('diagnostics-client').value.trim();
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(clientId)){message('请输入有效的 OAuth 客户端 ID。');return;}
 try{
  await api('/api/authorize-diagnostics',{clientId});
  $('diagnostics-client').value='';
  await load();
  message('该客户端已获准在 24 小时内执行系统清单和性能采样。');
 }catch(e){message(e.message);}
};
$('direct-disable').onclick=async()=>{try{await api('/api/direct-disable',{confirmation:'DISABLE'});await load();message('已关闭本机直接执行，新任务恢复审批。');}catch(e){message(e.message);}};
let windowSelected=null,windowExpires=0;
function closeWindow(){windowSelected=null;$('window-detail').hidden=true;}
$('windows-load').onclick=async()=>{
 $('windows-load').disabled=true;closeWindow();
 try{
  const d=await api('/api/windows');windowExpires=d.expiresAt;$('windows-list').replaceChildren();
  for(const r of d.rows){
   const a=document.createElement('article'),p=document.createElement('p');
   p.textContent=r.name+' · PID '+r.pid+(r.frontmost?' · 当前前台':'');
   a.append(p,button('选择 '+r.id.slice(-8),()=>{windowSelected=r;$('window-meta').textContent=r.name+' · '+r.id.slice(-8)+'（选择有效期 60 秒）';$('window-confirm').value='';$('window-detail').hidden=false;}));$('windows-list').append(a);
  }
  message('本机识别 '+d.rows.length+' 个应用或主窗口');
 }catch(e){message(e.message);}finally{$('windows-load').disabled=false;}
};
$('window-close').onclick=closeWindow;
$('window-activate').onclick=async()=>{
 if(!windowSelected||Date.now()>=windowExpires){message('选择已过期，请重新读取应用。');closeWindow();return;}
 const id=windowSelected.id;
 if($('window-confirm').value!==id.slice(-8)){message('确认编号不匹配。');return;}
 $('window-activate').disabled=true;
 try{const r=await api('/api/window-activate',{id,confirmation:$('window-confirm').value});message(r.status==='activation_requested'?'系统接受激活请求；请检查实际前台窗口。':'系统未确认激活，可能受到焦点限制。');}
 catch(e){message(e.message);}finally{closeWindow();$('windows-list').replaceChildren();$('window-activate').disabled=false;}
};
if(!/^[A-Za-z0-9_-]{43}$/.test(secret))message('此页面缺少有效本机会话。请重新启动审批工具。');
else {load().catch(e=>message(e.message));const timer=setInterval(()=>{if(!selected&&!cancelSelected&&!windowSelected&&!document.hidden)load(true).catch(e=>{message(e.message);clearInterval(timer);});},3000);}
