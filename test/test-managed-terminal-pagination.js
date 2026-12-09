import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runIfMain } from './helpers/run-if-main.js';
export default async function runTests() {
  const code = `
    import assert from 'node:assert/strict';
    import { terminalManager } from ${JSON.stringify(new URL('../dist/terminal-manager.js',import.meta.url).href)};
    import { MANAGED_TEXT_PAGE_CHARS } from ${JSON.stringify(new URL('../dist/config.js',import.meta.url).href)};
    const cmd = \`node -e "process.stdout.write('x'.repeat(400000)+String.fromCharCode(10)+'y'.repeat(50000))"\`;
    const result=await terminalManager.executeCommand(cmd,5000);
    let pieces=[], pages=0;
    for(let i=0;i<20;i++){
      const page=terminalManager.readOutputPaginated(result.pid,0,10000);
      assert(page);
      assert(page.lines.join('\\n').length<=MANAGED_TEXT_PAGE_CHARS);
      pieces.push(...page.lines);
      pages++;
      if(page.remaining===0) break;
    }
    assert(pages>1);
    assert.equal(pieces.join(''), 'x'.repeat(400000)+'y'.repeat(50000));
    console.log('PASS terminal response pages preserve complete retained output:',pages);
    process.exit(0);
  `;
  const child=spawnSync(process.execPath,['--import',new URL('../dist/runtime/tunnel-worker-env.js',import.meta.url).href,'--input-type=module','-e',code],{env:{...process.env,DC_UNRESTRICTED_MODE:'0'},encoding:'utf8',timeout:20000,windowsHide:true});
  assert.equal(child.status,0,child.stderr||child.stdout);
  console.log(child.stdout.trim());
}
runIfMain(import.meta.url,runTests);
