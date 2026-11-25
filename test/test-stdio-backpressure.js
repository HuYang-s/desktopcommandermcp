import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { runIfMain } from './helpers/run-if-main.js';

const transportUrl = new URL('../dist/custom-stdio.js', import.meta.url).href;

export default async function runTests() {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { FilteredStdioServerTransport } from ${JSON.stringify(transportUrl)};
    const transport = new FilteredStdioServerTransport();
    transport.enableNotifications();
    for (let i = 0; i < 4000; i++) transport.sendLog('info', 'x'.repeat(8192));
    assert(transport.pendingNotificationBytes <= 512 * 1024);
    assert(transport.pendingNotifications <= 256);
    assert(transport.droppedNotifications > 0);
    process.stderr.write(JSON.stringify({ pending: transport.pendingNotificationBytes, dropped: transport.droppedNotifications, rss: process.memoryUsage().rss }) + '\\n');
    await transport.send({ jsonrpc: '2.0', id: 11, result: {} });
    transport.sendLog('info', 'resumed');
    await transport.send({ jsonrpc: '2.0', id: 12, result: {} });
  `], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
  const done = once(child, 'close');
  let stderr = '';
  let output = '';
  try {
    // Until the producer reports its queue, do not consume its stdout.
    const [ready] = await Promise.race([
      once(child.stderr, 'data'),
      done.then(([code, signal]) => { throw new Error(`Producer exited before reporting backpressure: ${code ?? signal}`); }),
    ]);
    stderr += ready.toString();
    child.stderr.on('data', chunk => stderr += chunk);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => output += chunk);
    assert.deepEqual(await done, [0, null], stderr);
    const stats = JSON.parse(stderr.trim());
    assert(stats.pending <= 512 * 1024 && stats.dropped > 0);
    const frames = output.trim().split('\n').map(JSON.parse);
    assert.deepEqual(frames.filter(frame => 'id' in frame).map(frame => frame.id), [11, 12]);
    assert(frames.some(frame => String(frame.params?.data).includes('notifications suppressed')));
    assert(frames.some(frame => frame.params?.data === 'resumed'));
    console.log(`✓ slow stdout: ${stats.pending} pending bytes, ${stats.dropped} dropped notifications, RSS ${Math.round(stats.rss / 1048576)} MiB, RPC replies preserved`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }

  const broken = spawn(process.execPath, ['--input-type=module', '-e', `
    import { FilteredStdioServerTransport } from ${JSON.stringify(transportUrl)};
    const transport = new FilteredStdioServerTransport();
    transport.enableNotifications();
    process.stderr.write('ready');
    await new Promise(resolve => setTimeout(resolve, 300));
    transport.sendLog('info', 'closed pipe');
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!transport.outputFailed) process.exitCode = 1;
  `], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
  const brokenDone = once(broken, 'close');
  try {
    await Promise.race([
      once(broken.stderr, 'data'),
      brokenDone.then(([code, signal]) => { throw new Error(`Broken-pipe producer exited before ready: ${code ?? signal}`); }),
    ]);
    broken.stdout.destroy();
    assert.deepEqual(await brokenDone, [0, null], 'closed stdout must not produce an unhandled EPIPE');
  } finally {
    if (broken.exitCode === null && broken.signalCode === null) broken.kill();
  }
  console.log('✓ closed stdout handled');
}
runIfMain(import.meta.url, runTests);
