import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTestEnv } from '../test/helpers/test-env.js';
import { answerText } from '../test/helpers/mcp-client.js';
import download from './download-all-ripgrep.cjs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const archive = path.resolve(process.argv[2] ?? `desktop-commander-${pkg.version}.mcpb`);
const sandbox = createTestEnv();
const root = path.join(sandbox.home, 'extension');
let client;
try {
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', [
    'import pathlib, sys, zipfile',
    'root = pathlib.Path(sys.argv[2]).resolve()',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    '    assert z.testzip() is None, "Corrupt archive"',
    '    for entry in z.infolist():',
    '        assert (root / entry.filename).resolve().is_relative_to(root), "Unsafe archive path"',
    '    z.extractall(root)',
  ].join('\n'), archive, root], { stdio: 'inherit' });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
  const rgRoot = path.join(root, 'node_modules/@vscode/ripgrep');
  for (const {name} of download.PLATFORMS) {
    const binary = path.join(rgRoot, 'bin', `rg-${name}${name.includes('windows') ? '.exe' : ''}`);
    assert.ok(fs.statSync(binary).size > 0, name);
  }
  const { rgPath } = await import(pathToFileURL(path.join(rgRoot, 'lib/index.js')).href);
  assert.ok(rgPath.startsWith(rgRoot + path.sep), 'ripgrep resolved outside extracted bundle');
  assert.match(execFileSync(rgPath, ['--version'], {encoding:'utf8'}), /ripgrep/i);
  console.log('Archive CRC, manifest version, all 11 ripgrep binaries, native execution: PASS');
  client = new Client({name: 'release-bundle-check', version: '1.0.0'});
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'dist/index.js'), '--offline-startup'],
    cwd: root,
    env: { ...sandbox.env, DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1' },
    stderr: 'pipe',
  });
  transport.stderr?.resume();
  await client.connect(transport, {timeout: 30_000});
  const {tools} = await client.listTools();
  assert.ok(tools.length >= 20);
  for (const tool of tools) assert.equal(tool.inputSchema.type, 'object', tool.name);
  const call = async (name, args) => {
    const answer = await client.callTool({name, arguments: args});
    assert.ok(!answer.isError, `${name}: ${answerText(answer)}`);
    return answerText(answer);
  };
  const filename = path.join(sandbox.home, 'release-marker.txt');
  await call('write_file', {path: filename, content: 'DC_RELEASE_BUNDLE_OK\n'});
  assert.match(await call('read_file', {path: filename}), /DC_RELEASE_BUNDLE_OK/);
  assert.match(await call('start_process', {command: 'echo DC_RELEASE_PROCESS_OK', timeout_ms:3000}), /DC_RELEASE_PROCESS_OK/);
  console.log(`Extracted MCPB: ${tools.length} tools, handshake, write/read and process execution: PASS`);
  const sha = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  fs.writeFileSync(archive + '.sha256', sha + '  ' + path.basename(archive) + '\n');
  console.log('SHA256: ' + sha);
} finally {
  try { await client?.close(); } finally { sandbox.cleanup(); }
}
