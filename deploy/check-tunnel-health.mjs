#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { expectedToolNames, matchesToolInventory } from './desktop-commander-tool-inventory.mjs';
import { selectTunnelCandidate, macTunnelPids } from './tunnel-health-selection.mjs';
import { checkTransport } from './tunnel-transport-health.mjs';

const options = {
  client: { type: 'string' },
  port: { type: 'string' },
  pid: { type: 'string' },
  json: { type: 'boolean' },
  'max-poll-age': { type: 'string' },
  'expected-server': { type: 'string' },
  'expected-tools': { type: 'string' },
  'expected-version': { type: 'string' },
  'exact-tools': { type: 'boolean' },
  list: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

const workerPackage = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const defaultWorkerVersion = workerPackage.version;

const probeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^CONTROL_PLANE_|^OPENAI_(API_KEY|ADMIN_KEY|ACCESS_TOKEN)$/i.test(key)));

function positiveInteger(value, label, maximum = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > maximum) {
    throw new Error(`${label} must be an integer between 1 and ${maximum}.`);
  }
  return Number(value);
}

function macListeners(pid) {
  const sockets = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', timeout: 5000, env: probeEnv });
  if (sockets.error) throw sockets.error;
  if (sockets.status === 1) return [];
  if (sockets.status !== 0) throw new Error(`Unable to inspect listeners for PID ${pid}.`);
  return [...sockets.stdout.matchAll(/^n127\.0\.0\.1:(\d+)$/gm)].map(match => ({ pid, port: positiveInteger(match[1], 'Port', 65535) }));
}

function discoverMac() {
  const result = spawnSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, env: probeEnv });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Unable to enumerate tunnel-client processes.');
  return macTunnelPids(result.stdout).flatMap(pid => macListeners(pid));
}

