import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/tunnel-launch-preflight.mjs', import.meta.url));
// Retain only normal OS variables so the fixture is independent of existing profiles.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:TUNNEL_CLIENT_|CONTROL_PLANE_|MCP_|HEALTH_|PID_FILE$|LOG_|ALLOW_REMOTE_UI$|OPEN_WEB_UI$|ADMIN_UI_|HARPOON_|CLOUDFLARED_|TRACING_)/i.test(key)));
function run(extra = {}) {
  return spawnSync(process.execPath, [script], { env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true });
}
assert.equal(run().status, 0);
assert.equal(run({ HTTPS_PROXY: 'http://127.0.0.1:1234', CA_BUNDLE: 'fixture.pem', CONTROL_PLANE_ORGANIZATION_ID: 'fixture-org' }).status, 0);
for (const key of ['CONTROL_PLANE_BASE_URL', 'control_plane_tunnel_id', 'MCP_COMMAND', 'MCP_SERVER_URL', 'HEALTH_LISTEN_ADDR', 'LOG_HTTP_RAW_UNSAFE', 'ALLOW_REMOTE_UI', 'TUNNEL_CLIENT_PROFILE', 'TRACING_FILE', 'HARPOON_TARGETS']) {
  const result = run({ [key]: 'PRIVATE_FIXTURE_VALUE' });
  assert.equal(result.status, 1, key);
  assert.ok(result.stderr.includes(key), key);
  assert.ok(!result.stderr.includes('PRIVATE_FIXTURE_VALUE'), key);
}
console.log('PASS offline preflight, conflicting overrides, case-insensitive checks and no value disclosure.');
