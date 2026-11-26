import assert from 'node:assert/strict';
import {parseMacGpuStatistics,listInstalledApps,collectMetrics,collectSystemInventory,paginateInstalledApps,DiagnosticDeadlineError,retryInventoryDeadline} from '../deploy/multi-client/device-diagnostics.mjs';
let attempts=0;
assert.equal(await retryInventoryDeadline(async()=>{if(++attempts===1)throw new DiagnosticDeadlineError();return 'synthetic';}),'synthetic');
assert.equal(attempts,2);
attempts=0;
await assert.rejects(retryInventoryDeadline(async()=>{attempts++;throw new DiagnosticDeadlineError();}),DiagnosticDeadlineError);
assert.equal(attempts,2);
attempts=0;
await assert.rejects(retryInventoryDeadline(async()=>{attempts++;throw Error('invalid output');}),/invalid output/);
assert.equal(attempts,1);
const fixture=' "PerformanceStatistics" = {"Device Utilization %"=22,"Renderer Utilization %"=20,"Tiler Utilization %"=21,"In use system memory"=1253457920}';
const [gpu]=parseMacGpuStatistics(fixture);
assert.equal(gpu.utilizationPercent,22);
assert.equal(gpu.rendererPercent,20);
assert.equal(gpu.tilerPercent,21);
assert.equal(gpu.memoryUsedBytes,1253457920);
assert.equal(gpu.temperatureC,null);
assert.equal(gpu.powerW,null);
assert.equal(parseMacGpuStatistics('unrelated')[0],undefined);
assert.equal(parseMacGpuStatistics(' "PerformanceStatistics" = {"Device Utilization %"=101}').length,0);
const inventory=Array.from({length:530},(_,i)=>({name:'App '+String(i).padStart(3,'0')}));
const last=paginateInstalledApps(inventory,10,495);
assert.equal(last.apps.length,5);
assert.equal(last.nextOffset,null);
assert.equal(last.observedTotal,500);
assert.equal(last.sourceMayBeCapped,true);
assert.equal(paginateInstalledApps(inventory,10,500).apps.length,0);
const tied=[{name:'Same',version:'2'},{name:'Same',version:'1'},{name:'A|B',version:'C'},{name:'A',version:'B|C'}];
assert.deepEqual(paginateInstalledApps(tied,10).apps,paginateInstalledApps([...tied].reverse(),10).apps);
assert.equal(paginateInstalledApps(tied,10).apps.length,4);
assert.throws(()=>paginateInstalledApps([],10,501));
await assert.rejects(listInstalledApps(10,-1));
await assert.rejects(listInstalledApps(101,0));
if(['darwin','win32'].includes(process.platform)){
 const first=await listInstalledApps(10,0);
 assert.equal(first.offset,0);assert(first.apps.length<=10);
 if(first.nextOffset!==null){
  const next=await listInstalledApps(10,first.nextOffset);
  assert.equal(next.offset,10);
  assert(next.apps.length<=10);
  assert(!first.apps.some(a=>next.apps.some(b=>a.name===b.name&&a.version===b.version)));
 }
 const end=await listInstalledApps(10,500);
 assert.equal(end.nextOffset,null);assert.equal(end.apps.length,0);
 const m=await collectMetrics(process.cwd());
 assert(Array.isArray(m.gpus));
 const inventory=await collectSystemInventory(process.cwd());
 assert.equal(inventory.metrics.platform,process.platform);
 assert(inventory.processes.processes.length>0&&inventory.processes.processes.length<=30);
 assert(Array.isArray(inventory.apps.apps)&&inventory.apps.apps.length<=100);
 assert(inventory.processes.processes.every(p=>Object.keys(p).every(k=>['pid','name','residentBytes','cpuSeconds','cpuPercent'].includes(k))));

 if(process.platform==='win32')assert(!first.apps.some(a=>a.name.includes('\ufffd')));
}
console.log('PASS GPU fixture, unsupported fields, pagination validation and native diagnostics');
