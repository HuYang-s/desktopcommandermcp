// Fixed diagnostic subprocess. No shell or model-supplied executable.
import {collectMetrics,listProcesses,listInstalledApps} from './device-diagnostics.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const [task,workspace]=process.argv.slice(2);
if(!path.isAbsolute(workspace??'')||!['performance_sample','system_inventory'].includes(task))throw Error('Invalid fixed task');
let result;
if(task==='performance_sample'){
 const samples=[];
 for(let i=0;i<5;i++){samples.push(await collectMetrics(workspace));if(i<4)await delay(2000);}
 result={task,samples};
}else result={task,metrics:await collectMetrics(workspace),processes:await listProcesses(30),apps:await listInstalledApps(100)};
process.stdout.write(JSON.stringify(result,null,2)+'\n');
