import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ToolHistory, toolHistory } from '../dist/utils/toolHistory.js';
import { isTestHome } from './helpers/test-env.js';
import { runIfMain, skip } from './helpers/run-if-main.js';
export default async function runTests() {
  if (!isTestHome()) return skip('history test requires isolated home');
  const history = new ToolHistory();
  try {
    const big = 'x'.repeat(8*1024*1024);
    const args = { content:big };
    const output = { content:[{type:'text',text:'short'}], structuredContent:{content:big}, _meta:{content:big} };
    history.addCall('write_file', args, output);
    const r = history.getRecentCalls({maxResults:1})[0];
    assert.equal(r.arguments.omitted,true);
    assert(!r.output.structuredContent && !r.output._meta);
    assert.match(r.output.content[0].text,/omitted from history/);
    assert(JSON.stringify(r).length < 1024);
    const small = {path:'example.txt'};
    history.addCall('read_file',small,{content:[{type:'text',text:'hello'}]});
    small.path='changed';
    assert.equal(history.getRecentCalls({maxResults:1})[0].arguments.path,'example.txt');
    for(let i=0;i<1200;i++)history.addCall('read_file',{i},{content:[{type:'text',text:'ok'}]});
    assert.equal(history.getStats().queuedWrites,1000);
    assert.equal(history.getStats().totalEntries,1000);
    await history.cleanup();
    const filename = history.getStats().historyFile;
    assert(fs.statSync(filename).size < 1024*1024);
    console.log('✓ history caps arguments, structured content and write queue; snapshots are independent');
    fs.writeFileSync(filename, big+'\n'+JSON.stringify({timestamp:new Date().toISOString(),toolName:'fixture',arguments:{},output:{content:[{type:'text',text:'ok'}]}})+'\n');
    const reloaded = new ToolHistory();
    try {
      assert.equal(reloaded.getRecentCalls({maxResults:1})[0].toolName,'fixture');
      assert(fs.statSync(filename).size < 1024);
      console.log('✓ oversized legacy history is trimmed using a bounded tail read');
    } finally { await reloaded.cleanup(); }
  } finally { await history.cleanup(); await toolHistory.cleanup(); }
}
runIfMain(import.meta.url,runTests);
