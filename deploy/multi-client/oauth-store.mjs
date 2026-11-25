// Private, atomic encrypted authorization state. Key is protected by OS file
// permissions, not Keychain. Never copy this directory to a shared workspace.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

function checkFile(file,max){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>max)throw Error('Invalid authorization state file');
 if(process.platform!=='win32'&&((st.mode&0o077)!==0||st.uid!==process.getuid()))throw Error('Authorization state must be private and owned by this user');
}
function atomic(file,data){
 const tmp=file+'.'+randomBytes(12).toString('hex')+'.tmp';
 let fd;
 try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,file);}
 finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
export function openAuthorizationStore(directory,resource,capability){
 const keyPath=path.join(directory,'oauth-key.bin'),statePath=path.join(directory,'oauth-state.enc');
 const context=Buffer.from(JSON.stringify({version:1,resource,capability}));
 if(!fs.existsSync(keyPath)){
   if(fs.existsSync(statePath))throw Error('Authorization key missing; restore locally or reset state explicitly');
   const fd=fs.openSync(keyPath,'wx',0o600);
   try{fs.writeFileSync(fd,randomBytes(32));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 }
 checkFile(keyPath,32);const key=fs.readFileSync(keyPath);if(key.length!==32)throw Error('Invalid authorization key');
 let initial={clients:[],access:[],refresh:[]};
 if(fs.existsSync(statePath)){
   checkFile(statePath,2*1024*1024);
   const b=fs.readFileSync(statePath);if(b.length<29)throw Error('Invalid authorization state');
   const d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAAD(context);d.setAuthTag(b.subarray(12,28));
   initial=JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8'));
   if(!Array.isArray(initial.clients)||!Array.isArray(initial.access)||!Array.isArray(initial.refresh)||initial.clients.length>64||initial.access.length>512||initial.refresh.length>128)throw Error('Invalid authorization state structure');
 }
 return {initial,save(value){
   const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(context);
   const encrypted=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);
   atomic(statePath,Buffer.concat([iv,c.getAuthTag(),encrypted]));
 }};
}
