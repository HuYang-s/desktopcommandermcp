import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { createAx7020AgentBridge } from '../deploy/multi-client/ax7020-agent-bridge.mjs';

const sign = (key, direction, body) => createHmac('sha256', Buffer.from(key, 'base64url')).update(direction + '\n').update(body).digest('hex');

async function fixture(t) {
  const key = randomBytes(32).toString('base64url');
  const bridge = createAx7020AgentBridge({ key });
  const server = http.createServer((req, res) => {
    const action = new URL(req.url, 'http://127.0.0.1').pathname.split('/').at(-1);
    void bridge.handleHttp(req, res, action);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/ax7020/agent';
  t.after(async () => { await bridge.close(); await new Promise(resolve => server.close(resolve)); });
  async function post(action, data, { badSignature = false } = {}) {
    const body = Buffer.from(JSON.stringify(data));
    const response = await fetch(url + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DC-Signature': badSignature ? '0'.repeat(64) : sign(key, 'request', body) }, body });
    const bytes = Buffer.from(await response.arrayBuffer());
    const signature = response.headers.get('x-dc-signature');
    if (response.ok) assert.equal(signature, sign(key, 'response', bytes));
    return { status: response.status, body: bytes.length ? JSON.parse(bytes.toString('utf8')) : null };
  }
  const heartbeat = async () => post('poll', { device_id: 'ax7020', nonce: randomBytes(24).toString('base64url'), timestamp: Date.now() });
  return { bridge, post, heartbeat };
}

test('AX7020 FPGA tools reject offline access and reserved GPIO channels', async t => {
  const f = await fixture(t);
  assert.equal(f.bridge.status().online, false);
  await assert.rejects(f.bridge.callTool('get_fpga_inventory', {}, 'gemini-test'), /offline/);
  await assert.rejects(f.bridge.callTool('read_fpga_gpio', { channels: [66] }, 'gemini-test'), /reserved/);
  await assert.rejects(f.bridge.callTool('write_fpga_gpio', { mode: 'physical', outputs: [{ channel: 35, value: 1, duration_ms: 100 }] }, 'gemini-test'), /invalid GPIO/);
});

test('authenticated agent heartbeat, MCP tool dispatch and signed result round-trip', async t => {
  const f = await fixture(t);
  const heartbeat = await f.heartbeat();
  assert.equal(heartbeat.status, 200);
  assert.equal(heartbeat.body.ok, true);
  assert.equal(f.bridge.status().online, true);

  const pending = f.bridge.callTool('get_fpga_inventory', {}, 'gemini-test');
  const picked = await f.heartbeat();
  assert.equal(picked.body.task.operation, 'get_fpga_inventory');
  const result = await f.post('result', {
    device_id: 'ax7020', nonce: randomBytes(24).toString('base64url'), timestamp: Date.now(),
    task_id: picked.body.task.id, status: 'completed', result: { available_gpio_count: 63, profile: 'multi_ring_production_r2' },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await pending, { device_id: 'ax7020', operation: 'get_fpga_inventory', available_gpio_count: 63, profile: 'multi_ring_production_r2' });
});

test('physical GPIO request is validated and passed to the AX7020 agent without weakening its hardware guard', async t => {
  const f = await fixture(t);
  await f.heartbeat();
  const pending = f.bridge.callTool('write_fpga_gpio', { mode: 'physical', outputs: [{ channel: 0, value: 1, duration_ms: 100 }] }, 'gemini-test');
  const rejected = assert.rejects(pending, /external hardware permit/);
  const picked = await f.heartbeat();
  assert.deepEqual(picked.body.task.arguments, { mode: 'physical', outputs: [{ channel: 0, value: 1, duration_ms: 100 }] });
  await f.post('result', { device_id: 'ax7020', nonce: randomBytes(24).toString('base64url'), timestamp: Date.now(), task_id: picked.body.task.id, status: 'failed', error: 'external hardware permit CH66 is not stable/high' });
  await rejected;
});

test('agent RPC rejects bad signatures and replayed nonces', async t => {
  const f = await fixture(t);
  const nonce = randomBytes(24).toString('base64url');
  const body = { device_id: 'ax7020', nonce, timestamp: Date.now() };
  assert.equal((await f.post('poll', body, { badSignature: true })).status, 401);
  assert.equal((await f.post('poll', body)).status, 200);
  assert.equal((await f.post('poll', body)).status, 400);
});
