#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const root = fileURLToPath(new URL('../..', import.meta.url));
const [action, id, ...rest] = process.argv.slice(2);
const service = 'com.desktopcommandermcp.tunnel';
const validKey = value => typeof value === 'string' && /^[!-~]{1,1280}$/.test(value);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const uid = process.getuid?.();
const fail = message => { throw new Error(message); };

function privateDirectory() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  if (!path.isAbsolute(base)) fail('XDG_CONFIG_HOME must be absolute.');
  const dir = path.join(base, service);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o077) !== 0)
    fail('Credential directory must be an owner-only real directory (0700).');
  return dir;
}
function readKey(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    fail('Cannot safely open credential file.');
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== uid || st.nlink !== 1 || (st.mode & 0o077) !== 0 || st.size > 1281)
      fail('Credential file must be a regular owner-only file (0600).');
    const value = fs.readFileSync(fd, 'utf8').replace(/\n$/, '');
    if (!validKey(value)) fail('Invalid stored credential.');
    return value;
  } finally { fs.closeSync(fd); }
}
function atomicWrite(dir, name, value) {
  const temp = path.join(dir, '.new-' + randomBytes(16).toString('hex'));
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, value); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, path.join(dir, name));
  } finally { fs.rmSync(temp, { force: true }); }
}
function readStdin() {
  const chunks = [];
  let length = 0;
  const buf = Buffer.alloc(512);
  for (;;) {
    const n = fs.readSync(0, buf, 0, buf.length, null);
    if (!n) break;
    length += n;
    if (length > 1282) fail('Credential input too long.');
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  const input = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  if (!validKey(input)) fail('API key must contain 1–1280 printable non-space ASCII characters.');
  return input;
}
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/^(?:CONTROL_PLANE_|OPENAI_(?:API_KEY|ADMIN_KEY|ACCESS_TOKEN)$|TUNNEL_CLIENT_|MCP_|HEALTH_|ADMIN_UI_|HARPOON_|CLOUDFLARED_|TRACING_|PID_FILE$|LOG_|ALLOW_REMOTE_UI$|OPEN_WEB_UI$|FORWARD_REQUEST_ID$)/i.test(k)));

async function main() {
  if (process.platform !== 'linux') fail('This launcher is for Linux.');
  if (!['status', 'save', 'delete', 'validate', 'start'].includes(action) ||
      !/^tunnel_[A-Za-z0-9_-]{1,128}$/.test(id || '') || rest.length)
    fail('Usage: node deploy/linux/linux-tunnel.mjs <status|save|delete|validate|start> tunnel_ID');
  const dir = privateDirectory();
  const name = id + '.key';
  const file = path.join(dir, name);
  if (action === 'save') {
    readKey(file); // refuse existing insecure or symlink entries
    const key = readStdin();
    atomicWrite(dir, name, key + '\n');
    if (readKey(file) !== key) fail('Credential save could not be verified.');
    console.log('An API key is saved for this tunnel.');
    return 0;
  }
  if (action === 'status') {
    console.log(readKey(file) === null ? 'No API key is saved for this tunnel.' : 'An API key is saved for this tunnel.');
    return 0;
  }
  if (action === 'delete') {
    readKey(file);
    fs.rmSync(file, { force: true });
    console.log('No API key is saved for this tunnel.');
    return 0;
  }

  const node = process.execPath;
  const client = path.resolve(process.env.TUNNEL_CLIENT || path.join(root, 'deploy/linux/tunnel-client/tunnel-client'));
  fs.accessSync(client, fs.constants.X_OK);
  // Do not permit ambient launch overrides. Preflight checks conflicting
  // environment variables before the runtime receives the stored key.
  const preflight = spawnSync(node, [path.join(root,'deploy/tunnel-launch-preflight.mjs')], {
    cwd: root, env: process.env, stdio: 'inherit',
  });
  if (preflight.status !== 0) fail('Offline startup preflight failed.');
  if (action === 'validate') return 0;
  const key = readKey(file);
  if (key === null) fail('No saved API key. Save it via stdin first.');
  const entry = path.join(root, 'dist/index.js');
  const preload = pathToFileURL(path.join(root, 'dist/runtime/tunnel-worker-env.js')).href;
  const command = ['/usr/bin/env', '-u', 'CONTROL_PLANE_API_KEY', '-u', 'OPENAI_API_KEY',
    '-u', 'OPENAI_ADMIN_KEY', '-u', 'OPENAI_ACCESS_TOKEN', node, '--import', preload,
    entry, '--offline-startup', '--managed-shutdown'].map(quote).join(' ');
  const profile = {
    config_version: 1,
    control_plane: {base_url:'https://api.openai.com', tunnel_id:id, api_key:'env:CONTROL_PLANE_API_KEY'},
    health: {listen_addr:'127.0.0.1:0'},
    admin_ui: {open_browser:false},
    log: {level:'info', format:'json'},
    mcp: {commands:[{channel:'main',command}]},
  };
  // JSON is a valid YAML 1.2 document; the official profile loader requires .yaml.
  const profileName = id + '.' + randomBytes(12).toString('hex') + '.yaml';
  const profileFile = path.join(dir, profileName);
  atomicWrite(dir, profileName, JSON.stringify(profile));
  const env = {...cleanEnv(), CONTROL_PLANE_API_KEY:key};
  delete env.NODE_OPTIONS;
  try {
    const doctor = spawnSync(client,['doctor','--profile-file',profileFile,'--explain'],{
      cwd:root, env, stdio:'inherit', timeout:30000,
    });
    if (doctor.status !== 0) fail('Tunnel profile validation failed.');
    const child = spawn(client,['run','--profile-file',profileFile],{cwd:root,env,stdio:'inherit'});
    const forward = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
    const term = () => forward('SIGTERM'), int = () => forward('SIGINT'), hup = () => forward('SIGHUP');
    process.on('SIGTERM',term); process.on('SIGINT',int); process.on('SIGHUP',hup);
    try {
      return await new Promise((resolve,reject)=>{
        child.once('error',reject);
        child.once('exit',(code,signal)=>resolve(code ?? (signal==='SIGTERM'?143:signal==='SIGINT'?130:1)));
      });
    } finally {
      process.off('SIGTERM',term);process.off('SIGINT',int);process.off('SIGHUP',hup);
    }
  } finally { fs.rmSync(profileFile,{force:true}); }
}
try { process.exitCode = await main(); }
catch (e) { console.error(e.message); process.exitCode = 1; }
