import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const preload = new URL('../dist/runtime/tunnel-worker-env.js', import.meta.url).href;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CONTROL_PLANE_|OPENAI_(API_KEY|ADMIN_KEY|ACCESS_TOKEN)$)/i.test(name)));
  Object.assign(env, { control_plane_api_key: 'fixture-only', OPENAI_API_KEY: 'fixture-only', OpenAI_Admin_Key: 'fixture-only', CONTROL_PLANE_CLIENT_KEY: 'fixture-only', DC_TUNNEL_TEST: 'preserved' });
  const child = spawnSync(process.execPath, ['--import', preload, '-e', `console.log(JSON.stringify({ inherited: Object.keys(process.env).filter(name => /^(CONTROL_PLANE_|OPENAI_(API_KEY|ADMIN_KEY|ACCESS_TOKEN)$)/i.test(name)), marker: process.env.DC_TUNNEL_TEST }))`], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { inherited: [], marker: 'preserved' });
  const config = new URL('../dist/config.js', import.meta.url).href;
  const check = `import { MAX_PROCESS_WAIT_MS } from ${JSON.stringify(config)}; console.log(MAX_PROCESS_WAIT_MS)`;
  delete env.DC_MANAGED_TRANSPORT;
  const local = spawnSync(process.execPath, ['--input-type=module', '-e', check], { env, encoding: 'utf8', windowsHide: true });
  const managed = spawnSync(process.execPath, ['--import', preload, '--input-type=module', '-e', check], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(local.status, 0, local.stderr);
  assert.equal(managed.status, 0, managed.stderr);
  assert.equal(local.stdout.trim(), '50000');
  assert.equal(managed.stdout.trim(), '15000');
  console.log('✓ tunnel credentials removed; managed process wait capped at 15s, local default remains 50s');
}
runIfMain(import.meta.url, runTests);
