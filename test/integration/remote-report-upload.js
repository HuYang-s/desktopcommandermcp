/** Exercises the built CLI and report uploader against a loopback fixture.
 * Set DC_TEST_LIVE_DIAGNOSTICS=1 to additionally use the deployed upload service.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { runRemote, writeDeviceConfig } from '../helpers/remote-device.js';
import { isTestHome } from '../helpers/test-env.js';
import { runIfMain, skip } from '../helpers/run-if-main.js';

/** Reserved for tests: never a real Supabase user or device. */
const TEST_USER_ID = '00000000-0000-0000-0000-000000000000';
const TEST_DEVICE_ID = '00000000-0000-0000-0000-000000000001';
/** The deployed diagnostics Worker: the test's own address, as the CLI takes none built in. */
const WORKER_URL = 'https://diagnostics.ds-c09.workers.dev';
/** The Worker's report ids: 8 characters without 0, 1, I and O. */
const REPORT_ID = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const RUN_TIMEOUT_MS = 120_000;

/** A JWT-shaped token: the CLI decodes the payload's `sub` and never verifies it. */
function fakeAccessToken(sub) {
  return [{ alg: 'none', typ: 'JWT' }, { sub, exp: 1 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.') + '.unsigned';
}

function savedZip(result, home) {
  const saved = result.output.match(/Saved: (.+\.zip) \(/)?.[1];
  assert.ok(saved, `a "Saved:" line:\n${result.output}`);
  assert.ok(saved.startsWith(home), `the zip is in the test's home: ${saved}`);
  assert.ok(fs.existsSync(saved), `the zip exists: ${saved}`);
  return saved;
}

async function runTests() {
  if (!isTestHome()) {
    skip('remote-report-upload.js writes device.json in the home folder: run it through node test/integration/run-all-integration-tests.js');
    return true;
  }
  const { uploadReport } = await import('../../dist/remote-device/diagnostics/upload.js');

  const home = os.homedir();
  writeDeviceConfig(home, {
    deviceId: TEST_DEVICE_ID,
    session: { access_token: fakeAccessToken(TEST_USER_ID), refresh_token: 'test-refresh-token' },
  });
  let received;
  const fixture = http.createServer(async (request, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (request.method === 'GET' && request.url === '/api/mcp-info') return res.end('{}');
    if (request.method !== 'POST' || request.url !== '/upload') {
      res.writeHead(404);
      return res.end('{}');
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (!body.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) {
      res.writeHead(415);
      return res.end(JSON.stringify({message: 'Expected ZIP'}));
    }
    received = {body, headers: request.headers};
    res.end(JSON.stringify({id: 'ABCDEFGH'}));
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + fixture.address().port;
    const options = {diagnosticsUrl: origin + '/upload', userId: TEST_USER_ID, deviceId: TEST_DEVICE_ID};
    console.log('\n[Case 1] remote --report --no-upload saves the zip');
    const kept = await runRemote({...process.env, MCP_SERVER_URL: origin}, ['--report', '--no-upload'], { timeoutMs: RUN_TIMEOUT_MS });
    assert.strictEqual(kept.code, 0, `exit code ${kept.code}:\n${kept.output}`);
    const zip = savedZip(kept, home);
    assert.ok(!/Sent to|Not sent/.test(kept.output), `no upload line:\n${kept.output}`);
    assert.match(kept.output, /Reply to your support conversation with this file attached\./);
    console.log('[Case 1] PASS - saved, not sent');

    console.log('\n[Case 2] the zip uploads to the Worker');
    const id = await uploadReport(fs.readFileSync(zip), options);
    assert.deepEqual(received.body, fs.readFileSync(zip));
    assert.equal(received.headers['content-type'], 'application/zip');
    assert.equal(received.headers['x-dc-user-id'], TEST_USER_ID);
    assert.equal(received.headers['x-dc-device-id'], TEST_DEVICE_ID);
    assert.match(id, REPORT_ID, `a report id from the Worker: ${id}`);
    console.log(`[Case 2] PASS - report id ${id}`);

    console.log('\n[Case 3] a non-zip is refused with the Worker\'s message');
    await assert.rejects(uploadReport(Buffer.from('not a zip'), options), (error) => {
      assert.match(error.message, /^the server answered 415: \S/, error.message);
      console.log(`[Case 3] PASS - ${error.message}`);
      return true;
    });

    if (process.env.DC_TEST_LIVE_DIAGNOSTICS === '1') {
      const liveId = await uploadReport(received.body, {...options, diagnosticsUrl: WORKER_URL});
      assert.match(liveId, REPORT_ID);
    }
  } finally {
    await new Promise(resolve => fixture.close(resolve));
  }
  return true;
}

runIfMain(import.meta.url, runTests);
