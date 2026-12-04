#!/usr/bin/env node
/** Compare the MCPB tool inventory to the built server over stdio. */
import { readFile } from 'node:fs/promises';
import { connectToServer } from '../test/helpers/mcp-client.js';
import { createTestEnv } from '../test/helpers/test-env.js';

async function readManifest() {
  try {
    return await readFile(new URL('../mcpb-bundle/manifest.json', import.meta.url), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // A source build has no staging directory. Packaging copies the tool
    // declarations directly from this template.
    return readFile(new URL('../manifest.template.json', import.meta.url), 'utf8');
  }
}

const manifest = JSON.parse(await readManifest());
const declared = manifest.tools.map(tool => tool.name).sort();
const sandbox = createTestEnv();
let client;
try {
  client = await connectToServer('validate-tools-sync', sandbox.env);
  const { tools } = await client.listTools();
  const actual = tools.map(tool => tool.name).sort();
  if (declared.length === actual.length && declared.every((name, index) => name === actual[index])) {
    console.log(`Manifest and running MCP server agree on all ${actual.length} tools.`);
  } else {
    console.error('MCP tool inventories differ.');
    const missing = actual.filter(name => !declared.includes(name));
    const extra = declared.filter(name => !actual.includes(name));
    if (missing.length) console.error('Missing from manifest:', missing.join(', '));
    if (extra.length) console.error('Missing from server:', extra.join(', '));
    if (!missing.length && !extra.length) {
      console.error('A tool name occurs a different number of times in the two lists.');
      console.error('Manifest:', declared.join(', '));
      console.error('Server:  ', actual.join(', '));
    }
    process.exitCode = 1;
  }
} finally {
  try {
    await client?.close();
  } finally {
    sandbox.cleanup();
  }
}
