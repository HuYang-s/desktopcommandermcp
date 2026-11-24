import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestEnv } from './helpers/test-env.js';
import { runIfMain } from './helpers/run-if-main.js';

const server = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
async function until(predicate, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for test condition');
    await delay(30);
  }
}

async function checkShutdown(mode) {
  const test = createTestEnv();
  const marker = path.join(test.home, 'node-pid');
  const child = spawn(process.execPath, [server, '--offline-startup', '--managed-shutdown'], { env: test.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const done = once(child, 'close');
  child.stderr.resume();
  child.stdin.on('error', () => {});
  const responses = new Map();
  let id = 0;
  const reader = createInterface({ input: child.stdout });
  reader.on('line', line => {
    const message = JSON.parse(line);
    if ('id' in message) responses.set(message.id, message);
  });
  const send = (method, params, request = true) => {
    const key = request ? ++id : undefined;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: key, method, params }) + '\n');
    return key;
  };
  const rpc = async (method, params) => {
    const key = send(method, params);
    await until(() => responses.has(key));
    const message = responses.get(key);
    assert(!message.error, JSON.stringify(message.error));
    return message.result;
  };
  const pids = [];
  try {
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'managed-test', version: '1.0.0' } });
    send('notifications/initialized', undefined, false);
    const terminal = await rpc('tools/call', { name: 'start_process', arguments: { command: 'node -e "setInterval(()=>{},1000)"', timeout_ms: 500 } });
    assert(!terminal.isError, terminal.content[0].text);
    const terminalPid = Number(/PID (\d+)/.exec(terminal.content[0].text)?.[1]);
    assert(terminalPid > 0 && alive(terminalPid));
    pids.push(terminalPid);
    const virtual = await rpc('tools/call', { name: 'start_process', arguments: { command: 'node:local', timeout_ms: 30000 } });
    const virtualPid = Number(/PID (-\d+)/.exec(virtual.content[0].text)?.[1]);
    assert(virtualPid < 0);
    send('tools/call', { name: 'interact_with_process', arguments: { pid: virtualPid, input: `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(()=>{}, 1000);` } });
    await until(async () => !!(await fs.stat(marker).catch(() => null)));
    const nodePid = Number(await fs.readFile(marker, 'utf8'));
    assert(nodePid > 0 && alive(nodePid));
    pids.push(nodePid);
    const start = Date.now();
    if (mode === 'EOF') child.stdin.end();
    else child.kill(mode);
    const [code, signal] = await done;
    assert.equal(signal, null);
    assert.equal(code, mode === 'EOF' ? 0 : mode === 'SIGTERM' ? 143 : 130);
    await until(() => pids.every(pid => !alive(pid)), 2000);
    console.log(`✓ ${mode} managed shutdown in ${Date.now() - start} ms, terminal and virtual Node process ended`);
  } finally {
    reader.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    test.cleanup();
  }
}

export default async function runTests() {
  // On Windows child.kill(signal) forcibly terminates the process. EOF is
  // the portable graceful worker shutdown contract.
  const modes = process.platform === 'win32' ? ['EOF'] : ['EOF', 'SIGTERM', 'SIGINT'];
  for (const mode of modes) await checkShutdown(mode);
}
runIfMain(import.meta.url, runTests);
