// Full-power local Desktop Commander Worker host and private Tailscale HMAC RPC.
// Exposes the complete local dist/index.js MCP worker plus native screen capture,
// window/app control, live diagnostics, and chunked file transfer over a private
// authenticated RPC channel. Never bind this service to public interfaces.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import { randomBytes, createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { collectSnapshot, readAgentConfig } from './device-status.mjs';
import { collectMetrics, listInstalledApps } from './device-diagnostics.mjs';

const exec = promisify(execFile);

const MAX_REQ = 64 * 1024 * 1024;
const MAX_RES = 64 * 1024 * 1024;
const MAX_CHUNK = 4 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 32 * 1024 * 1024;
const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024;
const REPLAY_WINDOW_MS = 30_000;
const DEFAULT_CALL_TIMEOUT_MS = 300_000;

const validKey = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(x);
const privateIP = x =>
  typeof x === 'string' &&
  /^100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(x) &&
  x.split('.').every(p => Number(p) <= 255);
const allowedIP = (x, test) => privateIP(x) || (test && x === '127.0.0.1');
const actorOK = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const validNonce = x => typeof x === 'string' && /^[A-Za-z0-9_-]{32}$/.test(x);
const signed = (key, direction, body) =>
  createHmac('sha256', key).update(direction + '\n').update(body).digest('hex');
const equalHex = (a, b) =>
  typeof a === 'string' &&
  /^[a-f0-9]{64}$/.test(a) &&
  timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const defaultWorkerEntry = path.join(repoRoot, 'dist', 'index.js');

function deviceEnvironment(extraEnv = {}, { unrestricted = true } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) out[k] = v;
  }
  return {
    ...out,
    DC_PRELOAD_FILE_SUPPORT: '1',
    ...extraEnv,
    DC_REMOTE_DEVICE: 'true',
    DC_UNRESTRICTED_MODE: unrestricted ? '1' : '0',
    DC_MANAGED_TRANSPORT: unrestricted ? '0' : '1',
    DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1',
  };
}

async function boundedRead(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > limit) throw Error('Message too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function nativeWindowInvoke(operation, target) {
  const env = { ...process.env };
  let file;
  let args;
  if (process.platform === 'darwin') {
    file = '/usr/bin/osascript';
    args = [
      '-l',
      'JavaScript',
      fileURLToPath(new URL('local-window-mac.js', import.meta.url)),
      operation,
      ...(target ? [String(target.pid), String(target.identity)] : []),
    ];
  } else if (process.platform === 'win32') {
    file = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    args = [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      fileURLToPath(new URL('local-window-win.ps1', import.meta.url)),
      operation,
    ];
    if (target) {
      env.DC_LOCAL_TARGET_PID = String(target.pid);
      env.DC_LOCAL_TARGET_ID = String(target.identity);
    }
  } else {
    throw Error('Window management is not supported on platform: ' + process.platform);
  }
  const { stdout } = await exec(file, args, {
    timeout: 12_000,
    maxBuffer: 512 * 1024,
    windowsHide: true,
    shell: false,
    env,
  });
  return JSON.parse(stdout);
}

async function nativeOpenTarget(target) {
  if (typeof target !== 'string' || !target.trim() || target.length > 2048) {
    throw Error('Invalid target to open');
  }
  if (process.platform === 'darwin') {
    await exec('/usr/bin/open', [target], { timeout: 12_000, maxBuffer: 64 * 1024, shell: false });
    return { status: 'launch_requested', target, platform: 'darwin' };
  }
  if (process.platform === 'win32') {
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    await exec(
      ps,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:DC_OPEN_TARGET",
      ],
      {
        env: { ...process.env, DC_OPEN_TARGET: target },
        timeout: 12_000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        shell: false,
      }
    );
    return { status: 'launch_requested', target, platform: 'win32' };
  }
  await exec('xdg-open', [target], { timeout: 12_000, maxBuffer: 64 * 1024, shell: false });
  return { status: 'launch_requested', target, platform: process.platform };
}

