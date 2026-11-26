// Bounded, fixed-command diagnostics. No caller-supplied executable, arguments,
// environment, command line, URL, or filesystem path is passed to a subprocess.
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
const exec=promisify(execFile);
const text=(v,n=160)=>String(v??'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,n);
const num=v=>v===null||v===undefined||v===''?null:Number.isFinite(Number(v))?Math.max(0,Number(v)):null;
export const WINDOWS_DIAGNOSTIC_TIMEOUT_MS=25000;
export class DiagnosticDeadlineError extends Error {
 constructor(){super('Fixed diagnostic deadline exceeded');this.name='DiagnosticDeadlineError';}
}
// A single retry of a read-only, fixed inventory probe is safe. Do not retry
// malformed results, permission failures, or arbitrary command execution.
export async function retryInventoryDeadline(probe){
 try{return await probe();}catch(error){
  if(!(error instanceof DiagnosticDeadlineError))throw error;
  return probe();
 }
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const psExe=()=>path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
async function fixed(file,args,timeout=4500){
 try{
  const {stdout}=await exec(file,args,{timeout,maxBuffer:512*1024,windowsHide:true,encoding:'utf8'});
  return stdout;
 }catch(error){
  // Node marks its deadline termination as killed. Buffer and spawn errors are not retryable.
  if(error.killed===true&&error.code===null)throw new DiagnosticDeadlineError();
  throw error;
 }
}
// A cold PowerShell process on a loaded Windows host may take several seconds
// before executing the fixed diagnostic. Keep it bounded independently of the
// faster POSIX probes; the private RPC budget must exceed this deadline.
async function powershell(script){
 // Encode the fixed, internal program as UTF-16LE, the documented PowerShell
 // input format. This preserves JSON quotes and avoids native argument parsing.
 const program="[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; "+script;
 return fixed(psExe(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],WINDOWS_DIAGNOSTIC_TIMEOUT_MS);
}
function cpuTicks(){return os.cpus().reduce((a,c)=>{for(const [k,v] of Object.entries(c.times)){a.total+=v;if(k==='idle')a.idle+=v;}return a;},{total:0,idle:0});}
async function cpuPercent(){const a=cpuTicks();await wait(350);const b=cpuTicks();return b.total>a.total?Math.round(1000*(1-(b.idle-a.idle)/(b.total-a.total)))/10:null;}
async function memMac(){
 const [vm,swap,pressure]=await Promise.allSettled([fixed('/usr/bin/vm_stat',[]),fixed('/usr/sbin/sysctl',['-n','vm.swapusage']),fixed('/usr/bin/memory_pressure',['-Q'])]);
 const v=vm.status==='fulfilled'?vm.value:'',page=Number(v.match(/page size of (\d+) bytes/)?.[1]??0);
 const pages={};for(const line of v.split('\n')){const m=line.match(/^([^:]+):\s*(\d+)\./);if(m)pages[m[1]]=Number(m[2]);}
 const get=k=>page&&Number.isFinite(pages[k])?pages[k]*page:null;
 return {freeBytes:get('Pages free'),inactiveBytes:get('Pages inactive'),speculativeBytes:get('Pages speculative'),wiredBytes:get('Pages wired down'),compressedPhysicalBytes:get('Pages occupied by compressor'),swapUsage:swap.status==='fulfilled'?text(swap.value,220):null,pressureFreePercent:pressure.status==='fulfilled'?num(pressure.value.match(/free percentage:\s*(\d+)%/i)?.[1]):null};
}
async function gpuWindows(){
 const candidates=[path.join(process.env.SystemRoot??'C:\\Windows','System32','nvidia-smi.exe'),path.join(process.env.ProgramFiles??'C:\\Program Files','NVIDIA Corporation','NVSMI','nvidia-smi.exe')];
 for(const f of candidates){
  try{await fs.access(f);const out=await fixed(f,['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw','--format=csv,noheader,nounits']);
   return out.trim().split(/\r?\n/).filter(Boolean).slice(0,8).map(l=>{const [name,util,used,total,temp,power]=l.split(',').map(x=>x.trim());return {name:text(name),utilizationPercent:num(util),memoryUsedMiB:num(used),memoryTotalMiB:num(total),temperatureC:num(temp),powerW:num(power)};});
  }catch{}
 }
 return [];
}
export function parseMacGpuStatistics(stdout){
 const rows=[];
 for(const line of stdout.split('\n')){
  if(!line.includes('"PerformanceStatistics" = {'))continue;
  const read=key=>{const m=line.match(new RegExp('"'+key+'"\\s*=\\s*(\\d+)'));return m?num(m[1]):null;};
  const validPercent=v=>v!==null&&v<=100?v:null;
  const utilizationPercent=validPercent(read('Device Utilization %'));
  const rendererPercent=validPercent(read('Renderer Utilization %'));
  const tilerPercent=validPercent(read('Tiler Utilization %'));
  const memoryUsedBytes=read('In use system memory');
  if([utilizationPercent,rendererPercent,tilerPercent,memoryUsedBytes].every(x=>x===null))continue;
  rows.push({name:'Apple GPU',utilizationPercent,rendererPercent,tilerPercent,memoryUsedBytes,memoryTotalMiB:null,temperatureC:null,powerW:null,source:'IOAccelerator PerformanceStatistics',memoryScope:'driver-reported unified memory; not dedicated VRAM'});
  if(rows.length===8)break;
 }
 return rows;
}
async function gpuMac(){try{return parseMacGpuStatistics(await fixed('/usr/sbin/ioreg',['-r','-c','IOAccelerator','-d','1','-l']));}catch{return [];}}
export async function collectMetrics(workspace){
 const tasks=[cpuPercent(),fs.statfs(workspace),process.platform==='darwin'?memMac():Promise.resolve(null),process.platform==='win32'?gpuWindows():process.platform==='darwin'?gpuMac():Promise.resolve([])];
 const [cpu,disk,mac,gpu]=await Promise.allSettled(tasks);
 return {sampledAt:new Date().toISOString(),platform:process.platform,cpuUtilizationPercent:cpu.status==='fulfilled'?cpu.value:null,uptimeSeconds:Math.floor(os.uptime()),memory:{totalBytes:os.totalmem(),osReportedFreeBytes:os.freemem(),macOS:mac.status==='fulfilled'?mac.value:null},disk:disk.status==='fulfilled'?{totalBytes:disk.value.blocks*disk.value.bsize,availableBytes:disk.value.bavail*disk.value.bsize,scope:'shared workspace volume'}:null,gpus:gpu.status==='fulfilled'?gpu.value:[],notes:['CPU is sampled over approximately 350 ms.','OS-reported free memory is not equivalent to memory pressure.','GPU telemetry is optional; empty means unavailable, not zero usage.']};
}
// Use one native process snapshot with bounded, read-only per-process fields.
// Protected or exited processes may not expose CPU time; preserve null rather than aborting the report.
const windowsProcessesScript=[
  "$items=New-Object 'System.Collections.Generic.List[object]';",
  "foreach($p in [System.Diagnostics.Process]::GetProcesses()){try{$name=$p.ProcessName;$id=$p.Id;$rss=$p.WorkingSet64;$items.Add([pscustomobject]@{Id=$id;ProcessName=$name;WorkingSet64=$rss;CPU=$null})}catch{}finally{$p.Dispose()}};",
  "$top=@($items | Sort-Object WorkingSet64 -Descending | Select-Object -First 50); foreach($row in $top){$p=$null;try{$p=[System.Diagnostics.Process]::GetProcessById($row.Id);$row.CPU=$p.TotalProcessorTime.TotalSeconds}catch{}finally{if($p){$p.Dispose()}}}; ConvertTo-Json -InputObject $top -Compress"
].join(' ');
const windowsAppsScript=[
   "$items=New-Object 'System.Collections.Generic.List[object]';",
   "$roots=@(@{h=[Microsoft.Win32.Registry]::LocalMachine;p='Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'},@{h=[Microsoft.Win32.Registry]::LocalMachine;p='Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'},@{h=[Microsoft.Win32.Registry]::CurrentUser;p='Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'});",
   "foreach($root in $roots){if($items.Count -ge 500){break};$key=$null;try{$key=$root.h.OpenSubKey($root.p,$false);if($null -eq $key){continue};foreach($name in $key.GetSubKeyNames()){if($items.Count -ge 500){break};$sub=$null;try{$sub=$key.OpenSubKey($name,$false);if($null -eq $sub){continue};$display=$sub.GetValue('DisplayName');if($display){$items.Add([pscustomobject]@{DisplayName=[string]$display;DisplayVersion=[string]$sub.GetValue('DisplayVersion')})}}catch{}finally{if($sub){$sub.Dispose()}}}}catch{}finally{if($key){$key.Dispose()}}};",
   "ConvertTo-Json -InputObject @($items.ToArray()) -Compress"
].join(' ');

function parseWindowsProcesses(out){
 const parsed=JSON.parse(out||'[]');
 return (Array.isArray(parsed)?parsed:[parsed]).map(x=>({pid:num(x.Id),name:text(x.ProcessName),residentBytes:num(x.WorkingSet64),cpuSeconds:num(x.CPU)}));
}
function parseWindowsApps(out){
 const parsed=JSON.parse(out||'[]');
 return (Array.isArray(parsed)?parsed:[parsed]).map(x=>({name:text(x.DisplayName),version:text(x.DisplayVersion,80)}));
}
function processReport(rows,limit){
 return {sampledAt:new Date().toISOString(),sort:'resident memory descending',processes:rows.filter(x=>x.pid>0).sort((a,b)=>b.residentBytes-a.residentBytes).slice(0,limit),note:'Process names only; no command lines, arguments, environment variables or account names.'};
}
// Cold Windows runners should not launch two PowerShell runtimes concurrently.
// Collect both required inventories in one fixed process; no partial-success fallback.
export async function collectSystemInventory(workspace){
 if(process.platform!=='win32'){
  const [metrics,processes,apps]=await Promise.all([collectMetrics(workspace),listProcesses(30),listInstalledApps(100)]);
  return {metrics,processes,apps};
 }
 const command="$processJson=& { "+windowsProcessesScript+" }; $appsJson=& { "+windowsAppsScript+" }; ";
 const raw=await retryInventoryDeadline(()=>powershell(command+" Write-Output ('{\"processes\":'+$processJson+',\"apps\":'+$appsJson+'}')"));
 const parsed=JSON.parse(raw);
 if(!Array.isArray(parsed.processes)||!Array.isArray(parsed.apps))throw Error('Invalid inventory output');
 const rows=parseWindowsApps(JSON.stringify(parsed.apps));
 return {metrics:await collectMetrics(workspace),processes:processReport(parseWindowsProcesses(JSON.stringify(parsed.processes)),30),apps:paginateInstalledApps(rows,100,0,{sourceMayBeCapped:rows.length>=500})};
}
export async function listProcesses(limit=20){
 if(!Number.isInteger(limit)||limit<1||limit>50)throw Error('limit must be 1-50');
 let rows=[];
 if(process.platform==='win32'){
  rows=parseWindowsProcesses(await powershell(windowsProcessesScript));
 }else if(process.platform==='darwin'){
  const out=await fixed('/bin/ps',['-axo','pid=,rss=,%cpu=,comm=','-m']);
  rows=out.split('\n').map(l=>{const m=l.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.+)$/);return m?{pid:Number(m[1]),name:text(path.basename(m[4].trim())),residentBytes:Number(m[2])*1024,cpuPercent:num(m[3])}:null;}).filter(Boolean);
 }else throw Error('Unsupported OS');
 return processReport(rows,limit);
}
export async function listInstalledApps(limit=50,offset=0){
 if(!Number.isInteger(offset)||offset<0||offset>500)throw Error('offset must be 0-500');
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('limit must be 1-100');
 let rows=[];
 if(process.platform==='darwin'){
  for(const base of ['/Applications','/System/Applications']){
   try{for(const x of await fs.readdir(base,{withFileTypes:true}))if(x.isDirectory()&&x.name.endsWith('.app'))rows.push({name:text(x.name.slice(0,-4))});}catch{}
  }
 }else if(process.platform==='win32'){
  // Use RegistryKey's direct read-only API instead of materializing every
  // uninstall registration as a PowerShell provider object. Return only names
  // and versions, stop at the existing 500-registration cap, close every key.
  rows=parseWindowsApps(await powershell(windowsAppsScript));
 }else throw Error('Unsupported OS');
 return paginateInstalledApps(rows,limit,offset,{sourceMayBeCapped:process.platform==='win32'&&rows.length>=500});
}

