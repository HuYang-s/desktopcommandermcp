import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { expectedToolNames } from '../deploy/desktop-commander-tool-inventory.mjs';
import { selectTunnelCandidate, macTunnelPids } from '../deploy/tunnel-health-selection.mjs';
assert.deepEqual(macTunnelPids(' 37246 /opt/tunnel-client\n 45578 /Users/test/Long Directory/tunnel-client\n 99 /bin/not-tunnel-client\n 100 /bin/tunnel-client-helper\n 45578 /another/tunnel-client\n 0 tunnel-client'), [37246, 45578]);

const script = fileURLToPath(new URL('../deploy/check-tunnel-health.mjs', import.meta.url));
const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const client = process.argv[2];
if (!client) throw new Error('Pass the absolute path of the official tunnel-client.');
const fixture = (pid, server, initialized = true) => ({ pid, port: 30000 + pid, mcp: { server, initialized } });
const target = fixture(1, 'desktop-commander');
const other = fixture(2, 'codex-native');
const unavailable = fixture(3, 'desktop-commander', false);
assert.equal(selectTunnelCandidate([other, target, unavailable], 'desktop-commander'), target);
assert.throws(() => selectTunnelCandidate([target, other], undefined), /Unable to select a unique/);
assert.throws(() => selectTunnelCandidate([other, unavailable], 'desktop-commander'), /Unable to select a unique/);
assert.throws(() => selectTunnelCandidate([target, fixture(4, 'desktop-commander')], 'desktop-commander'), /Unable to select a unique/);
console.log('PASS multiple-listener selection, ambiguity and missing match.');
const now = Math.floor(Date.now() / 1000);
let ready = true;
let poll = now;
let serverName = 'desktop-commander';
let serverVersion = packageVersion;
let toolNames = Array.from({ length: 25 }, (_, index) => `fixture_${index}`);
let toolsComplete = true;
let initialized = true;
let limited = false;
let partial = false;
let responseMode = 'normal';
const server = createServer((request, response) => {
  if (request.url === '/healthz') { response.end('live'); return; }
  if (request.url === '/readyz') { response.statusCode = ready ? 200 : 503; response.end(ready ? 'ready' : 'not ready'); return; }
  if (request.url === '/metrics') {
    response.end(poll === null ? '' : `# TYPE commands_poll_last_successful_timestamp_seconds gauge\ncommands_poll_last_successful_timestamp_seconds ${poll}\n`);
    return;
  }
  if (request.url === '/health/mcp') {
    response.setHeader('Content-Type', 'application/json');
    if (responseMode === 'oversize') { response.end('x'.repeat(1024 * 1024 + 1)); return; }
    if (responseMode === 'invalid') { response.end('invalid JSON'); return; }
    if (responseMode === 'null') { response.end('null'); return; }
    if (responseMode === 'missing') { response.statusCode = 404; response.end(); return; }
    if (responseMode === 'redirect') { response.writeHead(302, { Location: '/healthz' }); response.end(); return; }
    response.end(JSON.stringify({ status: 'ok', limited, details: { child_state: 'running', evidence: 'same_child', initialize: { ok: initialized, identity_complete: true, server_name: serverName, server_version: serverVersion }, tools_list: { ok: true, complete: toolsComplete, partial, tool_names: toolNames } } }));
    return;
  }
  response.statusCode = 404;
  response.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = String(server.address().port);
function run(args) {
  return new Promise(resolve => {
    execFile(process.execPath, [script, '--client', client, ...args], { timeout: 20000 }, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 124) : 0, stdout, stderr: stderr || error?.message || "" }));
  });
}
async function verify(expectedCode, args, check) {
  const result = await run(args);
  assert.equal(result.code, expectedCode, result.stderr || result.stdout);
  if (check) check(JSON.parse(result.stdout));
}
const args = ['--port', port, '--max-poll-age', '120', '--json'];
try {
  await verify(0, args, report => { assert.equal(report.diagnostic_ok, true); assert.equal(report.poll_fresh, true); assert.equal(report.listener_ownership_verified, null); });
  if (['darwin', 'win32', 'linux'].includes(process.platform)) {
    await verify(0, [...args, '--pid', String(process.pid)], report => assert.equal(report.listener_ownership_verified, true));
    const mismatch = await run([...args, '--pid', String(process.ppid)]);
    assert.equal(mismatch.code, 1);
    assert.match(mismatch.stderr, /does not own the IPv4 loopback listener/);
    console.log('PASS listener ownership and mismatched PID rejection.');
  }
  const identityArgs = [...args, '--expected-server', 'desktop-commander', '--expected-tools', '25'];
  await verify(0, identityArgs, report => { assert.equal(report.mcp_identity.tools_ok, true); assert.equal(report.mcp_identity.inventory_complete, true); assert.equal(report.mcp_identity.version, packageVersion); assert.equal(report.mcp_identity.version_ok, true); assert.deepEqual(report.failures, []); });
  serverVersion = '0.3.3';
  await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.version_ok, false); assert.deepEqual(report.failures, ['worker_version_mismatch']); });
  serverVersion = null;
  await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.version, null); assert.deepEqual(report.failures, ['worker_version_unreported']); });
  serverVersion = packageVersion;
  await verify(2, [...args, '--exact-tools'], report => assert.deepEqual(report.failures, ['unexpected_tool_names']));
  const originalToolNames = toolNames;
  toolNames = [...expectedToolNames].reverse();
  await verify(0, [...args, '--exact-tools'], report => assert.equal(report.mcp_identity.exact_tool_names, true));
  toolNames[0] = 'replacement_fixture';
  await verify(2, [...args, '--exact-tools'], report => assert.equal(report.mcp_identity.exact_tool_names, false));
  toolNames = originalToolNames;
  await verify(1, [...args, '--exact-tools', '--expected-tools', '24']);
  await verify(1, [...args, '--exact-tools', '--expected-server', 'codex-native']);
  serverName = 'codex-native';
  await verify(2, identityArgs, report => assert.deepEqual(report.failures, ['unexpected_mcp_server']));
  serverName = 'desktop-commander';
  toolsComplete = false;
  await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.tools_ok, false); assert.equal(report.mcp_identity.inventory_complete, false); assert.deepEqual(report.failures, ['tool_inventory_unverified']); });
  toolsComplete = true;
  toolNames.push(toolNames[0]);
  await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.tools_ok, false); assert.equal(report.mcp_identity.inventory_complete, false); assert.deepEqual(report.failures, ['tool_inventory_unverified']); });
  toolNames.pop();
  toolNames = toolNames.slice(0, 24);
  await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.tool_count, 24); assert.equal(report.mcp_identity.inventory_complete, true); assert.deepEqual(report.failures, ['unexpected_tool_count']); });
  toolNames.push('fixture_24');
  for (const invalidName of [null, 42, '', '  ']) {
    serverName = invalidName;
    await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.server, null); assert.deepEqual(report.failures, ['mcp_not_initialized']); });
  }
  serverName = 'desktop-commander';
  initialized = false;
  await verify(2, identityArgs, report => assert.deepEqual(report.failures, ['mcp_not_initialized']));
  initialized = true;
  limited = true;
  await verify(2, identityArgs, report => assert.deepEqual(report.failures, ['mcp_not_initialized']));
  limited = false;
  partial = true;
  await verify(2, identityArgs, report => assert.deepEqual(report.failures, ['tool_inventory_unverified']));
  partial = false;
  for (const mode of ['oversize', 'invalid', 'null', 'missing', 'redirect']) {
    responseMode = mode;
    await verify(2, identityArgs, report => { assert.equal(report.mcp_identity.inventory_complete, false); assert.deepEqual(report.failures, ['mcp_health_unavailable']); });
  }
  responseMode = 'normal';
  await verify(0, identityArgs, report => assert.deepEqual(report.failures, []));
  console.log('PASS MCP identity, invalid/limited responses, oversized payload, redirect rejection, incomplete inventory and tool-count mismatch.');
  poll = now - 600;
  await verify(2, args, report => { assert.equal(report.control_plane_poll.ok, true); assert.equal(report.poll_fresh, false); assert.ok(report.failures.includes('poll_timestamp_invalid_or_stale')); });
  poll = now + 600;
  await verify(2, args, report => assert.equal(report.poll_fresh, false));
  poll = null;
  await verify(2, args, report => { assert.equal(report.control_plane_poll.ok, false); assert.ok(report.failures.includes('control_plane_poll_failed')); });
  ready = false;
  poll = now;
  await verify(2, args, report => { assert.equal(report.readyz.ok, false); assert.ok(report.failures.includes('readiness_failed')); });
  await verify(1, ['--port', '65536']);
  await verify(1, ['--pid', '42']);
  await verify(1, ['--port', port, '--max-poll-age', '0']);
  await verify(1, ['--list', '--port', port]);
  await verify(1, ['--port', port, '--expected-server', '']);
  await verify(1, ['--port', port, '--expected-tools', '0']);
  console.log('PASS healthy, stale/future poll, missing poll, unready and invalid arguments.');
} finally {
  await new Promise(resolve => server.close(resolve));
}
await verify(2, args, report => assert.equal(report.healthz.ok, false));
console.log('PASS closed loopback endpoint.');
