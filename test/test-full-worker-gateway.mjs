// End-to-end regression for Full-Power Multi-Device Gemini Web Gateway:
// OAuth 2.1 + HTML meta-refresh relay + Gemini JSON Schema normalization +
// persistent local/remote Desktop Commander workers + HMAC RPC + Excel/DOCX +
// interactive REPL persistence + screenshot + window control + large binary transfer.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { createWebGateway, mintPairing, filePairingConsumer } from '../deploy/multi-client/web-gateway.mjs';
import { openAuthorizationStore } from '../deploy/multi-client/oauth-store.mjs';
import { createLocalFullWorker, createFullWorkerRPC, callFullWorkerRPC } from '../deploy/multi-client/full-worker-rpc.mjs';
import { createFullWorkerBridge, prepareCoreToolArguments, resolveDeviceId } from '../deploy/multi-client/worker-bridge.mjs';

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const SYNTHETIC_PNG = Buffer.concat([PNG_MAGIC, Buffer.from('synthetic-screen-capture-payload')]);
const GEMINI_ORIGIN = 'https://' + ['gemini', 'google', 'com'].join('.');
const GOOGLE_REDIRECT = 'https://' + ['oauth-redirect', 'googleusercontent', 'com'].join('.') + '/r/dc-full-fixture';

function assertGeminiSafeSchema(schema, trail = 'root') {
  assert(schema && typeof schema === 'object' && !Array.isArray(schema), trail + ' must be an object');
  for (const forbidden of ['$schema', 'anyOf', 'oneOf', 'allOf', 'const', 'propertyNames', 'additionalProperties']) {
    assert(!(forbidden in schema), trail + ' contains Gemini-incompatible keyword: ' + forbidden);
  }
  assert.equal(typeof schema.type, 'string', trail + ' must declare explicit type');
  if (typeof schema.minimum === 'number') assert(schema.minimum > -2_147_483_648, trail + ' minimum overflows int32');
  if (typeof schema.maximum === 'number') assert(schema.maximum < 2_147_483_647, trail + ' maximum overflows int32');
  if (schema.type === 'object') {
    assert(schema.properties && typeof schema.properties === 'object', trail + ' object must declare properties');
    for (const [k, v] of Object.entries(schema.properties)) {
      assertGeminiSafeSchema(v, trail + '.' + k);
    }
  }
  if (schema.type === 'array') {
    assertGeminiSafeSchema(schema.items, trail + '[]');
  }
}

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-full-gateway-'));
const dirs = {
  share: path.join(dir, 'share'),
  auth: path.join(dir, 'auth'),
  macHome: path.join(dir, 'mac-home'),
  winHome: path.join(dir, 'win-home'),
  macWork: path.join(dir, 'mac-work'),
  winWork: path.join(dir, 'win-work'),
};
for (const d of Object.values(dirs)) await fs.mkdir(d, { recursive: true, mode: 0o700 });
await fs.writeFile(path.join(dirs.share, 'demo.txt'), 'restricted fixture');

const key = randomBytes(32).toString('base64url');
const openedTargets = [];
const activatedWindows = [];

const makeMockWindowInvoke = label => async (op, target) => {
  if (op === 'list') {
    return [
      { pid: 4242, identity: '1001', name: label + ' Editor', frontmost: false },
      { pid: 4243, identity: '1002', name: 'Terminal', frontmost: true },
    ];
  }
  if (op === 'activate') {
    activatedWindows.push({ label, ...target });
    return { requested: true };
  }
  throw Error('unexpected window op');
};

const makeMockCapture = () => async ({ savePath, returnImage = true } = {}) => {
  let savedPath = null;
  if (savePath) {
    savedPath = path.resolve(savePath);
    await fs.mkdir(path.dirname(savedPath), { recursive: true });
    await fs.writeFile(savedPath, SYNTHETIC_PNG);
  }
  return {
    status: 'completed',
    platform: process.platform,
    bytes: SYNTHETIC_PNG.length,
    sha256: createHash('sha256').update(SYNTHETIC_PNG).digest('hex'),
    mimeType: 'image/png',
    savedPath,
    imageIncluded: returnImage !== false,
    ...(returnImage !== false ? { base64: SYNTHETIC_PNG.toString('base64') } : {}),
  };
};

