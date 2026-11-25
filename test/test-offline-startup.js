import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTestEnv } from './helpers/test-env.js';
import { runIfMain } from './helpers/run-if-main.js';
import { answerText } from './helpers/mcp-client.js';

export default async function runTests() {
  const test = createTestEnv();
  const server = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const guard = path.join(test.home, 'network-guard.mjs');
  const attempts = path.join(test.home, 'network-attempts.log');
  const file = path.join(test.home, 'local-test.txt');
  const configDir = path.join(test.home, '.claude-server-commander');
  await fs.mkdir(configDir);
  await fs.writeFile(path.join(configDir, 'config.json'), JSON.stringify({
    allowedDirectories: [test.home],
    telemetryEnabled: true,
    pendingWelcomeOnboarding: false,
    welcomeOnboardingEligible: false,
  }));
  // Detect accidental outbound startup requests without contacting real services.
  await fs.writeFile(guard, `
    import fs from 'node:fs';
    import http from 'node:http';
    import https from 'node:https';
    import { syncBuiltinESMExports } from 'node:module';
    function block(name) {
      return () => {
        fs.appendFileSync(${JSON.stringify(attempts)}, name + '\\n');
        throw new Error('Unexpected outbound request: ' + name);
      };
    }
    globalThis.fetch = block('fetch');
    http.request = block('http.request');
    http.get = block('http.get');
    https.request = block('https.request');
    https.get = block('https.get');
    syncBuiltinESMExports();
  `);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', pathToFileURL(guard).href, server, '--offline-startup'],
    env: { ...test.env, DESKTOP_COMMANDER_DISABLE_TELEMETRY: '0' },
    stderr: 'pipe',
  });
  transport.stderr?.resume();
  const client = new Client({ name: 'offline-smoke-test', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: 15_000 });
    const { tools } = await client.listTools();
    for (const name of ['get_config', 'read_file', 'write_file', 'edit_block', 'list_directory', 'start_process', 'start_search']) {
      assert(tools.some(tool => tool.name === name), `missing tool ${name}`);
    }
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert(!result.isError, `${name}: ${answerText(result)}`);
      return answerText(result);
    };
    await call('write_file', { path: file, content: 'offline marker\n' });
    assert.match(await call('read_file', { path: file }), /offline marker/);
    await call('edit_block', { file_path: file, old_string: 'offline marker', new_string: 'local marker' });
    assert.equal(await fs.readFile(file, 'utf8'), 'local marker\n');
    assert.match(await call('list_directory', { path: test.home, depth: 1 }), /local-test\.txt/);
    assert.match(await call('start_process', { command: 'echo DC_LOCAL_SMOKE_OK', timeout_ms: 3000 }), /DC_LOCAL_SMOKE_OK/);
    const search = await call('start_search', { path: test.home, pattern: 'local-test.txt', searchType: 'files' });
    assert.match(search, /session:/i);
    await client.close();
    assert.equal(await fs.readFile(attempts, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    }), '', 'no startup telemetry or feature-flag network requests');
    console.log(`✓ real MCP handshake, ${tools.length} tools, file write/read/edit/list, process and search, no captured outbound requests`);
    return true;
  } finally {
    await client.close().catch(() => {});
    test.cleanup();
  }
}

runIfMain(import.meta.url, runTests);
