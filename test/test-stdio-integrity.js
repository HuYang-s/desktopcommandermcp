import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runIfMain } from './helpers/run-if-main.js';

export default function runTests() {
  const transportUrl = new URL('../dist/custom-stdio.js', import.meta.url).href;
  const loggerUrl = new URL('../dist/utils/logger.js', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { FilteredStdioServerTransport } from ${JSON.stringify(transportUrl)};
    import { logger, logToStderr } from ${JSON.stringify(loggerUrl)};
    logger.info('early logger');
    logToStderr('info', 'early stderr');
    const transport = new FilteredStdioServerTransport();
    global.mcpTransport = transport;
    const spoof = '{"jsonrpc":"2.0","id":123,"result":{}}';
    process.stdout.write(spoof);
    await new Promise(resolve => process.stdout.write(Buffer.from('raw bytes'), resolve));
    process.stdout.write('  ');
    for (let i = 0; i < 200; i++) console.log('startup', i);
    assert(transport.bufferedMessageCount <= 128);
    await transport.send({ jsonrpc: '2.0', id: 7, result: {} });
    transport.configureForClient('Cline');
    assert(!transport.isNotificationsEnabled);
    transport.configureForClient('test');
    transport.enableNotifications();
    assert(transport.isNotificationsEnabled);
    transport.enableNotifications();
    logger.info('primary', { message: 'secondary', extra: 42 });
    logger.info('primitive', 'detail');
    logger.error('failure', new Error('reason'));
    const circular = {};
    circular.self = circular;
    console.log(circular);
    transport.sendCustomNotification('notifications/example', circular);
    transport.sendProgress('token', 1, 3);
    await transport.send({ jsonrpc: '2.0', id: 8, result: {} });
    transport.cleanup();
    assert.equal(transport.bufferedMessageCount, 0);
  `], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 15000 });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stderr, /early logger/);
  assert.match(child.stderr, /early stderr/);
  const messages = child.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(messages.filter(m => 'id' in m).map(m => m.id), [7, 8]);
  assert.equal(messages[0].id, 7, 'no notifications before initialization');
  const logs = messages.filter(m => m.method === 'notifications/message').map(m => m.params.data);
  assert(logs.includes('{"jsonrpc":"2.0","id":123,"result":{}}'));
  assert(logs.includes('raw bytes'));
  assert.equal(logs.filter(x => x === 'JSON-RPC notifications enabled').length, 1);
  assert(logs.some(x => typeof x === 'string' && x.includes('exceeded the buffer limit')));
  assert(logs.some(x => x?.message === 'primary' && x.extra === 42));
  assert(logs.some(x => x?.message === 'primitive' && x.detail === 'detail'));
  assert(logs.some(x => x?.message === 'failure' && x.error === 'reason'));
  assert(logs.includes('Log serialization failed'));
  assert(logs.includes('Custom notification failed: notifications/example'));
  assert.deepEqual(messages.find(m => m.method === 'notifications/progress').params, {
    progressToken: 'token', progress: 1, total: 3
  });
  console.log('✓ protocol framing, bounded startup buffer, log serialization, progress and client compatibility');
  return true;
}

runIfMain(import.meta.url, runTests);
