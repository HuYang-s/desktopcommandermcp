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
  console.log('✓ tunnel credentials removed before worker startup; unrelated environment preserved');
}
runIfMain(import.meta.url, runTests);
