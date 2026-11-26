// Desktop actions execute only from the target's interactive local approval process.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import path from 'node:path';
const exec=promisify(execFile);
export class DesktopCaptureUnavailable extends Error {
 constructor(){super('Native screen capture unavailable; check screen access and interactive display');this.name='DesktopCaptureUnavailable';}
}
export const desktopActions=['open_workspace','open_calculator','capture_primary_screen'];
async function fixed(file,args,env=process.env){
 await exec(file,args,{env,timeout:12000,maxBuffer:64*1024,windowsHide:true,shell:false});
}
export async function performDesktopAction({action,workspace,state}){
 if(!desktopActions.includes(action)||!path.isAbsolute(workspace)||!path.isAbsolute(state))throw Error('Invalid desktop action');
 const mac=process.platform==='darwin',win=process.platform==='win32';
 if(!mac&&!win)throw Error('Unsupported desktop platform');
 const system=process.env.SystemRoot??'C:\\Windows';
 const ps=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
 if(action==='open_workspace'){
  if(mac)await fixed('/usr/bin/open',[workspace]);
  else await fixed(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; Invoke-Item -LiteralPath $env:DC_LOCAL_WORKSPACE"],{...process.env,DC_LOCAL_WORKSPACE:workspace});
  return {status:'launch_requested'};
 }
 if(action==='open_calculator'){
  if(mac)await fixed('/usr/bin/open',['-b','com.apple.calculator']);
  else await fixed(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; Start-Process -FilePath (Join-Path $env:SystemRoot 'System32/calc.exe')"]);
  return {status:'launch_requested'};
 }
 const temp=await fs.mkdtemp(path.join(state,'capture-'));
 try{
  const file=path.join(temp,'screen.png');
  if(mac){try{await fixed('/usr/sbin/screencapture',['-x','-m','-t','png',file]);}catch{throw new DesktopCaptureUnavailable();}}
  else{
   const script="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $r=[Windows.Forms.Screen]::PrimaryScreen.Bounds; if($r.Width -le 0 -or $r.Height -le 0 -or ([long]$r.Width*$r.Height) -gt 16000000){throw 'Unsupported screen size'}; $b=New-Object Drawing.Bitmap($r.Width,$r.Height); $g=[Drawing.Graphics]::FromImage($b); try{$g.CopyFromScreen($r.Location,[Drawing.Point]::Empty,$r.Size);$b.Save($env:DC_LOCAL_CAPTURE_PATH,[Drawing.Imaging.ImageFormat]::Png)}finally{$g.Dispose();$b.Dispose()}";
   try{await fixed(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{...process.env,DC_LOCAL_CAPTURE_PATH:file});}catch{throw new DesktopCaptureUnavailable();}
  }
  const st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.size<8||st.size>8*1024*1024)throw Error('Capture unavailable or too large');
  const data=await fs.readFile(file);
  if(!data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Not a PNG');
  return {status:'completed',data};
 }finally{await fs.rm(temp,{recursive:true,force:true});}
}
