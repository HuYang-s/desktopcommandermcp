import assert from 'node:assert/strict';
import { limitManagedResponse } from '../dist/utils/managed-response.js';
import { ManagedReadBudget } from '../dist/utils/managed-read-budget.js';
import { runIfMain } from './helpers/run-if-main.js';
export default async function runTests() {
  const big={content:[{type:'text',text:'x'.repeat(2*1024*1024)}]};
  assert.equal(limitManagedResponse('read_file',big).isError,true);
  const mutation=limitManagedResponse('start_process',{...big,structuredContent:{pid:42,status:'running'}});
  assert.equal(mutation.structuredContent.pid,42);
  assert.equal(mutation.structuredContent.responseTruncated,true);
  assert.notEqual(mutation.isError,true);
  assert(Buffer.byteLength(JSON.stringify(mutation))<1048576);
  const gate=new ManagedReadBudget(30,1);
  let release;
  const original=gate.run('read_file',()=>new Promise(resolve=>{release=resolve;}));
  assert.equal((await original).isError,true);
  assert.equal((await gate.run('read_file',()=>Promise.resolve(big))).isError,true);
  const write=await gate.run('write_file',()=>Promise.resolve({content:[{type:'text',text:'done'}]}));
  assert.equal(write.content[0].text,'done');
  release({content:[]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await gate.run('read_file',()=>Promise.resolve({content:[]}))).isError,undefined);
  console.log('PASS managed response budget, read deadline, bounded pending reads, mutation safety');
}
runIfMain(import.meta.url,runTests);