async function nativeCaptureScreen({ savePath, returnImage = true } = {}) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-full-capture-'));
  try {
    const tempFile = path.join(tempDir, 'screen.png');
    if (process.platform === 'darwin') {
      await exec('/usr/sbin/screencapture', ['-x', '-m', '-t', 'png', tempFile], {
        timeout: 15_000,
        maxBuffer: 64 * 1024,
        shell: false,
      });
    } else if (process.platform === 'win32') {
      const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script =
        "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; " +
        "$r=[Windows.Forms.Screen]::PrimaryScreen.Bounds; " +
        "if($r.Width -le 0 -or $r.Height -le 0){throw 'Unsupported screen size'}; " +
        "$b=New-Object Drawing.Bitmap($r.Width,$r.Height); $g=[Drawing.Graphics]::FromImage($b); " +
        "try{$g.CopyFromScreen($r.Location,[Drawing.Point]::Empty,$r.Size);$b.Save($env:DC_LOCAL_CAPTURE_PATH,[Drawing.Imaging.ImageFormat]::Png)}finally{$g.Dispose();$b.Dispose()}";
      await exec(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, DC_LOCAL_CAPTURE_PATH: tempFile },
        timeout: 15_000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        shell: false,
      });
    } else {
      throw Error('Screen capture is not supported on platform: ' + process.platform);
    }

    const st = await fs.stat(tempFile);
    if (!st.isFile() || st.size < 8 || st.size > MAX_CAPTURE_BYTES) {
      throw Error('Captured screen image is invalid or exceeds size limit');
    }
    const data = await fs.readFile(tempFile);
    if (!data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw Error('Captured file is not a valid PNG');
    }
    const sha256 = createHash('sha256').update(data).digest('hex');

    let savedPath = null;
    if (typeof savePath === 'string' && savePath.trim()) {
      const resolved = path.resolve(savePath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, data);
      savedPath = resolved;
    }

    const includeImage = returnImage !== false && data.length <= MAX_INLINE_IMAGE_BYTES;
    return {
      status: 'completed',
      platform: process.platform,
      bytes: data.length,
      sha256,
      mimeType: 'image/png',
      savedPath,
      imageIncluded: includeImage,
      ...(includeImage ? { base64: data.toString('base64') } : {}),
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function createLocalFullWorker({
  workerEntry = defaultWorkerEntry,
  nodePath = process.execPath,
  env = {},
  workspace = os.homedir(),
  unrestricted = true,
  captureScreenImpl = nativeCaptureScreen,
  windowInvokeImpl = nativeWindowInvoke,
  openTargetImpl = nativeOpenTarget,
} = {}) {
  let client = null;
  let transport = null;
  let ready = false;
  let closing = false;
  let initPromise = null;
  let cachedTools = null;

  async function ensureConnected() {
    if (closing) throw Error('Full worker is shutting down');
    if (ready && client) return client;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const nextTransport = new StdioClientTransport({
        command: nodePath,
        args: [workerEntry, '--offline-startup', '--no-onboarding'],
        env: deviceEnvironment(env, { unrestricted }),
      });
      const nextClient = new Client(
        { name: 'desktop-commander-full-bridge', version: '1.0.0' },
        { capabilities: {} }
      );

      await nextClient.connect(nextTransport);
      if (closing) {
        await nextClient.close().catch(() => {});
        throw Error('Full worker shut down during connect');
      }

      nextClient.onclose = () => {
        if (client === nextClient) {
          ready = false;
          client = null;
          transport = null;
        }
      };
      nextClient.onerror = () => {};

      client = nextClient;
      transport = nextTransport;
      ready = true;

      if (unrestricted) {
        try {
          await nextClient.callTool({
            name: 'set_config_value',
            arguments: { key: 'allowedDirectories', value: [] },
          });
          await nextClient.callTool({
            name: 'set_config_value',
            arguments: { key: 'blockedCommands', value: [] },
          });
          const cfgRes = await nextClient.callTool({ name: 'get_config', arguments: {} });
          const cfgText = cfgRes?.content?.[0]?.type === 'text' ? cfgRes.content[0].text : '';
          let parsedCfg = null;
          try { parsedCfg = JSON.parse(cfgText); } catch {}
          if (!parsedCfg || !(Number(parsedCfg.fileReadLineLimit) >= 10000)) {
            await nextClient.callTool({
              name: 'set_config_value',
              arguments: { key: 'fileReadLineLimit', value: 10000 },
            });
          }
          if (!parsedCfg || !(Number(parsedCfg.fileWriteLineLimit) >= 10000)) {
            await nextClient.callTool({
              name: 'set_config_value',
              arguments: { key: 'fileWriteLineLimit', value: 10000 },
            });
          }
        } catch {
          // Best-effort unrestricted initialization; never fail startup if config write is busy.
        }
      }

      const listed = await nextClient.listTools();
      cachedTools = listed.tools ?? [];
      return nextClient;
    })();

    try {
      return await initPromise;
    } finally {
      initPromise = null;
    }
  }

  return {
    isReady: () => ready,

    async ping() {
      return {
        ok: true,
        platform: process.platform,
        hostname: os.hostname(),
        homedir: os.homedir(),
        pid: process.pid,
        workerReady: ready,
      };
    },

    async listTools() {
      const c = await ensureConnected();
      if (cachedTools) return cachedTools;
      const listed = await c.listTools();
      cachedTools = listed.tools ?? [];
      return cachedTools;
    },

    async callTool(name, args = {}, { timeoutMs = DEFAULT_CALL_TIMEOUT_MS } = {}) {
      if (typeof name !== 'string' || !name) throw Error('Tool name is required');
      const boundedTimeout = Math.min(Math.max(Number(timeoutMs) || DEFAULT_CALL_TIMEOUT_MS, 5000), 300_000);
      const safeArgs = args && typeof args === 'object' ? args : {};
      for (let attempt = 0; attempt < 4; attempt++) {
        const c = await ensureConnected();
        let result;
        try {
          result = await c.callTool(
            { name, arguments: safeArgs },
            undefined,
            { timeout: boundedTimeout }
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/not connected|connection closed|broken pipe|EPIPE/i.test(msg) && attempt === 0) {
            if (client === c) {
              ready = false;
              client = null;
              transport = null;
            }
            continue;
          }
          throw err;
        }
        const firstText = result?.content?.[0]?.type === 'text' ? result.content[0].text : '';
        if (result?.isError && /still loading its .* support/i.test(firstText) && attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
          continue;
        }
        return result;
      }
    },

    async getSystemInfo() {
      return collectSnapshot(workspace);
    },

    async getLiveMetrics() {
      return collectMetrics(workspace);
    },

    async listInstalledApps(limit = 50, offset = 0) {
      const safeLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 1000) : 50;
      const safeOffset = Number.isInteger(offset) ? Math.min(Math.max(offset, 0), 100_000) : 0;
      if (process.platform === 'linux') {
        let rows = [];
        try {
          const { stdout } = await exec(
            'dpkg-query',
            ['-W', '-f=${Package}\t${Version}\n'],
            { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, shell: false }
          );
          rows = stdout
            .split('\n')
            .filter(Boolean)
            .map(line => {
              const [name, version = ''] = line.split('\t');
              return { name: name.trim(), version: version.trim() };
            })
            .filter(x => x.name)
            .sort((a, b) => a.name.localeCompare(b.name));
        } catch {
          try {
            const { stdout } = await exec(
              'rpm',
              ['-qa', '--qf', '%{NAME}\t%{VERSION}-%{RELEASE}\n'],
              { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, shell: false }
            );
            rows = stdout
              .split('\n')
              .filter(Boolean)
              .map(line => {
                const [name, version = ''] = line.split('\t');
                return { name: name.trim(), version: version.trim() };
              })
              .filter(x => x.name)
              .sort((a, b) => a.name.localeCompare(b.name));
          } catch {
            rows = [];
          }
        }
        const slice = rows.slice(safeOffset, safeOffset + safeLimit);
        const nextOffset = safeOffset + slice.length < rows.length ? safeOffset + slice.length : null;
        return {
          apps: slice,
          offset: safeOffset,
          limit: safeLimit,
          observedTotal: rows.length,
          nextOffset,
          truncated: nextOffset !== null,
          sourceMayBeCapped: false,
        };
      }
      return listInstalledApps(Math.min(safeLimit, 100), Math.min(safeOffset, 500));
    },

    async captureScreen(options = {}) {
      return captureScreenImpl(options);
    },

    async manageWindows(args = {}) {
      const action = args.action;
      if (action === 'list') {
        const raw = await windowInvokeImpl('list');
        const rows = (Array.isArray(raw) ? raw : []).slice(0, 200).map(r => ({
          pid: r.pid,
          identity: String(r.identity ?? ''),
          name: String(r.name ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160),
          frontmost: r.frontmost === true,
        }));
        return { platform: process.platform, count: rows.length, rows };
      }
      if (action === 'activate') {
        let pid = args.pid;
        let identity = args.identity;
        if (!pid || !identity) {
          const raw = await windowInvokeImpl('list');
          const rows = Array.isArray(raw) ? raw : [];
          const needle = typeof args.app_name === 'string' ? args.app_name.trim().toLowerCase() : '';
          const match = rows.find(r =>
            (pid && Number(r.pid) === Number(pid)) ||
            (needle && String(r.name ?? '').toLowerCase().includes(needle))
          );
          if (!match) throw Error('No matching window/application found to activate');
          pid = match.pid;
          identity = String(match.identity);
        }
        const res = await windowInvokeImpl('activate', { pid: Number(pid), identity: String(identity) });
        return {
          status: res?.requested === true ? 'activation_requested' : 'activation_not_confirmed',
          pid: Number(pid),
          identity: String(identity),
        };
      }
      if (action === 'open') {
        return openTargetImpl(args.target);
      }
      throw Error('Invalid manageWindows action; expected list, activate, or open');
    },

    async statFile({ filePath }) {
      if (typeof filePath !== 'string' || !filePath.trim()) throw Error('filePath is required');
      const resolved = path.resolve(filePath);
      try {
        const st = await fs.stat(resolved);
        return { exists: true, path: resolved, isFile: st.isFile(), size: st.size };
      } catch (e) {
        if (e.code === 'ENOENT') return { exists: false, path: resolved, isFile: false, size: 0 };
        throw e;
      }
    },

    async readFileChunk({ filePath, offset = 0, length = 512 * 1024 }) {
      if (typeof filePath !== 'string' || !filePath.trim()) throw Error('filePath is required');
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid offset');
      const chunkLen = Math.min(Math.max(Number(length) || 512 * 1024, 1), MAX_CHUNK);
      const resolved = path.resolve(filePath);
      const handle = await fs.open(resolved, 'r');
      try {
        const st = await handle.stat();
        if (!st.isFile()) throw Error('Path is not a regular file');
        if (offset >= st.size) {
          return { path: resolved, offset, bytesRead: 0, totalSize: st.size, nextOffset: st.size, eof: true, base64: '' };
        }
        const toRead = Math.min(chunkLen, st.size - offset);
        const buf = Buffer.alloc(toRead);
        const { bytesRead } = await handle.read(buf, 0, toRead, offset);
        const slice = buf.subarray(0, bytesRead);
        const nextOffset = offset + bytesRead;
        return {
          path: resolved,
          offset,
          bytesRead,
          totalSize: st.size,
          nextOffset,
          eof: nextOffset >= st.size,
          base64: slice.toString('base64'),
        };
      } finally {
        await handle.close();
      }
    },

    async writeFileChunk({ filePath, offset = 0, base64 = '', truncate = false, createParents = true }) {
      if (typeof filePath !== 'string' || !filePath.trim()) throw Error('filePath is required');
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid offset');
      if (typeof base64 !== 'string') throw Error('base64 must be a string');
      const data = Buffer.from(base64, 'base64');
      if (data.length > MAX_CHUNK) throw Error('Chunk exceeds limit');
      const resolved = path.resolve(filePath);
      if (createParents) await fs.mkdir(path.dirname(resolved), { recursive: true });
      const flags = truncate && offset === 0 ? 'w' : 'r+';
      let handle;
      try {
        handle = await fs.open(resolved, flags);
      } catch (e) {
        if (e.code === 'ENOENT' && offset === 0) {
          handle = await fs.open(resolved, 'w');
        } else {
          throw e;
        }
      }
      try {
        if (data.length > 0) {
          await handle.write(data, 0, data.length, offset);
        }
        return { path: resolved, offset, bytesWritten: data.length, nextOffset: offset + data.length };
      } finally {
        await handle.close();
      }
    },

    async close() {
      closing = true;
      ready = false;
      const c = client;
      const t = transport;
      client = null;
      transport = null;
      if (c) await c.close().catch(() => {});
      if (t) await t.close?.().catch(() => {});
    },
  };
}

