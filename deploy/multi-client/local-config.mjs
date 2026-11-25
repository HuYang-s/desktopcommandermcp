import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
export function localClientConfig(root,node=process.execPath){
  root=path.resolve(root);node=path.resolve(node);
  const entry=path.join(root,'dist','index.js'),preload=path.join(root,'dist','runtime','tunnel-worker-env.js');
  if(!existsSync(entry)||!existsSync(preload)||!existsSync(node))throw Error('Build Desktop Commander and choose an existing Node executable first');
  const args=['--import',pathToFileURL(preload).href,entry,'--offline-startup','--managed-shutdown'];
  return {mcpServers:{'desktop-commander-local':{command:node,args}}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..');
  console.log(JSON.stringify(localClientConfig(root),null,2));
}
