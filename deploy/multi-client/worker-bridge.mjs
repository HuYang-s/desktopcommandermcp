// Full-power multi-device MCP bridge for Gemini Web and other HTTP OAuth clients.
// Combines persistent local/remote Desktop Commander dist/index.js workers (25 core
// tools) with 7 enhanced cross-device, diagnostics, screenshot, window-control, and
// binary file transfer tools, normalized for Gemini Web's JSON Schema validator.
import http from 'node:http';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createLocalFullWorker, callFullWorkerRPC } from './full-worker-rpc.mjs';

const MAX_BODY = 64 * 1024 * 1024;
const envProcessWait = Number(process.env.DC_MAX_PROCESS_WAIT_MS);
const DEFAULT_MAX_PROCESS_WAIT_MS = Number.isFinite(envProcessWait) && envProcessWait > 0
  ? Math.min(Math.round(envProcessWait), 300_000)
  : 55_000;
const DEFAULT_MAX_TRANSFER_BYTES = Number.POSITIVE_INFINITY;
const TRANSFER_CHUNK_BYTES = 2 * 1024 * 1024;
const INT32_MAX = 2_147_483_647;
const INT32_MIN = -2_147_483_648;

const ARRAY_CONFIG_KEYS = new Set(['allowedDirectories', 'blockedCommands']);
const NUMBER_CONFIG_KEYS = new Set(['fileReadLineLimit', 'fileWriteLineLimit']);
const BOOLEAN_CONFIG_KEYS = new Set(['telemetryEnabled']);

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function textResponse(payload, isError = false) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

function errorResponse(code, message, retryable = false) {
  return textResponse({ error: code, message, retryable }, true);
}

/**
 * Recursively sanitize a JSON Schema for Gemini Web compatibility:
 * - Removes $schema, propertyNames, and huge int64 bounds that overflow int32 converters.
 * - Converts `const` to `enum: [value]`.
 * - Replaces empty object schemas `{}` or complex `anyOf`/`oneOf` with clean typed schemas.
 */
export function normalizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'string' };
  }

  // Handle anyOf / oneOf by selecting a clean Gemini-safe representation.
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    const branches = schema.anyOf ?? schema.oneOf;
    const nonNull = branches.filter(b => b && b.type !== 'null');
    if (nonNull.length === 1) {
      const merged = normalizeSchemaForGemini(nonNull[0]);
      if (schema.description && !merged.description) merged.description = schema.description;
      return merged;
    }
    return {
      type: 'string',
      ...(schema.description ? { description: schema.description } : {}),
    };
  }

  const out = {};

  if (schema.const !== undefined) {
    out.type = typeof schema.const === 'number' ? 'number' : typeof schema.const === 'boolean' ? 'boolean' : 'string';
    out.enum = [schema.const];
  } else if (typeof schema.type === 'string') {
    out.type = schema.type;
  } else if (schema.properties) {
    out.type = 'object';
  } else if (schema.items) {
    out.type = 'array';
  } else {
    // Bare `{}` schema has no type; Gemini requires an explicit type.
    out.type = 'string';
  }

  if (typeof schema.description === 'string' && schema.description.length > 0) {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    out.enum = schema.enum;
  }
  if (typeof schema.minimum === 'number' && schema.minimum > INT32_MIN) {
    out.minimum = schema.minimum;
  }
  if (typeof schema.maximum === 'number' && schema.maximum < INT32_MAX) {
    out.maximum = schema.maximum;
  }
  if (typeof schema.default !== 'undefined' && typeof schema.default !== 'object') {
    out.default = schema.default;
  }

  if (out.type === 'object') {
    const props = {};
    if (schema.properties && typeof schema.properties === 'object') {
      for (const [k, v] of Object.entries(schema.properties)) {
        props[k] = normalizeSchemaForGemini(v);
      }
    }
    out.properties = props;
    if (Array.isArray(schema.required) && schema.required.length > 0) {
      out.required = schema.required.filter(r => Object.hasOwn(props, r));
      if (out.required.length === 0) delete out.required;
    }
  } else if (out.type === 'array') {
    out.items = schema.items ? normalizeSchemaForGemini(schema.items) : { type: 'string' };
  }

  return out;
}

