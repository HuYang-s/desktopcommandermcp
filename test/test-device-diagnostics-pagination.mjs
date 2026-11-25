import assert from 'node:assert/strict';
import {parseMacGpuStatistics,listInstalledApps,collectMetrics} from '../deploy/multi-client/device-diagnostics.mjs';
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
 if(process.platform==='win32')assert(!first.apps.some(a=>a.name.includes('\ufffd')));
}
console.log('PASS GPU fixture, unsupported fields, pagination validation and native diagnostics');