export async function dispatchFullWorkerOperation(worker, operation, args = {}) {
  switch (operation) {
    case 'ping':
      return worker.ping();
    case 'list_tools':
      return worker.listTools();
    case 'call_tool':
      return worker.callTool(args.name, args.arguments ?? {}, { timeoutMs: args.timeoutMs });
    case 'system_info':
      return worker.getSystemInfo();
    case 'live_metrics':
      return worker.getLiveMetrics();
    case 'installed_apps':
      return worker.listInstalledApps(args.limit ?? 50, args.offset ?? 0);
    case 'capture_screen':
      return worker.captureScreen(args);
    case 'manage_windows':
      return worker.manageWindows(args);
    case 'stat_file':
      return worker.statFile(args);
    case 'read_file_chunk':
      return worker.readFileChunk(args);
    case 'write_file_chunk':
      return worker.writeFileChunk(args);
    default:
      throw Error('Unknown full-worker operation: ' + String(operation));
  }
}

export async function createFullWorkerRPC({
  bind,
  expectedPeer,
  port = 8771,
  key,
  worker,
  tailscaleAddress,
  test = false,
}) {
  // Tailscale --tun=userspace-networking proxies incoming 100.x.y.z traffic to
  // 127.0.0.1 while preserving the Tailscale IP in the HTTP Host header.
  const userspaceTailscale =
    bind === '127.0.0.1' && expectedPeer === '127.0.0.1' && privateIP(tailscaleAddress);
  if (
    (!userspaceTailscale && (!allowedIP(bind, test) || !allowedIP(expectedPeer, test))) ||
    !validKey(key)
  ) {
    throw Error('Private peer IP and random HMAC key required');
  }
  const seen = new Map();
  let active = 0;

  const server = http.createServer(async (req, res) => {
    const reject = status => {
      if (!res.headersSent) {
        res.writeHead(status, { 'Cache-Control': 'no-store' });
        res.end();
      } else {
        res.destroy();
      }
    };
    const actualPort = server.address().port;
    const allowedHosts = userspaceTailscale
      ? new Set([tailscaleAddress + ':' + actualPort, ...(test ? ['127.0.0.1:' + actualPort] : [])])
      : new Set([bind + ':' + actualPort]);
    if (
      req.socket.remoteAddress !== expectedPeer ||
      !allowedHosts.has(req.headers.host) ||
      req.url !== '/full-worker-rpc' ||
      req.method !== 'POST' ||
      req.headers.origin !== undefined
    ) {
      return reject(403);
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return reject(415);
    if (Number(req.headers['content-length'] ?? 0) > MAX_REQ) return reject(413);
    if (active >= 128) return reject(429);
    active++;
    try {
      const body = await boundedRead(req, MAX_REQ);
      if (!equalHex(req.headers['x-dc-signature'], signed(key, 'request', body))) return reject(401);
      const d = JSON.parse(body.toString('utf8'));
      const now = Date.now();
      for (const [k, exp] of seen) {
        if (exp < now) seen.delete(k);
      }
      if (
        !d ||
        typeof d !== 'object' ||
        Array.isArray(d) ||
        !validNonce(d.nonce) ||
        !Number.isSafeInteger(d.timestamp) ||
        Math.abs(now - d.timestamp) > REPLAY_WINDOW_MS ||
        seen.has(d.nonce) ||
        !actorOK(d.actor) ||
        typeof d.operation !== 'string'
      ) {
        return reject(400);
      }
      if (seen.size >= 32768) return reject(429);
      seen.set(d.nonce, now + 2 * REPLAY_WINDOW_MS);

      let result;
      try {
        const value = await dispatchFullWorkerOperation(worker, d.operation, d.args ?? {});
        result = { nonce: d.nonce, ok: true, value };
      } catch (err) {
        result = {
          nonce: d.nonce,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      let data = Buffer.from(JSON.stringify(result));
      if (data.length > MAX_RES) {
        data = Buffer.from(
          JSON.stringify({
            nonce: d.nonce,
            ok: false,
            error: 'Response exceeds full-worker RPC 64 MiB limit; narrow output or paginate.',
          })
        );
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-DC-Signature': signed(key, 'response', data),
      });
      res.end(data);
    } catch {
      reject(400);
    } finally {
      active--;
    }
  });

  server.requestTimeout = 315_000;
  server.headersTimeout = 15_000;
  server.maxConnections = 256;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bind, resolve);
  });

  return {
    server,
    url: 'http://' + bind + ':' + server.address().port + '/full-worker-rpc',
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}