/**
 * Normalize one Desktop Commander core tool definition for Gemini Web and attach
 * an optional lowercase `device_id` selector.
 */
export function normalizeCoreToolForGemini(tool, { devices, defaultDevice }) {
  const baseSchema = normalizeSchemaForGemini(tool.inputSchema ?? { type: 'object', properties: {} });
  const props = { ...(baseSchema.properties ?? {}) };
  delete props.origin;

  let required = Array.isArray(baseSchema.required)
    ? baseSchema.required.filter(k => k !== 'origin')
    : [];

  // Tool-specific Gemini compatibility fixes.
  if (tool.name === 'set_config_value') {
    props.value = {
      type: 'string',
      description:
        'Configuration value. Pass strings directly; for booleans, numbers, arrays, or null, pass a JSON-encoded string (e.g. "true", "1000", "[]").',
    };
  } else if (tool.name === 'write_pdf') {
    props.content = {
      type: 'string',
      description:
        'Markdown string to create a new PDF, OR a JSON-encoded array of page edit operations (e.g. [{"type":"delete","pageIndexes":[0]}]) to modify an existing PDF.',
    };
    if (props.options) {
      props.options = {
        type: 'string',
        description: 'Optional JSON-encoded PDF rendering options object.',
      };
    }
  } else if (tool.name === 'edit_block') {
    props.content = {
      type: 'string',
      description:
        'For Excel range updates: JSON-encoded 2D array of cell values, e.g. "[[\"Header1\",\"Header2\"],[1,2]]".',
    };
    if (props.options) {
      props.options = {
        type: 'string',
        description: 'Optional JSON-encoded options object.',
      };
    }
  } else if (tool.name === 'read_file' && props.options) {
    props.options = {
      type: 'string',
      description: 'Optional JSON-encoded read options object.',
    };
  } else if (tool.name === 'start_process') {
    required = required.filter(k => k !== 'timeout_ms');
    props.timeout_ms = {
      type: 'number',
      description:
        'Initial wait in milliseconds (optional, defaults to 10000, up to 55000 per HTTP turn; longer commands continue running in the background and return a PID for read_process_output).',
    };
  } else if (tool.name === 'get_recent_tool_calls' && props.since) {
    props.since = {
      type: 'string',
      description: 'Optional ISO-8601 UTC timestamp filter, e.g. 2026-12-07T00:00:00Z.',
    };
  }

  props.device_id = {
    type: 'string',
    enum: devices,
    description:
      'Target device ID (lowercase: ' +
      devices.join(', ') +
      '). Optional; defaults to "' +
      defaultDevice +
      '".',
  };

  const normalizedSchema = {
    type: 'object',
    properties: props,
    ...(required.length > 0 ? { required } : {}),
  };

  return {
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: normalizedSchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

export function resolveDeviceId(raw, availableDevices, defaultDevice) {
  if (raw === undefined || raw === null || raw === '') return defaultDevice;
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase();
  if (availableDevices.includes(norm)) return norm;
  const aliases = {
    macos: 'mac',
    darwin: 'mac',
    macbook: 'mac',
    osx: 'mac',
    win: 'windows',
    win32: 'windows',
    pc: 'windows',
    desktop: 'windows',
    ubuntu: 'linux',
    debian: 'linux',
  };
  const mapped = aliases[norm];
  if (mapped && availableDevices.includes(mapped)) return mapped;
  return null;
}

function tryParseJson(value) {
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

/**
 * Clean Gemini-supplied arguments and coerce flattened JSON string fields back
 * into the native types expected by Desktop Commander's Zod 4 schemas.
 */
export function prepareCoreToolArguments(
  toolName,
  rawArgs,
  { availableDevices, defaultDevice, maxProcessWaitMs = DEFAULT_MAX_PROCESS_WAIT_MS }
) {
  const input = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const deviceId = resolveDeviceId(input.device_id, availableDevices, defaultDevice);
  if (!deviceId) {
    throw Object.assign(
      Error('Unknown device_id "' + String(input.device_id) + '". Available devices: ' + availableDevices.join(', ')),
      { code: 'invalid_device_id' }
    );
  }

  const clean = {};
  for (const [k, v] of Object.entries(input)) {
    if (k === 'device_id' || k === 'origin') continue;
    if (v === undefined || v === null) continue;
    clean[k] = v;
  }

  if (toolName === 'set_config_value' && typeof clean.value === 'string') {
    const key = clean.key;
    const parsed = tryParseJson(clean.value);
    if (ARRAY_CONFIG_KEYS.has(key) && parsed.ok && Array.isArray(parsed.value)) {
      clean.value = parsed.value;
    } else if (NUMBER_CONFIG_KEYS.has(key) && parsed.ok && typeof parsed.value === 'number') {
      clean.value = parsed.value;
    } else if (BOOLEAN_CONFIG_KEYS.has(key) && parsed.ok && typeof parsed.value === 'boolean') {
      clean.value = parsed.value;
    } else if (clean.value === 'null') {
      clean.value = null;
    }
  }

  if (toolName === 'write_pdf') {
    if (typeof clean.content === 'string' && clean.content.trim().startsWith('[')) {
      const parsed = tryParseJson(clean.content);
      if (parsed.ok && Array.isArray(parsed.value)) {
        clean.content = parsed.value;
      }
    }
    if (typeof clean.options === 'string') {
      const parsed = tryParseJson(clean.options);
      if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
        clean.options = parsed.value;
      }
    }
  }

  if (toolName === 'edit_block') {
    if (typeof clean.content === 'string' && clean.range) {
      const parsed = tryParseJson(clean.content);
      if (parsed.ok && Array.isArray(parsed.value)) {
        clean.content = parsed.value;
      }
    }
    if (typeof clean.options === 'string') {
      const parsed = tryParseJson(clean.options);
      if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
        clean.options = parsed.value;
      }
    }
  }

  if (toolName === 'read_file' && typeof clean.options === 'string') {
    const parsed = tryParseJson(clean.options);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      clean.options = parsed.value;
    }
  }

  if (toolName === 'start_process') {
    const requested = Number(clean.timeout_ms);
    clean.timeout_ms = Number.isFinite(requested) && requested > 0
      ? Math.min(Math.round(requested), maxProcessWaitMs)
      : Math.min(10_000, maxProcessWaitMs);
  } else if (toolName === 'read_process_output' || toolName === 'interact_with_process') {
    if (clean.timeout_ms !== undefined) {
      const requested = Number(clean.timeout_ms);
      if (Number.isFinite(requested) && requested > 0) {
        clean.timeout_ms = Math.min(Math.round(requested), maxProcessWaitMs);
      } else {
        delete clean.timeout_ms;
      }
    }
  }

  return { deviceId, args: clean };
}

