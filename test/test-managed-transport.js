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
  let operationSignal;
  const original=gate.run('read_file',(signal)=>new Promise(resolve=>{release=resolve;operationSignal=signal;}));
  assert.equal((await original).isError,true);
  assert.equal(operationSignal.aborted,true, 'deadline must abort the underlying operation');
  assert.equal((await gate.run('read_file',()=>Promise.resolve(big))).isError,true);
  const write=await gate.run('write_file',()=>Promise.resolve({content:[{type:'text',text:'done'}]}));
  assert.equal(write.content[0].text,'done');
  release({content:[]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await gate.run('read_file',()=>Promise.resolve({content:[]}))).isError,undefined);

  const cancelGate = new ManagedReadBudget(1000, 1);
  const clientController = new AbortController();
  let cancelledSignal;
  let releaseCancelled;
  const cancelledCall = cancelGate.run('read_file', signal => new Promise(resolve => {
    cancelledSignal = signal;
    releaseCancelled = () => resolve({ content: [] });
  }), clientController.signal);
  clientController.abort(new Error('MCP client cancelled request'));
  assert.equal((await cancelledCall).isError, true);
  assert.equal(cancelledSignal.aborted, true, 'MCP cancellation must reach the underlying operation');
  assert.equal((await cancelGate.run('read_file', () => Promise.resolve({ content: [] }))).isError, true, 'slot stays occupied until cancelled I/O actually settles');
  releaseCancelled();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await cancelGate.run('read_file', () => Promise.resolve({ content: [] }))).isError, undefined);
  console.log('PASS managed response budget, deadline abort, MCP cancellation propagation, slot lifecycle and mutation safety');
}
runIfMain(import.meta.url,runTests);