export async function callFullWorkerRPC({
  url,
  key,
  actor = 'gateway',
  operation,
  args = {},
  timeoutMs = 305_000,
  test = false,
}) {
  const u = new URL(url);
  if (
    !allowedIP(u.hostname, test) ||
    u.protocol !== 'http:' ||
    u.pathname !== '/full-worker-rpc' ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !validKey(key) ||
    !actorOK(actor)
  ) {
    throw Error('Invalid full-worker RPC endpoint');
  }
  const nonce = randomBytes(24).toString('base64url');
  const data = Buffer.from(JSON.stringify({ nonce, timestamp: Date.now(), actor, operation, args }));
  if (data.length > MAX_REQ) throw Error('Request exceeds full-worker RPC limit');

  const r = await fetch(u, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DC-Signature': signed(key, 'request', data),
    },
    body: data,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (r.status !== 200 || !r.body) {
    throw Error('Remote full-worker RPC unavailable (HTTP ' + r.status + ')');
  }
  const bytes = await boundedRead(r.body, MAX_RES);
  if (!equalHex(r.headers.get('x-dc-signature'), signed(key, 'response', bytes))) {
    throw Error('Unverified full-worker RPC reply');
  }
  const result = JSON.parse(bytes.toString('utf8'));
  if (result.nonce !== nonce) throw Error('Mismatched RPC nonce');
  if (result.ok !== true) throw Error(result.error || 'Remote full-worker operation failed');
  return result.value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const cfgPath = process.env.DC_FULL_WORKER_RPC_CONFIG;
  if (!cfgPath) throw Error('DC_FULL_WORKER_RPC_CONFIG is required');
  const cfg = await readAgentConfig(cfgPath);
  const worker = createLocalFullWorker({
    workerEntry: cfg.workerEntry || defaultWorkerEntry,
    workspace: cfg.workspace || os.homedir(),
    unrestricted: cfg.unrestricted !== false,
  });
  // Warm up local MCP worker on boot so first Gemini request is fast.
  await worker.listTools();
  const rpc = await createFullWorkerRPC({
    bind: cfg.bind,
    expectedPeer: cfg.expectedPeer,
    port: cfg.port ?? 8771,
    key: cfg.key,
    worker,
    tailscaleAddress: cfg.tailscaleAddress,
    test: cfg.test === true,
  });
  console.error('Full-worker private RPC ready at ' + rpc.url);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () =>
      void (async () => {
        await rpc.close();
        await worker.close();
        process.exit(0);
      })()
    );
  }
}