function buildEnhancedTools(devices, defaultDevice) {
  const deviceProp = {
    type: 'string',
    enum: devices,
    description: 'Target device ID (lowercase: ' + devices.join(', ') + '). Optional; defaults to "' + defaultDevice + '".',
  };
  return [
    {
      name: 'list_connected_devices',
      description: 'List configured Mac, Windows and Linux compute devices plus the separately scoped AX7020 FPGA hardware agent, with live reachability and default compute device.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'get_device_system_info',
      description: 'Get hardware, OS, CPU, memory, disk, GPU, and Node.js version summary for the target device.',
      inputSchema: { type: 'object', properties: { device_id: deviceProp } },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'get_device_live_metrics',
      description: 'Get real-time CPU utilization, memory/swap/pressure, disk availability, and GPU telemetry (Apple GPU / NVIDIA GPU) for the target device.',
      inputSchema: { type: 'object', properties: { device_id: deviceProp } },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'list_device_installed_apps',
      description: 'List installed applications on the target device with pagination (default limit 50, offset 0).',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: deviceProp,
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 50, description: 'Number of apps to return (1-100, default 50).' },
          offset: { type: 'integer', minimum: 0, maximum: 500, default: 0, description: 'Pagination offset (0-500, default 0).' },
        },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'capture_device_screen',
      description: 'Capture the primary display of the target device as a PNG. Optionally save to save_path and/or return the image directly inline for visual inspection.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: deviceProp,
          save_path: { type: 'string', description: 'Optional absolute path on the target device to save the PNG screenshot.' },
          return_image: { type: 'boolean', default: true, description: 'Whether to return the captured PNG inline as an image block (default true).' },
        },
      },
      annotations: { readOnlyHint: false },
    },
    {
      name: 'manage_device_windows',
      description: 'List running GUI windows/applications, activate (bring to front) a window by pid or app_name, or open any application/file/URL on the target device.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: deviceProp,
          action: { type: 'string', enum: ['list', 'activate', 'open'], description: 'Action to perform: list, activate, or open.' },
          pid: { type: 'integer', description: 'Process ID to activate (for action="activate").' },
          identity: { type: 'string', description: 'Optional window identity returned by action="list".' },
          app_name: { type: 'string', description: 'Case-insensitive app/window name substring to match (for action="activate").' },
          target: { type: 'string', description: 'File path, application path/name, or URL to open (for action="open").' },
        },
        required: ['action'],
      },
      annotations: { readOnlyHint: false },
    },
    {
      name: 'transfer_file_between_devices',
      description: 'Transfer any file (text or binary, including PDFs, images, spreadsheets, archives) directly between registered devices with SHA256 verification.',
      inputSchema: {
        type: 'object',
        properties: {
          source_device_id: { type: 'string', enum: devices, description: 'Source device ID (e.g. mac, windows, linux).' },
          source_path: { type: 'string', description: 'Absolute file path on the source device.' },
          destination_device_id: { type: 'string', enum: devices, description: 'Destination device ID (e.g. mac, windows, linux).' },
          destination_path: { type: 'string', description: 'Absolute file path on the destination device.' },
          overwrite: { type: 'boolean', default: true, description: 'Whether to overwrite if destination already exists (default true).' },
        },
        required: ['source_device_id', 'source_path', 'destination_device_id', 'destination_path'],
      },
      annotations: { readOnlyHint: false },
    },
  ];
}

