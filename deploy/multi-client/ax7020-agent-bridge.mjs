import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const DEVICE_ID = 'ax7020';
const MAX_BODY = 64 * 1024;
const MAX_RESULT = 128 * 1024;
const REPLAY_WINDOW_MS = 30_000;
const OFFLINE_MS = 45_000;
const TASK_TTL_MS = 30_000;
const MAX_PENDING = 16;
const QUARANTINED = new Set([35, 37, 51, 54, 66]);

const FPGA_TOOLS = [
  {
    name: 'get_fpga_agent_status',
    description: 'Read the AX7020 FPGA agent connection state, last heartbeat and pending task count. This does not access or change FPGA outputs.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_fpga_inventory',
    description: 'Return the AX7020 J10/J11 expansion pin map, FPGA package pins, banks, available GPIO channels and reserved channels.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_fpga_status',
    description: 'Read AX7020 M7P2 firmware profile, GPIO input/output/running masks, PWM engines, DMA and hardware output-guard state.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'read_fpga_gpio',
    description: 'Read synchronized digital input levels on one or more available AX7020 expansion GPIO channels (0-67). Reserved channels are not exposed as ordinary GPIO.',
    inputSchema: {
      type: 'object',
      properties: { channels: { type: 'array', minItems: 1, maxItems: 63, items: { type: 'integer', minimum: 0, maximum: 67 } } },
      required: ['channels'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'write_fpga_gpio',
    description: 'Set one or more available AX7020 GPIO channels HIGH or LOW for a bounded duration (1-3000 ms). mode=logical tests the PL state without driving the physical pad. mode=physical requests pad drive and succeeds only while the board hardware permit on reserved CH66 is stable/high; the hardware watchdog and task-scoped lease remain active. No indefinite output.',
    inputSchema: {
      type: 'object',
      properties: {
        outputs: { type: 'array', minItems: 1, maxItems: 63, items: { type: 'object', properties: { channel: { type: 'integer', minimum: 0, maximum: 67 }, value: { type: 'integer', enum: [0, 1] }, duration_ms: { type: 'integer', minimum: 1, maximum: 3000 } }, required: ['channel', 'value', 'duration_ms'] } },
        mode: { type: 'string', enum: ['logical', 'physical'] },
      },
      required: ['outputs', 'mode'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  {
    name: 'set_fpga_pwm',
    description: 'Generate bounded PWM on one or more available AX7020 GPIO channels. period_us=20-20000, high_us=0..period_us, duration_ms=1-3000. mode=logical does not drive physical pads; mode=physical requires the independent stable hardware permit on reserved CH66 and retains the hardware watchdog. No indefinite output.',
    inputSchema: {
      type: 'object',
      properties: {
        outputs: { type: 'array', minItems: 1, maxItems: 63, items: { type: 'object', properties: { channel: { type: 'integer', minimum: 0, maximum: 67 }, period_us: { type: 'integer', minimum: 20, maximum: 20000 }, high_us: { type: 'integer', minimum: 0, maximum: 20000 }, duration_ms: { type: 'integer', minimum: 1, maximum: 3000 } }, required: ['channel', 'period_us', 'high_us', 'duration_ms'] } },
        mode: { type: 'string', enum: ['logical', 'physical'] },
      },
      required: ['outputs', 'mode'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  {
    name: 'stop_fpga_outputs',
    description: 'Clear all active M7P2 GPIO/PWM tasks and disarm the physical output lease. This is the FPGA output stop operation.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_fpga_xadc',
    description: 'Read the Zynq-7020 internal XADC voltage and temperature telemetry. External ADC modules are not implied.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'capture_fpga_inputs',
    description: 'Capture a bounded sample of AX7020 synchronized GPIO input masks using the attached PL DMA ring. Maximum 1000 samples; this does not enable GPIO outputs.',
    inputSchema: {
      type: 'object',
      properties: { samples: { type: 'integer', minimum: 1, maximum: 1000 }, interval_cycles: { type: 'integer', minimum: 8, maximum: 32767 } },
      required: ['samples', 'interval_cycles'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
  },
];

const TOOL_NAMES = new Set(FPGA_TOOLS.map(tool => tool.name));
const validKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const validNonce = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/.test(value);
const actorOK = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const signed = (key, direction, body) => createHmac('sha256', key).update(direction + '\n').update(body).digest('hex');
const equalHex = (a, b) => typeof a === 'string' && /^[a-f0-9]{64}$/.test(a) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const exact = (value, required, optional = []) => value && typeof value === 'object' && !Array.isArray(value) && required.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k => required.includes(k) || optional.includes(k));

function validateToolArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('arguments must be an object');
  if (name === 'get_fpga_inventory' || name === 'get_fpga_status' || name === 'get_fpga_agent_status' || name === 'stop_fpga_outputs' || name === 'get_fpga_xadc') {
    if (Object.keys(args).length) throw Error('this tool takes no arguments');
    return {};
  }
  if (name === 'read_fpga_gpio') {
    if (!exact(args, ['channels']) || !Array.isArray(args.channels) || args.channels.length < 1 || args.channels.length > 63) throw Error('channels must contain 1..63 channel numbers');
    const seen = new Set();
    for (const channel of args.channels) {
      if (!Number.isInteger(channel) || channel < 0 || channel > 67 || QUARANTINED.has(channel) || seen.has(channel)) throw Error('invalid, reserved or duplicate GPIO channel: ' + channel);
      seen.add(channel);
    }
    return { channels: args.channels };
  }
  if (name === 'write_fpga_gpio') {
    if (!exact(args, ['outputs', 'mode']) || !['logical', 'physical'].includes(args.mode) || !Array.isArray(args.outputs) || args.outputs.length < 1 || args.outputs.length > 63) throw Error('outputs and mode=logical|physical are required');
    const seen = new Set();
    const outputs = args.outputs.map(item => {
      if (!exact(item, ['channel', 'value', 'duration_ms']) || !Number.isInteger(item.channel) || item.channel < 0 || item.channel > 67 || QUARANTINED.has(item.channel) || seen.has(item.channel) || ![0, 1].includes(item.value) || !Number.isInteger(item.duration_ms) || item.duration_ms < 1 || item.duration_ms > 3000) throw Error('invalid GPIO output item');
      seen.add(item.channel);
      return { channel: item.channel, value: item.value, duration_ms: item.duration_ms };
    });
    return { outputs, mode: args.mode };
  }
  if (name === 'set_fpga_pwm') {
    if (!exact(args, ['outputs', 'mode']) || !['logical', 'physical'].includes(args.mode) || !Array.isArray(args.outputs) || args.outputs.length < 1 || args.outputs.length > 63) throw Error('outputs and mode=logical|physical are required');
    const seen = new Set();
    const outputs = args.outputs.map(item => {
      if (!exact(item, ['channel', 'period_us', 'high_us', 'duration_ms']) || !Number.isInteger(item.channel) || item.channel < 0 || item.channel > 67 || QUARANTINED.has(item.channel) || seen.has(item.channel) || !Number.isInteger(item.period_us) || item.period_us < 20 || item.period_us > 20000 || !Number.isInteger(item.high_us) || item.high_us < 0 || item.high_us > item.period_us || !Number.isInteger(item.duration_ms) || item.duration_ms < 1 || item.duration_ms > 3000) throw Error('invalid PWM output item');
      seen.add(item.channel);
      return { channel: item.channel, period_us: item.period_us, high_us: item.high_us, duration_ms: item.duration_ms };
    });
    return { outputs, mode: args.mode };
  }
  if (name === 'capture_fpga_inputs') {
    if (!exact(args, ['samples', 'interval_cycles']) || !Number.isInteger(args.samples) || args.samples < 1 || args.samples > 1000 || !Number.isInteger(args.interval_cycles) || args.interval_cycles < 8 || args.interval_cycles > 32767 || args.samples * args.interval_cycles > 50_000_000) throw Error('capture range is invalid');
    return { samples: args.samples, interval_cycles: args.interval_cycles };
  }
  throw Error('unknown FPGA tool');
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Error('request too large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function createAx7020AgentBridge({ key, deviceId = DEVICE_ID, now = Date.now, offlineMs = OFFLINE_MS } = {}) {
  if (!validKey(key) || deviceId !== DEVICE_ID) throw Error('Invalid AX7020 agent configuration');
  const signingKey = Buffer.from(key, 'base64url');
  if (signingKey.length !== 32) throw Error('Invalid AX7020 agent key length');
  const replay = new Map();
  const tasks = new Map();
  let lastSeen = 0;
  let closed = false;

  function prune() {
    const time = now();
    for (const [nonce, expiry] of replay) if (expiry <= time) replay.delete(nonce);
    for (const [id, task] of tasks) {
      if (task.status === 'queued' && task.expiresAt <= time) {
        task.status = 'expired';
        task.resolve?.({ status: 'expired', error: 'AX7020 task expired before pickup' });
      }
      if (!['queued', 'claimed'].includes(task.status) && task.expiresAt + 60_000 <= time) tasks.delete(id);
      if (task.status === 'claimed' && task.claimedAt + TASK_TTL_MS <= time) {
        task.status = 'execution_uncertain';
        task.resolve?.({ status: 'execution_uncertain', error: 'Agent claimed the task but did not return a result; do not retry blindly' });
      }
    }
  }

  function send(res, status, body) {
    const bytes = Buffer.from(JSON.stringify(body));
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-DC-Signature': signed(signingKey, 'response', bytes) });
    res.end(bytes);
  }

  async function handleHttp(req, res, action) {
    const reject = status => { if (!res.headersSent) { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end(); } else res.destroy(); };
    if (closed || req.method !== 'POST' || req.headers.origin !== undefined || !['poll', 'result'].includes(action)) return reject(403);
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return reject(415);
    try {
      const body = await readBody(req);
      if (!equalHex(req.headers['x-dc-signature'], signed(signingKey, 'request', body))) return reject(401);
      const data = JSON.parse(body.toString('utf8'));
      const time = now();
      prune();
      if (!data || data.device_id !== deviceId || !validNonce(data.nonce) || !Number.isSafeInteger(data.timestamp) || Math.abs(time - data.timestamp) > REPLAY_WINDOW_MS || replay.has(data.nonce)) return reject(400);
      if (replay.size >= 4096) return reject(429);
      replay.set(data.nonce, time + 2 * REPLAY_WINDOW_MS);
      if (action === 'poll') {
        if (!exact(data, ['device_id', 'nonce', 'timestamp'])) return reject(400);
        lastSeen = time;
        const task = [...tasks.values()].find(item => item.status === 'queued' && item.expiresAt > time);
        if (task) { task.status = 'claimed'; task.claimedAt = time; }
        return send(res, 200, { nonce: data.nonce, ok: true, task: task ? { id: task.id, operation: task.operation, arguments: task.arguments, expires_at: task.expiresAt } : null });
      }
      if (!exact(data, ['device_id', 'nonce', 'timestamp', 'task_id', 'status'], ['result', 'error']) || !/^[a-f0-9]{32}$/.test(data.task_id) || !['completed', 'failed'].includes(data.status)) return reject(400);
      const task = tasks.get(data.task_id);
      if (!task || task.status !== 'claimed' || task.claimedAt + TASK_TTL_MS <= time) return reject(404);
      if (data.status === 'completed') {
        const result = JSON.stringify(data.result ?? {});
        if (Buffer.byteLength(result) > MAX_RESULT) return reject(413);
        task.result = data.result ?? {};
      } else {
        task.error = typeof data.error === 'string' ? data.error.slice(0, 500) : 'FPGA operation failed';
      }
      task.status = data.status;
      task.resolve?.({ status: task.status, ...(task.result !== undefined ? { result: task.result } : {}), ...(task.error ? { error: task.error } : {}) });
      return send(res, 200, { nonce: data.nonce, ok: true, task_id: task.id });
    } catch {
      return reject(400);
    }
  }

  async function callTool(name, rawArgs = {}, actor = 'gateway') {
    if (closed) throw Error('AX7020 agent bridge is closed');
    if (!TOOL_NAMES.has(name)) throw Error('Unknown AX7020 FPGA tool');
    if (!actorOK(actor)) throw Error('Invalid MCP actor');
    const args = validateToolArgs(name, rawArgs);
    if (name === 'get_fpga_agent_status') return status();
    prune();
    if (!lastSeen || now() - lastSeen > offlineMs) throw Error('AX7020 FPGA agent offline; no authenticated heartbeat received within ' + offlineMs + ' ms');
    const active = [...tasks.values()].filter(task => ['queued', 'claimed'].includes(task.status)).length;
    if (active >= MAX_PENDING) throw Error('AX7020 FPGA task queue is full');
    const id = randomBytes(16).toString('hex');
    const task = { id, operation: name, arguments: args, actor, createdAt: now(), expiresAt: now() + TASK_TTL_MS, status: 'queued' };
    tasks.set(id, task);
    const timeoutMs = name === 'capture_fpga_inputs' ? 25_000 : name === 'write_fpga_gpio' || name === 'set_fpga_pwm' ? 12_000 : 10_000;
    const outcome = await new Promise(resolve => {
      task.resolve = resolve;
      task.timer = setTimeout(() => {
        if (task.status === 'queued') task.status = 'expired';
        else if (task.status === 'claimed') task.status = 'execution_uncertain';
        resolve({ status: task.status, error: task.status === 'execution_uncertain' ? 'Agent execution outcome is uncertain; inspect FPGA status before retrying' : 'AX7020 task timed out' });
      }, timeoutMs);
    });
    if (task.timer) clearTimeout(task.timer);
    if (outcome.status !== 'completed') throw Error(outcome.error || 'AX7020 FPGA operation failed (' + outcome.status + ')');
    return { device_id: DEVICE_ID, operation: name, ...outcome.result };
  }

  function status() {
    prune();
    return {
      device_id: DEVICE_ID,
      online: !!lastSeen && now() - lastSeen <= offlineMs,
      last_seen: lastSeen ? new Date(lastSeen).toISOString() : null,
      pending_tasks: [...tasks.values()].filter(task => ['queued', 'claimed'].includes(task.status)).length,
      completed_tasks_retained: [...tasks.values()].filter(task => task.status === 'completed').length,
    };
  }

  return {
    tools: FPGA_TOOLS,
    status,
    callTool,
    handleHttp,
    async close() {
      closed = true;
      for (const task of tasks.values()) {
        if (task.timer) clearTimeout(task.timer);
        task.resolve?.({ status: 'cancelled', error: 'AX7020 gateway stopped' });
      }
      tasks.clear();
    },
  };
}
