// Dedicated suite: upstream's test runner discovers .js only, and these
// fixtures have different platform and external executable requirements.
import {readdirSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import path from 'node:path';
const {values}=parseArgs({options:{browser:{type:'boolean'},tunnel:{type:'string'}}});
if(!['darwin','win32'].includes(process.platform))throw Error('Connector suite requires macOS or Windows for native diagnostics');
const dir=path.dirname(fileURLToPath(import.meta.url));
const root=path.dirname(dir);
const env={...process.env,DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'};
const browser='test-web-gateway-browser.mjs',tunnel='test-tunnel-health.mjs';
const files=readdirSync(dir).filter(n=>/^test-.*\.mjs$/.test(n)&&n!==browser&&n!==tunnel).sort();
if(values.browser){
 if(!env.DC_BROWSER_EXECUTABLE){
  const {default:puppeteer}=await import('puppeteer');
  env.DC_BROWSER_EXECUTABLE=puppeteer.executablePath();
 }
 if(!path.isAbsolute(env.DC_BROWSER_EXECUTABLE)||!existsSync(env.DC_BROWSER_EXECUTABLE))throw Error('Browser executable missing; set DC_BROWSER_EXECUTABLE to a local Chrome executable');
 files.push(browser);
}else{
 delete env.DC_BROWSER_EXECUTABLE;
 console.log('NOT RUN: real browser fixtures (enable with --browser)');
}
if(values.tunnel&&(!path.isAbsolute(values.tunnel)||!existsSync(values.tunnel)))throw Error('--tunnel requires an existing absolute path to the official client');
if(!values.tunnel)console.log('NOT RUN: official tunnel binary fixtures (enable with --tunnel PATH)');
const run=args=>{
 const result=spawnSync(process.execPath,args,{cwd:root,env,stdio:'inherit',windowsHide:true,timeout:15*60*1000});
 if(result.error)console.error(result.error.message);
 return result.status===0&&!result.error;
};
let ok=run(['--test','--test-concurrency=1','--test-timeout=90000',...files.map(n=>path.join(dir,n))]);
if(values.tunnel)ok=run([path.join(dir,tunnel),values.tunnel])&&ok;
process.exitCode=ok?0:1;
