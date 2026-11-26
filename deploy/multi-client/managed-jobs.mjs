// Runs only the immutable, locally approved task records. The child is a
// fixed shipped diagnostic program; no external command or arbitrary PID.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash} from 'node:crypto';
const MAX=128*1024;
const entry=fileURLToPath(new URL('./managed-task-worker.mjs',import.meta.url));
export const managedTasks=['performance_sample','system_inventory'];
export async function executeManagedTask({task,workspace,cancelled,timeoutMs=(process.platform==='win32'&&task==='system_inventory'?65000:45000)}){
 if(!managedTasks.includes(task)||!path.isAbsolute(workspace))throw Error('Invalid task');
 if(await cancelled())return {status:'cancelled'};
 const env={};for(const k of ['SystemRoot','WINDIR','ProgramFiles','ProgramFiles(x86)','TEMP','TMP','TMPDIR','HOME','USERPROFILE','LANG'])if(process.env[k])env[k]=process.env[k];
 const child=spawn(process.execPath,[entry,task,workspace],{cwd:workspace,env,stdio:['ignore','pipe','pipe'],windowsHide:true,shell:false});
 let reason=null,bytes=0,output=[],finished=false,killTimer,checking=false;
 const stop=why=>{
  if(finished||reason)return;reason=why;child.kill('SIGTERM');
  killTimer=setTimeout(()=>{if(!finished)child.kill('SIGKILL');},2000);killTimer.unref();
 };
 child.stdout.on('data',c=>{bytes+=c.length;if(bytes>MAX){stop('output_limit');output=[];}else if(!reason)output.push(c);});
 child.stderr.on('data',()=>{}); // don't retain diagnostic subprocess stderr
 const deadline=setTimeout(()=>stop('timed_out'),timeoutMs);
 const poll=setInterval(async()=>{if(checking||finished)return;checking=true;try{if(await cancelled())stop('cancelled');}catch{stop('failed');}finally{checking=false;}},250);
 let code;
 try{code=await new Promise(resolve=>{child.once('error',()=>resolve(null));child.once('close',resolve);});}
 finally{finished=true;clearTimeout(deadline);clearTimeout(killTimer);clearInterval(poll);}
 if(reason)return {status:reason};
 if(code===75)return {status:'timed_out'};
 if(code!==0)return {status:'failed'};
 const data=Buffer.concat(output);
 try{const parsed=JSON.parse(data.toString('utf8'));if(parsed.task!==task)throw Error('Unexpected task output');}catch{return {status:'failed'};}
 return {status:'completed',data,sha256:createHash('sha256').update(data).digest('hex')};
}
export async function startManagedWorker(service,{intervalMs=750}={}){
 // only one worker per dedicated device service. On restart never retry an
 // uncertain prior execution. The old worker's diagnostic child cannot write.
 await service.recoverManagedJobs();
 let active=null,closed=false;
 const tick=()=>{if(active||closed)return;active=service.runNextManagedJob(()=>closed).catch(()=>console.error('Managed task worker: operation unavailable')).finally(()=>{active=null;});};
 const timer=setInterval(tick,intervalMs);tick();
 return {async close(){closed=true;clearInterval(timer);await active;}};
}
