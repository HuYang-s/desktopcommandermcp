'use strict';
const secret=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
const $=id=>document.getElementById(id);
let selected=null;
async function api(route,body){
 const r=await fetch(route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+secret,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store'});
 if(!r.ok)throw Error('操作失败（HTTP '+r.status+'），请刷新或重新打开本机审批。');
 return r.json();
}
function message(s){$('msg').textContent=s;}
async function load(){
 selected=null;$('detail').hidden=true;$('list').replaceChildren();
 const items=await api('/api/pending');
 if(!items.length){message('没有待审批申请。');return;}
 message(items.length+' 项待审批');
 for(const i of items){
  const a=document.createElement('article'),p=document.createElement('p'),b=document.createElement('button');
  p.textContent=i.operation+' · '+i.path+' · '+(i.operation==='create'||i.operation==='replace'?i.bytes+' 字节':'需本机执行')+' · '+new Date(i.expiresAt).toLocaleString();
  b.textContent='查看 '+i.id.slice(-8);b.onclick=()=>show(i.id).catch(e=>message(e.message));
  a.append(p,b);$('list').append(a);
 }
}
async function show(id){
 const r=await api('/api/request?id='+encodeURIComponent(id));selected=r;
 $('meta').textContent='申请者：'+r.request.actor+' | '+r.request.operation+' | '+r.request.path+' | '+r.request.id+' | 原文件 SHA256：'+(r.request.expectedSha256||'新文件');
 if(r.request.provenance)$('meta').textContent+=' | 源设备：'+r.request.provenance.device+' | 源文件：'+r.request.provenance.path+' | 源 SHA256：'+r.request.provenance.sha256;
 $('content').textContent=r.request.operation==='desktop_action'?(r.request.action==='capture_primary_screen'?'警告：批准后将截取目标电脑主屏幕，并立即将 PNG 保存到共享目录。请先关闭或隐藏任何敏感窗口。目标：'+r.request.path:'请求本机打开：'+r.request.action+'。启动请求不代表应用已成功显示。'):r.request.operation==='mkdir'?'Create directory: '+r.request.path:['copy','copy_binary'].includes(r.request.operation)?'Copy '+r.request.source+' → '+r.request.path+'\nSource SHA256: '+r.request.expectedSha256:['diagnostic_report','managed_task'].includes(r.request.operation)?'Run fixed local diagnostic (managed task queues for background execution): '+r.request.task+'\nSave report to: '+r.request.path:r.request.content;$('confirm').value='';$('detail').hidden=false;
}
async function decide(action){
 if(!selected)return;
 const {request,digest}=selected;
 if(action==='approve'&&$('confirm').value!==request.id.slice(-8)){message('确认编号不匹配。');return;}
 $('approve').disabled=$('deny').disabled=true;
 try{const r=await api('/api/decision',{id:request.id,digest,action,confirmation:$('confirm').value});await load();message('处理结果：'+r.status);}
 finally{$('approve').disabled=$('deny').disabled=false;}
}
$('reload').onclick=()=>load().catch(e=>message(e.message));
$('approve').onclick=()=>decide('approve').catch(e=>message(e.message));
$('deny').onclick=()=>decide('deny').catch(e=>message(e.message));
if(!/^[A-Za-z0-9_-]{43}$/.test(secret))message('此页面缺少有效本机会话。请重新启动审批工具。');
else load().catch(e=>message(e.message));