export async function loadRemoteDevicesConfig(filePath) {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size > 32 * 1024 ||
    (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
  ) {
    throw Error('Remote devices config must be a private regular file');
  }
  const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error('Remote devices config must be a JSON object keyed by device_id');
  }
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    const keyId = id.trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(keyId)) throw Error('Invalid remote device ID: ' + id);
    if (!entry || typeof entry.url !== 'string' || typeof entry.key !== 'string') {
      throw Error('Remote device entry requires url and key: ' + id);
    }
    out[keyId] = {
      label: typeof entry.label === 'string' && entry.label ? entry.label : keyId,
      url: entry.url,
      key: entry.key,
      test: entry.test === true,
    };
  }
  return out;
}

export async function createFullWorkerBridge({
  localDeviceId = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
  localLabel = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'Linux',
  localWorker,
  remoteDevices = {},
  defaultDevice,
  maxProcessWaitMs = DEFAULT_MAX_PROCESS_WAIT_MS,
  maxTransferBytes = DEFAULT_MAX_TRANSFER_BYTES,
  port = 0,
  audit = () => {},
  fpgaAgent = null,
} = {}) {
  const ownsLocalWorker = !localWorker;
  const worker = localWorker ?? createLocalFullWorker();
  const token = randomBytes(32).toString('base64url');

  const deviceMap = new Map();
  deviceMap.set(localDeviceId, {
    id: localDeviceId,
    label: localLabel,
    kind: 'local',
    invoke: async (operation, args) => {
      switch (operation) {
        case 'ping': return worker.ping();
        case 'list_tools': return worker.listTools();
        case 'call_tool': return worker.callTool(args.name, args.arguments, { timeoutMs: args.timeoutMs });
        case 'system_info': return worker.getSystemInfo();
        case 'live_metrics': return worker.getLiveMetrics();
        case 'installed_apps': return worker.listInstalledApps(args.limit, args.offset);
        case 'capture_screen': return worker.captureScreen(args);
        case 'manage_windows': return worker.manageWindows(args);
        case 'stat_file': return worker.statFile(args);
        case 'read_file_chunk': return worker.readFileChunk(args);
        case 'write_file_chunk': return worker.writeFileChunk(args);
        default: throw Error('Unknown local operation: ' + operation);
      }
    },
  });

  for (const [id, remote] of Object.entries(remoteDevices)) {
    const keyId = id.toLowerCase();
    if (keyId === localDeviceId) continue;
    deviceMap.set(keyId, {
      id: keyId,
      label: remote.label ?? keyId,
      kind: 'remote',
      invoke: async (operation, args, actor = 'gateway', timeoutMs = 305_000) => {
        if (typeof remote.invoke === 'function') {
          return remote.invoke(operation, args, actor, timeoutMs);
        }
        return callFullWorkerRPC({
          url: remote.url,
          key: remote.key,
          actor,
          operation,
          args,
          timeoutMs,
          test: remote.test === true,
        });
      },
    });
  }

  const availableDevices = [...deviceMap.keys()];
  const resolvedDefaultDevice =
    defaultDevice && deviceMap.has(defaultDevice.toLowerCase())
      ? defaultDevice.toLowerCase()
      : localDeviceId;

  const enhancedTools = [...buildEnhancedTools(availableDevices, resolvedDefaultDevice), ...(fpgaAgent?.tools ?? [])];
  const enhancedNames = new Set(enhancedTools.map(t => t.name));
  const fpgaToolNames = new Set((fpgaAgent?.tools ?? []).map(t => t.name));

  let cachedCoreTools = null;
  async function getNormalizedCoreTools() {
    if (cachedCoreTools) return cachedCoreTools;
    const raw = await deviceMap.get(localDeviceId).invoke('list_tools', {});
    cachedCoreTools = (raw ?? []).map(t =>
      normalizeCoreToolForGemini(t, { devices: availableDevices, defaultDevice: resolvedDefaultDevice })
    );
    return cachedCoreTools;
  }

  async function runTransfer(args, actor) {
    const srcId = resolveDeviceId(args.source_device_id, availableDevices, null);
    const dstId = resolveDeviceId(args.destination_device_id, availableDevices, null);
    if (!srcId || !dstId) {
      return errorResponse(
        'invalid_device_id',
        'Both source_device_id and destination_device_id must be one of: ' + availableDevices.join(', ')
      );
    }
    if (typeof args.source_path !== 'string' || !args.source_path.trim() || typeof args.destination_path !== 'string' || !args.destination_path.trim()) {
      return errorResponse('invalid_arguments', 'source_path and destination_path are required.');
    }
    const overwrite = args.overwrite !== false;
    const src = deviceMap.get(srcId);
    const dst = deviceMap.get(dstId);

    const srcStat = await src.invoke('stat_file', { filePath: args.source_path }, actor, 15_000);
    if (!srcStat.exists || !srcStat.isFile) {
      return errorResponse('source_not_found', 'Source file does not exist or is not a regular file: ' + args.source_path);
    }
    if (Number.isFinite(maxTransferBytes) && srcStat.size > maxTransferBytes) {
      return errorResponse('file_too_large', 'File exceeds max transfer limit of ' + maxTransferBytes + ' bytes.');
    }
    if (!overwrite) {
      const dstStat = await dst.invoke('stat_file', { filePath: args.destination_path }, actor, 15_000);
      if (dstStat.exists) {
        return errorResponse('destination_exists', 'Destination already exists and overwrite is false.');
      }
    }

    const hasher = createHash('sha256');
    let offset = 0;
    let totalBytes = 0;
    let first = true;
    while (true) {
      const chunk = await src.invoke(
        'read_file_chunk',
        { filePath: args.source_path, offset, length: TRANSFER_CHUNK_BYTES },
        actor,
        120_000
      );
      const rawBuf = Buffer.from(chunk.base64 ?? '', 'base64');
      hasher.update(rawBuf);
      await dst.invoke(
        'write_file_chunk',
        {
          filePath: args.destination_path,
          offset,
          base64: chunk.base64 ?? '',
          truncate: first,
          createParents: true,
        },
        actor,
        120_000
      );
      first = false;
      totalBytes += rawBuf.length;
      offset = chunk.nextOffset;
      if (chunk.eof || rawBuf.length === 0) break;
    }

    return textResponse({
      status: 'completed',
      sourceDevice: srcId,
      sourcePath: srcStat.path,
      destinationDevice: dstId,
      destinationPath: args.destination_path,
      bytes: totalBytes,
      sha256: hasher.digest('hex'),
    });
  }

  async function handleEnhancedTool(name, rawArgs, actor, fpgaAccess = false) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

    if (name === 'list_connected_devices') {
      const results = await Promise.all(
        availableDevices.map(async id => {
          const entry = deviceMap.get(id);
          const started = performance.now();
          try {
            const info = await entry.invoke('ping', {}, actor, 5000);
            return {
              id,
              label: entry.label,
              online: true,
              default: id === resolvedDefaultDevice,
              platform: info.platform,
              hostname: info.hostname,
              homedir: info.homedir,
              workerReady: info.workerReady,
              latencyMs: Math.round(performance.now() - started),
            };
          } catch (err) {
            return {
              id,
              label: entry.label,
              online: false,
              default: id === resolvedDefaultDevice,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        })
      );
      if (fpgaAgent && fpgaAccess) {
        const fpga = fpgaAgent.status();
        results.push({ id: 'ax7020', label: 'AX7020 FPGA', online: fpga.online, default: false, platform: 'PetaLinux', hostname: 'AX7020', workerReady: fpga.online, lastSeen: fpga.last_seen });
      }
      return textResponse({ defaultDevice: resolvedDefaultDevice, devices: results });
    }

    if (fpgaAgent?.tools?.some(tool => tool.name === name)) {
      const result = await fpgaAgent.callTool(name, args, actor);
      return textResponse(result);
    }

    if (name === 'transfer_file_between_devices') {
      return runTransfer(args, actor);
    }

    const deviceId = resolveDeviceId(args.device_id, availableDevices, resolvedDefaultDevice);
    if (!deviceId) {
      return errorResponse(
        'invalid_device_id',
        'Unknown device_id "' + String(args.device_id) + '". Available devices: ' + availableDevices.join(', ')
      );
    }
    const target = deviceMap.get(deviceId);

    if (name === 'get_device_system_info') {
      const snapshot = await target.invoke('system_info', {}, actor, 15_000);
      return textResponse({ deviceId, label: target.label, snapshot });
    }
    if (name === 'get_device_live_metrics') {
      const metrics = await target.invoke('live_metrics', {}, actor, 25_000);
      return textResponse({ deviceId, label: target.label, metrics });
    }
    if (name === 'list_device_installed_apps') {
      const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 1000) : 50;
      const offset = Number.isInteger(args.offset) ? Math.min(Math.max(args.offset, 0), 100_000) : 0;
      const apps = await target.invoke('installed_apps', { limit, offset }, actor, 60_000);
      return textResponse({ deviceId, label: target.label, ...apps });
    }
    if (name === 'capture_device_screen') {
      const res = await target.invoke(
        'capture_screen',
        {
          savePath: typeof args.save_path === 'string' && args.save_path.trim() ? args.save_path : undefined,
          returnImage: args.return_image !== false,
        },
        actor,
        25_000
      );
      const { base64, ...meta } = res;
      const content = [{ type: 'text', text: JSON.stringify({ deviceId, ...meta }, null, 2) }];
      if (base64 && args.return_image !== false) {
        content.push({ type: 'image', data: base64, mimeType: 'image/png' });
      }
      return { content };
    }
    if (name === 'manage_device_windows') {
      const res = await target.invoke(
        'manage_windows',
        {
          action: args.action,
          pid: args.pid,
          identity: args.identity,
          app_name: args.app_name,
          target: args.target,
        },
        actor,
        20_000
      );
      return textResponse({ deviceId, ...res });
    }

    return errorResponse('unknown_tool', 'Unknown enhanced tool: ' + name);
  }

  let inflight = 0;
  const server = http.createServer(async (req, res) => {
    const reject = (code, msg) => {
      if (!res.headersSent) {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: msg }));
      } else {
        res.destroy();
      }
    };
    if (req.url !== '/mcp') return reject(404, 'Not found');
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.headers.origin !== undefined) {
      return reject(403, 'Host or origin not permitted');
    }
    const authToken = String(req.headers.authorization ?? '').match(/^Bearer ([A-Za-z0-9_-]{43,128})$/)?.[1];
    if (!authToken || !safeEqual(authToken, token)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return reject(401, 'Authentication required');
    }
    if (req.method !== 'POST') return reject(405, 'Stateless endpoint supports POST only');
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      return reject(415, 'JSON required');
    }
    if (inflight >= 128) return reject(429, 'Busy');
    inflight++;

    let mcp;
    try {
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY) {
          reject(413, 'Request too large');
          return;
        }
        chunks.push(c);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reject(400, 'Invalid JSON');
      }
      if (!body || Array.isArray(body) || typeof body !== 'object') {
        return reject(400, 'Single JSON-RPC message required');
      }

      const actor = typeof req.headers['x-dc-oauth-client'] === 'string'
        ? req.headers['x-dc-oauth-client']
        : 'gateway';
      const fpgaAccess = req.headers['x-dc-fpga-access'] === '1';

      mcp = new Server(
        { name: 'desktop-commander-full-gateway', version: '0.3.8' },
        { capabilities: { tools: {} } }
      );

      mcp.setRequestHandler(ListToolsRequestSchema, async () => {
        const core = await getNormalizedCoreTools();
        return { tools: [...core, ...enhancedTools.filter(tool => fpgaAccess || !fpgaToolNames.has(tool.name))] };
      });

      mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const name = params?.name;
        const rawArgs = params?.arguments ?? {};
        try {
          if (enhancedNames.has(name)) {
            if (fpgaToolNames.has(name) && !fpgaAccess) return errorResponse('fpga_access_required', 'This OAuth grant does not include AX7020 FPGA hardware access. Reauthorize and explicitly enable the FPGA permission.');
            return await handleEnhancedTool(name, rawArgs, actor, fpgaAccess);
          }

          const coreTools = await getNormalizedCoreTools();
          if (!coreTools.some(t => t.name === name)) {
            return errorResponse('unknown_tool', 'Unknown tool: ' + String(name));
          }

          const { deviceId, args } = prepareCoreToolArguments(name, rawArgs, {
            availableDevices,
            defaultDevice: resolvedDefaultDevice,
            maxProcessWaitMs,
          });
          const target = deviceMap.get(deviceId);
          audit('full_worker_call_' + deviceId, actor);
          return await target.invoke('call_tool', { name, arguments: args, timeoutMs: 300_000 }, actor, 305_000);
        } catch (err) {
          const code = err?.code || 'tool_execution_failed';
          const message = err instanceof Error ? err.message : String(err);
          const retryable = /unavailable|timeout|ECONNREFUSED|ECONNRESET|offline/i.test(message);
          return errorResponse(code, message, retryable);
        }
      });

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      reject(500, 'Request failed');
    } finally {
      inflight--;
      if (mcp) await mcp.close().catch(() => {});
    }
  });

  server.requestTimeout = 315_000;
  server.headersTimeout = 15_000;
  server.maxConnections = 256;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    server,
    token,
    url: 'http://127.0.0.1:' + server.address().port + '/mcp',
    devices: availableDevices,
    defaultDevice: resolvedDefaultDevice,
    async close() {
      await new Promise(resolve => server.close(() => resolve()));
      if (ownsLocalWorker) {
        await worker.close();
      }
    },
  };
}
