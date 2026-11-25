import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const conflicts = /^(?:TUNNEL_CLIENT_(?:CONFIG|PROFILE(?:_DIR|_FILE)?)|CONTROL_PLANE_(?:BASE_URL|TUNNEL_ID|URL_PATH|RESIDENCY|EXTRA_HEADERS|POLL_CHANNELS)|MCP_(?:COMMAND|SERVER_URL)|HEALTH_(?:LISTEN_ADDR|UNIX_SOCKET|URL_FILE)|PID_FILE|LOG_(?:HTTP_RAW_UNSAFE|FILE)|ALLOW_REMOTE_UI|OPEN_WEB_UI|ADMIN_UI_PUBLIC_ORIGIN|HARPOON_(?:TARGETS|ADDITIONAL_TRANSPORTS|CAPTURE_PAYLOADS)|CLOUDFLARED_(?:MANAGED|TUNNEL_TOKEN|PATH)|TRACING_(?:ENABLED|FILE))$/i;

const names = Object.keys(process.env).filter(name => conflicts.test(name) && process.env[name] !== '').sort();
if (names.length) {
  console.error('Conflicting tunnel environment variables: ' + names.join(', ') + '. Unset them before starting this profile.');
  process.exit(1);
}
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error('Node.js 22.12 or later is required.');
  process.exit(1);
}
for (const relative of ['../dist/index.js', '../dist/runtime/tunnel-worker-env.js']) {
  if (!existsSync(fileURLToPath(new URL(relative, import.meta.url)))) {
    console.error('Build the project first: npm ci; npm run build');
    process.exit(1);
  }
}
console.log('Offline startup preflight passed.');