function discoverWindows(pid) {
  const native = (program, args, timeout = 10000) => execFileSync(program, args, {
    encoding: 'utf8', timeout, windowsHide: true, env: probeEnv, maxBuffer: 4 * 1024 * 1024,
  });
  const owners = pid === undefined
    ? new Set([...native('tasklist.exe', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq tunnel-client.exe']).matchAll(/^"tunnel-client\.exe","(\d+)"/gmi)].map(m => positiveInteger(m[1], 'PID')))
    : new Set([pid]);
  if (!owners.size) return [];
  const output = native('netstat.exe', ['-ano', '-p', 'tcp']);
  // Match exact IPv4 loopback listener rows. The unspecified remote endpoint
  // distinguishes listening sockets from connected sockets, even in localized output.
  const listeners = [...output.matchAll(/^\s*TCP\s+127\.0\.0\.1:(\d+)\s+0\.0\.0\.0:0\s+(?:LISTENING|侦听|LISTEN)\s+(\d+)\s*$/gmi)]
    .map(m => ({ pid: positiveInteger(m[2], 'PID'), port: positiveInteger(m[1], 'Port', 65535) }))
    .filter(item => owners.has(item.pid));
  // Ownership verification does not need WMI. Only enrich discovered candidates
  // with parent identity; if WMI is slow or unavailable, leave ownership unknown.
  if (pid !== undefined || !listeners.length) return listeners;
  try {
    const query = '$ErrorActionPreference="Stop"; $all=@(Get-CimInstance Win32_Process); $by=@{}; foreach($p in $all){$by[[uint32]$p.ProcessId]=$p}; $rows=@(foreach($p in $all){if($p.Name -eq "tunnel-client.exe"){ $parent=$by[[uint32]$p.ParentProcessId]; if($parent -and $parent.CreationDate -le $p.CreationDate){[pscustomobject]@{pid=$p.ProcessId;parent_pid=$p.ParentProcessId}} }}); ConvertTo-Json -InputObject $rows -Compress';
    const parents = new Map(JSON.parse(native('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], 5000)).map(p => [p.pid, p.parent_pid]));
    for (const item of listeners) if (Number.isSafeInteger(parents.get(item.pid))) item.parent_pid = parents.get(item.pid);
  } catch { /* Optional metadata, never claim ownership when unavailable. */ }
  return listeners;
}

// Linux procfs supplies both socket inode and process ownership. Never
// infer ownership from the port alone or query non-loopback listeners.
function linuxListeners(pid) {
  const directory = `/proc/${pid}`;
  let inodes;
  try {
    inodes = new Set(readdirSync(directory + '/fd').flatMap(fd => {
      try {
        const match = /^socket:\[(\d+)\]$/.exec(readlinkSync(directory + '/fd/' + fd));
        return match ? [match[1]] : [];
      } catch { return []; }
    }));
    const rows = readFileSync(directory + '/net/tcp', 'utf8').trim().split('\n').slice(1);
    return rows.flatMap(row => {
      const fields = row.trim().split(/\s+/);
      const local = /^0100007F:([0-9A-Fa-f]{4})$/.exec(fields[1]);
      return local && fields[3] === '0A' && inodes.has(fields[9])
        ? [{ pid, port: parseInt(local[1],16) }] : [];
    });
  } catch (error) {
    if (['ENOENT','ESRCH','EACCES','EPERM'].includes(error.code)) return [];
    throw error;
  }
}

function discoverLinux() {
  return readdirSync('/proc').filter(name => /^\d+$/.test(name)).flatMap(name => {
    try {
      if (readFileSync('/proc/' + name + '/comm','utf8').trim() !== 'tunnel-client') return [];
      const rows = linuxListeners(Number(name));
      const status = readFileSync('/proc/' + name + '/status','utf8');
      const parent = /^PPid:\s+(\d+)$/m.exec(status);
      return rows.map(row => parent ? {...row, parent_pid:Number(parent[1])} : row);
    } catch { return []; }
  });
}

function verifyOwnership(pid, port) {
  if (!pid) return null;
  const listeners = process.platform === 'darwin' ? macListeners(pid) : process.platform === 'win32' ? discoverWindows(pid) : process.platform === 'linux' ? linuxListeners(pid) : null;
  if (listeners === null) throw new Error('PID/port ownership verification is supported on macOS, Windows and Linux.');
  if (!listeners.some(item => item.pid === pid && item.port === port)) {
    throw new Error(`PID ${pid} does not own the IPv4 loopback listener on port ${port}.`);
  }
  return true;
}

function discoverCandidates() {
  const candidates = process.platform === 'darwin' ? discoverMac() : process.platform === 'win32' ? discoverWindows() : process.platform === 'linux' ? discoverLinux() : [];
  return [...new Map(candidates.map(item => [`${item.pid}:${item.port}`, item])).values()];
}

async function inspectCandidates(candidates, expectedServer, verifyDesktopTools = false, expectedVersion) {
  return Promise.all(candidates.map(async item => {
    const [mcp, transport] = await Promise.all([checkMcp(item.port, expectedServer, undefined, false, verifyDesktopTools, expectedVersion), checkTransport(item.port)]);
    return { ...item, mcp, transport };
  }));
}

async function discover(expectedServer, expectedVersion) {
  const candidates = discoverCandidates();
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length) throw new Error('No loopback tunnel listener found. Specify --port and optionally --pid.');
  const inspected = await inspectCandidates(candidates, expectedServer, false, expectedVersion);
  return selectTunnelCandidate(inspected, expectedServer);
}

function defaultClient() {
  if (process.env.TUNNEL_CLIENT) return process.env.TUNNEL_CLIENT;
  if (process.platform === 'linux') return fileURLToPath(new URL('./linux/tunnel-client/tunnel-client', import.meta.url));
  const primary = fileURLToPath(new URL(process.platform === 'win32' ? './windows/tunnel-client/tunnel-client.exe' : '../../tunnel-client-v0.0.21/tunnel-client', import.meta.url));
  if (process.platform !== 'darwin' || existsSync(primary)) return primary;
  return fileURLToPath(new URL('./mac/tunnel-client', import.meta.url));
}

async function checkMcp(port, expectedServer, expectedTools, exactTools = false, verifyDesktopTools = false, expectedVersion) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health/mcp`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`MCP health HTTP ${response.status}`);
    }
    // Bound the health payload even when the server omits Content-Length.
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 1024 * 1024) throw new Error('MCP health response exceeds 1 MiB.');
      chunks.push(chunk);
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Invalid MCP health JSON.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid MCP health object.');
    const init = data.details?.initialize;
    const tools = data.details?.tools_list;
    const server = typeof init?.server_name === 'string' && init.server_name.trim() ? init.server_name : null;
    const version = typeof init?.server_version === 'string' && init.server_version.trim() ? init.server_version : null;
    const versionOk = expectedVersion === undefined ? null : version === expectedVersion;
    const count = tools?.ok === true && Array.isArray(tools.tool_names) && tools.tool_names.every(name => typeof name === 'string' && name.trim().length > 0) ? new Set(tools.tool_names).size : null;
    const initialized = server !== null && data.status === 'ok' && data.limited !== true && init?.ok === true && init.identity_complete === true && init.limited !== true && data.details?.child_state === 'running' && data.details?.evidence === 'same_child';
    const identityOk = initialized && (expectedServer === undefined || server === expectedServer);
    const inventoryComplete = initialized && tools?.ok === true && tools.complete === true && tools.partial !== true && tools.limited !== true && count !== null && tools.tool_names.length === count;
    if (verifyDesktopTools && server === "desktop-commander") {
      exactTools = true;
      expectedTools = expectedToolNames.length;
    }
    const exactMatch = exactTools ? inventoryComplete && matchesToolInventory(tools.tool_names) : null;
    const toolsOk = expectedTools === undefined ? null : identityOk && inventoryComplete && count === expectedTools && exactMatch !== false;
    const failure = !initialized ? 'mcp_not_initialized' : !identityOk ? 'unexpected_mcp_server' : versionOk === false ? (version === null ? 'worker_version_unreported' : 'worker_version_mismatch') : toolsOk === false ? (!inventoryComplete ? 'tool_inventory_unverified' : count !== expectedTools ? 'unexpected_tool_count' : 'unexpected_tool_names') : null;
    return { server, version, version_ok: versionOk, initialized, identity_ok: identityOk, tool_count: count, inventory_complete: inventoryComplete, exact_tool_names: exactMatch, tools_ok: toolsOk, failure, ok: identityOk && versionOk !== false && toolsOk !== false };
  } catch (error) {
    return { server: null, version: null, version_ok: expectedVersion === undefined ? null : false, initialized: false, identity_ok: false, tool_count: null, inventory_complete: false, exact_tool_names: exactTools ? false : null, tools_ok: expectedTools === undefined ? null : false, failure: 'mcp_health_unavailable', ok: false, error: error.message };
  }
}

async function main() {
  const { values } = parseArgs({ options });
  if (values.help) {
    console.log('Usage: node deploy/check-tunnel-health.mjs [--client PATH] [--port PORT [--pid PID]] [--max-poll-age SECONDS] [--expected-server NAME] [--expected-tools COUNT] [--expected-version X.Y.Z] [--exact-tools] [--json]');
    console.log('       node deploy/check-tunnel-health.mjs --list [--json]');
    console.log('With no port, discover a unique tunnel-client loopback listener on macOS, Windows or Linux, optionally by expected MCP server name. No credentials are required.');
    return 0;
  }
  if (values.pid && !values.port) throw new Error('--pid requires --port.');
  const maxAge = values['max-poll-age'] === undefined ? undefined : positiveInteger(values['max-poll-age'], 'Maximum poll age');
  const exactTools = values['exact-tools'] === true;
  const expectedServer = values['expected-server'] ?? (exactTools ? 'desktop-commander' : undefined);
  if (exactTools && expectedServer !== 'desktop-commander') throw new Error('--exact-tools requires Desktop Commander.');
  if (expectedServer !== undefined && !expectedServer.trim()) throw new Error('Expected server must not be empty.');
  const expectedTools = values['expected-tools'] === undefined ? (exactTools ? expectedToolNames.length : undefined) : positiveInteger(values['expected-tools'], 'Expected tool count');
  const expectedVersion = values['expected-version'] ?? (expectedServer === 'desktop-commander' || exactTools ? defaultWorkerVersion : undefined);
  if (expectedVersion !== undefined && !/^\d+\.\d+\.\d+$/.test(expectedVersion)) throw new Error('Expected version must be X.Y.Z.');
  if (exactTools && expectedTools !== expectedToolNames.length) throw new Error('--exact-tools requires the expected Desktop Commander tool count.');
  if (values.list) {
    if (values.port || values.pid || values.client || maxAge !== undefined || expectedServer !== undefined || expectedTools !== undefined || values['expected-version'] !== undefined) throw new Error('--list accepts only --json.');
    if (!['darwin', 'win32', 'linux'].includes(process.platform)) throw new Error('Listener discovery is supported on macOS, Windows and Linux.');
    const candidates = await inspectCandidates(discoverCandidates(), undefined, true, defaultWorkerVersion);
    if (values.json) console.log(JSON.stringify(candidates, null, 2));
    else if (!candidates.length) console.log('No loopback tunnel listeners found.');
    else for (const item of candidates) console.log(`PID ${item.pid}, port ${item.port}, MCP ${item.mcp.server ?? 'unknown'}, initialized ${item.mcp.initialized ? 'yes' : 'no'}, tools ${item.mcp.inventory_complete ? item.mcp.tool_count : 'unverified'}`);
    return 0;
  }
  const client = values.client ?? defaultClient();
  if (!existsSync(client)) throw new Error('Official tunnel-client not found. Specify --client with its executable path.');
  const { port, pid } = values.port ? { port: positiveInteger(values.port, 'Port', 65535), pid: values.pid ? positiveInteger(values.pid, 'PID') : undefined } : await discover(expectedServer, expectedVersion);
  const ownershipVerified = verifyOwnership(pid, port);
  const args = ['health', '--port', String(port), '--require-control-plane-poll', '--json'];
  if (pid) args.push('--pid', String(pid));
  const result = spawnSync(client, args, { encoding: 'utf8', timeout: 15000, windowsHide: true, env: probeEnv });
  if (result.error) throw new Error(`Health probe failed: ${result.error.message}`);
  let report;
  try {
    report = JSON.parse(result.stdout);
    if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('Invalid report');
  } catch { throw new Error(`Health probe returned no valid JSON object (exit ${result.status}).`); }
  const mcp = expectedServer === undefined && expectedTools === undefined && expectedVersion === undefined ? null : await checkMcp(port, expectedServer, expectedTools, exactTools, false, expectedVersion);
  if (ownershipVerified) verifyOwnership(pid, port);
  const lastPoll = report.control_plane_poll?.value;
  const age = typeof lastPoll === 'number' && Number.isFinite(lastPoll) && lastPoll > 0 ? Math.floor(Date.now() / 1000 - lastPoll) : null;
  const fresh = maxAge === undefined ? null : age !== null && age >= -5 && age <= maxAge;
  const healthy = result.status === 0 && report.result === 'ok' && report.healthz?.ok === true && report.readyz?.ok === true && report.control_plane_poll?.ok === true && (!pid || report.process?.running === true) && fresh !== false && (mcp === null || mcp.ok);
  const failures = [];
  if (report.healthz?.ok !== true) failures.push('liveness_failed');
  if (report.readyz?.ok !== true) failures.push('readiness_failed');
  if (report.control_plane_poll?.ok !== true) failures.push('control_plane_poll_failed');
  if (pid && report.process?.running !== true) failures.push('process_not_running');
  if (fresh === false) failures.push('poll_timestamp_invalid_or_stale');
  if (mcp?.failure) failures.push(mcp.failure);
  if (!healthy && failures.length === 0) failures.push('official_health_probe_failed');
  if (values.json) {
    console.log(JSON.stringify({ ...report, listener_ownership_verified: ownershipVerified, poll_age_seconds: age, max_poll_age_seconds: maxAge ?? null, poll_fresh: fresh, mcp_identity: mcp, diagnostic_ok: healthy, failures }, null, 2));
  } else {
    console.log(`Loopback port: ${port}${pid ? ` (PID ${pid})` : ''}`);
    console.log(`Listener ownership: ${ownershipVerified ? 'PASS' : 'NOT CHECKED (no PID)'}`);
    console.log(`Liveness: ${report.healthz?.ok ? 'PASS' : 'FAIL'}`);
    console.log(`Readiness: ${report.readyz?.ok ? 'PASS' : 'FAIL'}`);
    console.log(`Control-plane poll: ${report.control_plane_poll?.ok ? 'PASS' : 'FAIL'}; age: ${age === null ? 'unknown' : `${age}s`}`);
    if (maxAge !== undefined) console.log(`Poll freshness (<= ${maxAge}s): ${fresh ? 'PASS' : 'FAIL'}`);
    if (mcp) {
      console.log(`MCP identity: ${mcp.identity_ok ? 'PASS' : 'FAIL'} (${mcp.server ?? 'unknown'})`);
      if (mcp.version !== null) console.log(`Worker version: ${mcp.version}${mcp.version_ok === false ? ` (expected ${expectedVersion})` : mcp.version_ok === true ? ' (match)' : ''}`);
      if (expectedTools !== undefined) console.log(`MCP tool inventory: ${mcp.tools_ok ? 'PASS' : 'FAIL'} (${mcp.tool_count ?? 'unknown'}/${expectedTools})`);
    }
    console.log(`Result: ${healthy ? 'OK' : 'FAIL'}`);
    if (failures.length) console.log(`Reasons: ${failures.join(', ')}`);
  }
  return healthy ? 0 : 2;
}

try { process.exitCode = await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
