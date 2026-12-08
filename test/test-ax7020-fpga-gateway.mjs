import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { createHmac, createHash, randomBytes } from 'node:crypto';
import { createWebGateway } from '../deploy/multi-client/web-gateway.mjs';

const GEMINI_ORIGIN = 'https://gemini.google.com';
const REDIRECT = 'https://oauth-redirect.googleusercontent.com/r/ax7020-fpga-fixture';
const sign = (key, direction, body) => createHmac('sha256', Buffer.from(key, 'base64url')).update(direction + '\n').update(body).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-ax7020-fpga-gateway-'));
const workspace = path.join(root, 'workspace');
const state = path.join(root, 'state');
await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
await fs.mkdir(state, { recursive: true, mode: 0o700 });
const key = randomBytes(32).toString('base64url');
const localWorker = {
  async ping() { return { ok: true, platform: 'darwin', hostname: 'fixture-mac', workerReady: true }; },
  async listTools() { return []; },
  async callTool() { throw Error('no core tool expected in this fixture'); },
  async close() {},
};
let gateway;

try {
  gateway = await createWebGateway({
    workspace,
    publicOrigin: 'http://127.0.0.1',
    port: 0,
    authorizationDirectory: state,
    consumePairing: async value => value === 'fixture-pairing',
    fullWorker: true,
    fullWorkerOptions: { localDeviceId: 'mac', localLabel: 'Mac', localWorker, fpgaAgentConfig: { key } },
  });

  const request = (route, options = {}) => fetch(gateway.url + route, { redirect: 'manual', ...options });
  const form = (route, values, headers = {}) => request(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(values),
  });

  async function authorize({ fpga }) {
    const registered = await request('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_post', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
    });
    assert.equal(registered.status, 201);
    const client = await registered.json();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const resource = new URL('/mcp', 'http://127.0.0.1').href;
    const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'ax7020-state', scope: 'mcp', resource });
    const authorization = await request('/authorize?' + query);
    assert.equal(authorization.status, 200);
    const html = await authorization.text();
    assert(html.includes('allow_full_access'));
    assert(html.includes('allow_fpga_access'));
    const ticket = html.match(/name="ticket" value="([^"]+)"/)[1];
    const consent = await form('/consent', { ticket, pairing: 'fixture-pairing', allow_full_access: 'yes', ...(fpga ? { allow_fpga_access: 'yes' } : {}) }, { Origin: 'http://127.0.0.1' });
    assert.equal(consent.status, 200);
    const relay = await consent.text();
    const callback = relay.match(/http-equiv="refresh" content="0;url=([^"]+)"/)[1].replaceAll('&amp;', '&');
    const code = new URL(callback).searchParams.get('code');
    const tokenResponse = await form('/token', { client_id: client.client_id, client_secret: client.client_secret, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, resource });
    assert.equal(tokenResponse.status, 200);
    return { client, tokens: await tokenResponse.json(), resource };
  }

  async function callMcp(token, method, params = {}) {
    const response = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token, Origin: GEMINI_ORIGIN },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomBytes(4).toString('hex'), method, params }),
    });
    return { status: response.status, body: response.status === 200 ? (await response.json()).result : await response.text() };
  }

  async function agentPost(action, payload) {
    const body = Buffer.from(JSON.stringify(payload));
    const response = await request('/ax7020/agent/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DC-Signature': sign(key, 'request', body) }, body });
    const raw = Buffer.from(await response.arrayBuffer());
    if (response.ok) assert.equal(response.headers.get('X-DC-Signature'), sign(key, 'response', raw));
    return { status: response.status, body: raw.length ? JSON.parse(raw.toString('utf8')) : null };
  }
  const poll = () => agentPost('poll', { device_id: 'ax7020', nonce: randomBytes(24).toString('base64url'), timestamp: Date.now() });

  // A full Desktop Commander grant alone must not include hardware-control tools.
  const noFpga = await authorize({ fpga: false });
  const noFpgaList = await callMcp(noFpga.tokens.access_token, 'tools/list');
  assert.equal(noFpgaList.status, 200);
  assert(!noFpgaList.body.tools.some(tool => tool.name.startsWith('get_fpga_') || tool.name.startsWith('read_fpga_') || tool.name.startsWith('write_fpga_') || tool.name.startsWith('set_fpga_') || tool.name.startsWith('stop_fpga_') || tool.name.startsWith('capture_fpga_')));
  const blocked = await callMcp(noFpga.tokens.access_token, 'tools/call', { name: 'get_fpga_agent_status', arguments: {} });
  assert.equal(blocked.body.isError, true);
  assert.match(blocked.body.content[0].text, /fpga_access_required/);

  // A separate explicit FPGA grant exposes only the documented FPGA tools.
  const enabled = await authorize({ fpga: true });
  const toolList = await callMcp(enabled.tokens.access_token, 'tools/list');
  assert.equal(toolList.status, 200);
  const fpgaTools = toolList.body.tools.filter(tool => tool.name.startsWith('get_fpga_') || tool.name.startsWith('read_fpga_') || tool.name.startsWith('write_fpga_') || tool.name.startsWith('set_fpga_') || tool.name.startsWith('stop_fpga_') || tool.name.startsWith('capture_fpga_'));
  assert.equal(fpgaTools.length, 9);
  for (const tool of fpgaTools) {
    const walk = schema => {
      assert(!('additionalProperties' in schema), tool.name + ' schema contains additionalProperties');
      if (schema.properties) Object.values(schema.properties).forEach(walk);
      if (schema.items) walk(schema.items);
    };
    walk(tool.inputSchema);
  }

  const heartbeat = await poll();
  assert.equal(heartbeat.status, 200);
  const agentStatus = await callMcp(enabled.tokens.access_token, 'tools/call', { name: 'get_fpga_agent_status', arguments: {} });
  assert.equal(agentStatus.status, 200);
  assert.equal(JSON.parse(agentStatus.body.content[0].text).online, true);

  const inventoryCall = callMcp(enabled.tokens.access_token, 'tools/call', { name: 'get_fpga_inventory', arguments: {} });
  let task = null;
  for (let i = 0; i < 40 && !task; i++) {
    await delay(10);
    const next = await poll();
    task = next.body?.task ?? null;
  }
  assert(task, 'AX7020 agent should receive the queued inventory task');
  assert.equal(task.operation, 'get_fpga_inventory');
  const result = await agentPost('result', { device_id: 'ax7020', nonce: randomBytes(24).toString('base64url'), timestamp: Date.now(), task_id: task.id, status: 'completed', result: { board: 'AX7020', available_gpio_count: 63, profile: 'multi_ring_production_r2' } });
  assert.equal(result.status, 200);
  const inventory = await inventoryCall;
  assert.equal(inventory.status, 200);
  assert.deepEqual(JSON.parse(inventory.body.content[0].text), { device_id: 'ax7020', operation: 'get_fpga_inventory', board: 'AX7020', available_gpio_count: 63, profile: 'multi_ring_production_r2' });

  // Refresh must preserve the separately granted FPGA permission.
  const refreshedResponse = await form('/token', { client_id: enabled.client.client_id, client_secret: enabled.client.client_secret, grant_type: 'refresh_token', refresh_token: enabled.tokens.refresh_token, resource: enabled.resource });
  assert.equal(refreshedResponse.status, 200);
  const refreshed = await refreshedResponse.json();
  const refreshedList = await callMcp(refreshed.access_token, 'tools/list');
  assert(refreshedList.body.tools.some(tool => tool.name === 'write_fpga_gpio'));

  console.log('AX7020_FPGA_GATEWAY_PASS oauth_scope_separation=1 fpga_tools=9 agent_rpc=authenticated refresh_persists=1');
} finally {
  if (gateway) await gateway.close();
  await localWorker.close();
  await fs.rm(root, { recursive: true, force: true });
}