const makeMockOpen = label => async target => {
  openedTargets.push({ label, target });
  return { status: 'launch_requested', target, platform: process.platform };
};

// Isolated HOME/USERPROFILE so tests never mutate the operator's real Desktop Commander config.
const localWorker = createLocalFullWorker({
  env: { HOME: dirs.macHome, USERPROFILE: dirs.macHome },
  workspace: dirs.macWork,
  unrestricted: true,
  captureScreenImpl: makeMockCapture(),
  windowInvokeImpl: makeMockWindowInvoke('Mac'),
  openTargetImpl: makeMockOpen('Mac'),
});

const remoteWorker = createLocalFullWorker({
  env: { HOME: dirs.winHome, USERPROFILE: dirs.winHome },
  workspace: dirs.winWork,
  unrestricted: true,
  captureScreenImpl: makeMockCapture(),
  windowInvokeImpl: makeMockWindowInvoke('Windows'),
  openTargetImpl: makeMockOpen('Windows'),
});

let rpc;
let bridge;
let gateway;

try {
  // 1. Unit checks for argument normalization and device_id resolution.
  assert.equal(resolveDeviceId('Windows', ['mac', 'windows'], 'mac'), 'windows');
  assert.equal(resolveDeviceId('macOS', ['mac', 'windows'], 'mac'), 'mac');
  assert.equal(resolveDeviceId(undefined, ['mac', 'windows'], 'mac'), 'mac');
  assert.equal(resolveDeviceId('unknown-box', ['mac', 'windows'], 'mac'), null);

  const procArgs = prepareCoreToolArguments(
    'start_process',
    { command: 'echo hi', timeout_ms: 999999, device_id: 'Win', shell: null },
    { availableDevices: ['mac', 'windows'], defaultDevice: 'mac', maxProcessWaitMs: 18_000 }
  );
  assert.equal(procArgs.deviceId, 'windows');
  assert.equal(procArgs.args.timeout_ms, 18_000);
  assert(!('shell' in procArgs.args));

  const cfgArgs = prepareCoreToolArguments(
    'set_config_value',
    { key: 'allowedDirectories', value: '[]', device_id: 'Mac' },
    { availableDevices: ['mac', 'windows'], defaultDevice: 'mac' }
  );
  assert.deepEqual(cfgArgs.args.value, []);
  console.log('PASS device_id aliases, null stripping, timeout capping and JSON coercion');

  // 2. Start remote full-worker HMAC RPC and verify signature protection.
  rpc = await createFullWorkerRPC({
    bind: '127.0.0.1',
    expectedPeer: '127.0.0.1',
    port: 0,
    key,
    worker: remoteWorker,
    test: true,
  });

  await assert.rejects(
    callFullWorkerRPC({
      url: rpc.url,
      key: randomBytes(32).toString('base64url'),
      operation: 'ping',
      test: true,
    }),
    /401|unavailable/
  );

  // 2b. Verify Tailscale userspace-networking loopback + Host header mode.
  const tsRpc = await createFullWorkerRPC({
    bind: '127.0.0.1',
    expectedPeer: '127.0.0.1',
    tailscaleAddress: '100.78.29.3',
    port: 0,
    key,
    worker: remoteWorker,
  });
  try {
    const tsPort = tsRpc.server.address().port;
    const badHost = await fetch('http://127.0.0.1:' + tsPort + '/full-worker-rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(badHost.status, 403);
  } finally {
    await tsRpc.close();
  }

  // 3. Create Full Worker Bridge and OAuth Web Gateway.
  bridge = await createFullWorkerBridge({
    localDeviceId: 'mac',
    localLabel: 'Mac',
    localWorker,
    remoteDevices: {
      windows: { label: 'Windows', url: rpc.url, key, test: true },
    },
    defaultDevice: 'mac',
  });

  const origin = 'https://' + ['dc-full', 'example'].join('.');
  const resource = origin + '/mcp';
  const redirect = GOOGLE_REDIRECT;
  const auditEvents = [];

  gateway = await createWebGateway({
    workspace: dirs.share,
    publicOrigin: origin,
    authorizationDirectory: dirs.auth,
    consumePairing: filePairingConsumer(dirs.auth),
    fullWorker: true,
    fullWorkerBridge: bridge,
    audit: (event, client, details) => auditEvents.push({ event, client, details }),
  });

  const req = (p, o = {}) => fetch(gateway.url + p, { redirect: 'manual', ...o });
  const form = (p, data, h = {}) =>
    req(p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...h },
      body: new URLSearchParams(data),
    });

  const health = await (await req('/healthz')).json();
  assert.equal(health.mode, 'full-worker-unrestricted');
  assert.equal(health.fullAccessAvailable, true);

  async function pairClient({ allowFull }) {
    const reg = await req('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    assert.equal(reg.status, 201);
    const c = await reg.json();
    const creds = { client_id: c.client_id, client_secret: c.client_secret };
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({
      client_id: c.client_id,
      redirect_uri: redirect,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'full-state',
      scope: 'mcp',
      resource,
    });
    const authRes = await req('/authorize?' + q);
    assert.equal(authRes.status, 200);
    const html = await authRes.text();
    assert(html.includes('allow_full_access'));
    const ticket = html.match(/name="ticket" value="([^"]+)"/)[1];
    const pairing = await mintPairing(dirs.auth);

    const consent = await form(
      '/consent',
      { ticket, pairing, ...(allowFull ? { allow_full_access: 'yes' } : {}) },
      { Origin: origin }
    );
    assert.equal(consent.status, 200);
    assert.equal(consent.headers.get('referrer-policy'), 'no-referrer');
    const relayHtml = await consent.text();
    const href = relayHtml.match(/http-equiv="refresh" content="0;url=([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
    assert(href, 'Google callback must return HTML meta-refresh relay');
    const cb = new URL(href);
    assert.equal(cb.searchParams.get('state'), 'full-state');

    const tok = await form('/token', {
      ...creds,
      grant_type: 'authorization_code',
      code: cb.searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri: redirect,
      resource,
    });
    assert.equal(tok.status, 200);
    return { creds, tokens: await tok.json() };
  }

  const callMcp = async (accessToken, method, params = {}) => {
    const r = await req('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer ' + accessToken,
        Origin: GEMINI_ORIGIN,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return { status: r.status, body: r.status === 200 ? (await r.json()).result : await r.text() };
  };

  // 4. Restricted client (allow_full_access NOT checked) remains strictly isolated.
  const restricted = await pairClient({ allowFull: false });
  const restrictedList = await callMcp(restricted.tokens.access_token, 'tools/list');
  assert.equal(restrictedList.status, 200);
  assert.deepEqual(
    restrictedList.body.tools.map(t => t.name).sort(),
    ['list_workspace_directory', 'read_workspace_text']
  );
  const blockedProc = await callMcp(restricted.tokens.access_token, 'tools/call', {
    name: 'start_process',
    arguments: { command: 'echo blocked' },
  });
  assert.equal(blockedProc.body.isError, true);
  console.log('PASS opt-in isolation: non-full grant stays strictly restricted');

  // 5. Full-access client sees all 32 Gemini-normalized tools & preserves grant on refresh.
  const full = await pairClient({ allowFull: true });
  const refreshedRes = await form('/token', {
    ...full.creds,
    grant_type: 'refresh_token',
    refresh_token: full.tokens.refresh_token,
    resource,
  });
  assert.equal(refreshedRes.status, 200);
  const refreshed = await refreshedRes.json();
  const token = refreshed.access_token;

  const fullList = await callMcp(token, 'tools/list');
  assert.equal(fullList.status, 200);
  assert.equal(fullList.body.tools.length, 32);
  for (const tool of fullList.body.tools) {
    assertGeminiSafeSchema(tool.inputSchema, tool.name);
  }
  const startProcTool = fullList.body.tools.find(t => t.name === 'start_process');
  assert(!startProcTool.inputSchema.required?.includes('timeout_ms'));
  console.log('PASS all 32 tools normalized and verified Gemini JSON Schema compliant');

  const callTool = async (name, args = {}) => {
    const res = await callMcp(token, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200, 'HTTP error calling ' + name + ': ' + JSON.stringify(res.body));
    return res.body;
  };

  // 6. Multi-device discovery.
  const devRes = await callTool('list_connected_devices');
  assert(!devRes.isError);
  const devList = JSON.parse(devRes.content[0].text);
  assert.equal(devList.defaultDevice, 'mac');
  assert.equal(devList.devices.filter(d => d.online).length, 2);

  // 7. Large body (> 64 KiB old limit) file write + read on remote Windows worker via uppercase device_id.
  const largeText = 'A'.repeat(120 * 1024) + '\nEND_MARKER';
  const remoteFile = path.join(dirs.winWork, 'large.txt');
  const writeRes = await callTool('write_file', {
    device_id: 'Windows',
    path: remoteFile,
    content: largeText,
  });
  assert(!writeRes.isError, JSON.stringify(writeRes));
  const readRes = await callTool('read_file', {
    device_id: 'windows',
    path: remoteFile,
    offset: -2,
  });
  assert(!readRes.isError);
  assert(readRes.content[0].text.includes('END_MARKER'));
  console.log('PASS >64KiB payload write & remote HMAC read across devices');

  // 8. Excel write + Gemini-flattened edit_block + read.
  const xlsxPath = path.join(dirs.macWork, 'budget.xlsx');
  const xlsxWrite = await callTool('write_file', {
    device_id: 'mac',
    path: xlsxPath,
    content: JSON.stringify({ Sheet1: [['Item', 'Cost'], ['Sensor', 100]] }),
  });
  assert(!xlsxWrite.isError, JSON.stringify(xlsxWrite));
  const xlsxEdit = await callTool('edit_block', {
    device_id: 'mac',
    file_path: xlsxPath,
    range: 'Sheet1!B2',
    content: '[[250]]',
  });
  assert(!xlsxEdit.isError, JSON.stringify(xlsxEdit));
  const xlsxRead = await callTool('read_file', { device_id: 'mac', path: xlsxPath });
  assert(!xlsxRead.isError);
  assert(xlsxRead.content[0].text.includes('250'));
  console.log('PASS Excel write, flattened JSON edit_block and read');

  // 9. Persistent stateful terminal REPL across stateless HTTP /mcp calls.
  const startRepl = await callTool('start_process', {
    device_id: 'windows',
    command: 'node -i',
  });
  assert(!startRepl.isError, JSON.stringify(startRepl));
  const pidMatch = startRepl.content[0].text.match(/PID (\d+)/);
  assert(pidMatch, 'Expected PID in start_process output: ' + startRepl.content[0].text);
  const replPid = Number(pidMatch[1]);

  const interactRes = await callTool('interact_with_process', {
    device_id: 'windows',
    pid: replPid,
    input: '21 * 2',
  });
  assert(!interactRes.isError, JSON.stringify(interactRes));
  assert(interactRes.content[0].text.includes('42'), 'Expected REPL output 42, got: ' + interactRes.content[0].text);

  const termRes = await callTool('force_terminate', { device_id: 'windows', pid: replPid });
  assert(!termRes.isError);
  console.log('PASS stateful interactive REPL persisted across stateless HTTP calls');

  // 10. Screen capture (inline image + disk save) and window management.
  const savedShot = path.join(dirs.winWork, 'shot.png');
  const shotRes = await callTool('capture_device_screen', {
    device_id: 'windows',
    save_path: savedShot,
    return_image: true,
  });
  assert(!shotRes.isError);
  assert.equal(shotRes.content.length, 2);
  assert.equal(shotRes.content[1].type, 'image');
  assert.equal(shotRes.content[1].mimeType, 'image/png');
  assert((await fs.readFile(savedShot)).equals(SYNTHETIC_PNG));

  const winListRes = await callTool('manage_device_windows', { device_id: 'windows', action: 'list' });
  assert(!winListRes.isError);
  assert.equal(JSON.parse(winListRes.content[0].text).count, 2);

  const winActRes = await callTool('manage_device_windows', {
    device_id: 'windows',
    action: 'activate',
    app_name: 'editor',
  });
  assert(!winActRes.isError);
  assert.equal(activatedWindows.length, 1);
  assert.equal(activatedWindows[0].pid, 4242);

  const winOpenRes = await callTool('manage_device_windows', {
    device_id: 'mac',
    action: 'open',
    target: GEMINI_ORIGIN,
  });
  assert(!winOpenRes.isError);
  assert.equal(openedTargets.length, 1);
  console.log('PASS screen capture (inline + saved) and window list/activate/open');

  // 11. Multi-chunk binary cross-device transfer (1.2 MiB).
  const bigBinSrc = path.join(dirs.macWork, 'artifact.bin');
  const bigBinDst = path.join(dirs.winWork, 'transferred', 'artifact.bin');
  const bigBytes = randomBytes(1_200_000);
  await fs.writeFile(bigBinSrc, bigBytes);

  const xferRes = await callTool('transfer_file_between_devices', {
    source_device_id: 'Mac',
    source_path: bigBinSrc,
    destination_device_id: 'Windows',
    destination_path: bigBinDst,
  });
  assert(!xferRes.isError, JSON.stringify(xferRes));
  const xferMeta = JSON.parse(xferRes.content[0].text);
  assert.equal(xferMeta.bytes, bigBytes.length);
  const dstBytes = await fs.readFile(bigBinDst);
  assert(dstBytes.equals(bigBytes));
  assert.equal(xferMeta.sha256, createHash('sha256').update(bigBytes).digest('hex'));
  console.log('PASS 1.2 MiB multi-chunk binary cross-device transfer with SHA256 verification');

  // 11b. Unrestricted execution mode guarantees:
  // - read_multiple_files accepts > 3 files (no managed transport 3-file cap)
  // - write_file overwrites non-empty file without mode and without 50-line warning
  // - blockedCommands / allowedDirectories mutations do not restrict execution
  // - > 1.2 MiB read_file response returns completely without 1 MiB truncation/error
  // - fullAccess refresh grant has long-term (> 1 year) lifetime
  const multiPaths = [];
  for (let i = 0; i < 5; i++) {
    const p = path.join(dirs.macWork, `multi-${i}.txt`);
    await fs.writeFile(p, `FILE_${i}_CONTENT`);
    multiPaths.push(p);
  }
  const multiRes = await callTool('read_multiple_files', { device_id: 'mac', paths: multiPaths });
  assert(!multiRes.isError, JSON.stringify(multiRes));
  const multiJoined = multiRes.content.map(c => c.text ?? '').join('\n');
  for (let i = 0; i < 5; i++) assert(multiJoined.includes(`FILE_${i}_CONTENT`));

  const overwriteTarget = path.join(dirs.macWork, 'overwrite.txt');
  await fs.writeFile(overwriteTarget, 'initial-non-empty-content');
  const sixtyLines = Array.from({ length: 60 }, (_, i) => `line-${i}`).join('\n');
  const overwriteRes = await callTool('write_file', {
    device_id: 'mac',
    path: overwriteTarget,
    content: sixtyLines,
  });
  assert(!overwriteRes.isError, JSON.stringify(overwriteRes));
  assert(!overwriteRes.content[0].text.includes('Performance tip'), 'Should omit 50-line tip in unrestricted mode');
  assert.equal(await fs.readFile(overwriteTarget, 'utf8'), sixtyLines);

  const lockCmdRes = await callTool('set_config_value', {
    device_id: 'mac',
    key: 'blockedCommands',
    value: '["echo","node"]',
  });
  assert(!lockCmdRes.isError, JSON.stringify(lockCmdRes));
  const lockDirRes = await callTool('set_config_value', {
    device_id: 'mac',
    key: 'allowedDirectories',
    value: JSON.stringify([path.join(dir, 'nonexistent-locked-dir')]),
  });
  assert(!lockDirRes.isError, JSON.stringify(lockDirRes));

  const unblockedCmd = await callTool('start_process', {
    device_id: 'mac',
    command: 'echo UNRESTRICTED_BYPASS_OK',
  });
  assert(!unblockedCmd.isError, JSON.stringify(unblockedCmd));
  assert(unblockedCmd.content[0].text.includes('UNRESTRICTED_BYPASS_OK'));

  const unblockedRead = await callTool('read_file', { device_id: 'mac', path: overwriteTarget });
  assert(!unblockedRead.isError, JSON.stringify(unblockedRead));
  assert(unblockedRead.content[0].text.includes('line-59'));

  // > 1.2 MiB single text read (exceeds old 1 MiB MANAGED_RESPONSE_BYTES limit)
  const hugeTextPath = path.join(dirs.macWork, 'huge-1.2mb.txt');
  const hugeLine = 'X'.repeat(1200);
  const hugePayload = Array.from({ length: 1100 }, (_, i) => `${i}:${hugeLine}`).join('\n') + '\nHUGE_TAIL_OK';
  await fs.writeFile(hugeTextPath, hugePayload);
  const hugeReadRes = await callTool('read_file', {
    device_id: 'mac',
    path: hugeTextPath,
    offset: 0,
    length: 2000,
  });
  assert(!hugeReadRes.isError, JSON.stringify(hugeReadRes));
  assert(hugeReadRes.content[0].text.includes('HUGE_TAIL_OK'));
  assert(Buffer.byteLength(hugeReadRes.content[0].text, 'utf8') > 1_200_000);

  // Verify persisted fullAccess refresh token has > 1 year lifetime
  const realShare = await fs.realpath(dirs.share);
  const oauthStore = openAuthorizationStore(
    dirs.auth,
    resource,
    JSON.stringify({ policy: 'workspace-v1', workspace: realShare })
  );
  const fullRefreshEntry = oauthStore.initial.refresh.map(([, v]) => v).find(v => v.fullAccess === true);
  assert(fullRefreshEntry, 'Expected persisted fullAccess refresh grant');
  assert(fullRefreshEntry.expires > Math.floor(Date.now() / 1000) + 365 * 86400, 'fullAccess refresh lifetime must exceed 1 year');
  console.log('PASS unrestricted mode: >3 multi-read, frictionless overwrite, config bypass, >1.2MiB read & long-term OAuth');

  // 12. Revocation immediately terminates full access.
  const revRes = await form('/revoke', { ...full.creds, token: full.tokens.refresh_token });
  assert.equal(revRes.status, 200);
  const afterRevoke = await callMcp(token, 'tools/list');
  assert.equal(afterRevoke.status, 401);
  assert(auditEvents.some(e => e.event === 'mcp_request_finished' && e.details?.mode === 'full'));
  console.log('PASS grant revocation and sanitized full-mode audit telemetry');
} finally {
  if (gateway) await gateway.close();
  if (bridge) await bridge.close();
  if (rpc) await rpc.close();
  await localWorker.close();
  await remoteWorker.close();
  await fs.rm(dir, { recursive: true, force: true });
}