// Keep the returned cursor within the public schema's 0-500 range even if a
// device has more than 500 distinct registrations. A capped inventory is
// explicitly marked; observedTotal counts the accessible snapshot, not all apps.
export function paginateInstalledApps(rows,limit=50,offset=0,{sourceMayBeCapped=false}={}){
 if(!Number.isInteger(offset)||offset<0||offset>500)throw Error('offset must be 0-500');
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('limit must be 1-100');
 const compare=(a,b)=>a<b?-1:a>b?1:0;
 const unique=[...new Map(rows.filter(x=>x.name).map(x=>[JSON.stringify([x.name.toLowerCase(),x.version??'']),x])).values()].sort((a,b)=>a.name.localeCompare(b.name)||compare(a.name,b.name)||compare(a.version??'',b.version??''));
 const visible=unique.slice(0,500);
 const end=Math.min(offset+limit,visible.length);
 return {apps:visible.slice(offset,end),offset,limit,observedTotal:visible.length,nextOffset:end<visible.length?end:null,truncated:end<visible.length,sourceMayBeCapped:sourceMayBeCapped||unique.length>500,note:'Registered applications only, not a complete software inventory; at most 500 accessible registrations; no installation paths or product keys. Pages are fresh sorted snapshots; installations may change between calls.'};
}
