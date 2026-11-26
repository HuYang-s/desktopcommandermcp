import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { toolArgSchemas, WritePdfArgsSchema, ReadFileArgsSchema, EditBlockArgsSchema, KillProcessArgsSchema, StartSearchArgsSchema } from '../dist/tools/schemas.js';
import { toolInputJsonSchema } from '../dist/utils/tool-input-schema.js';
import { detectUnsupportedParams, getSupportedParams } from '../dist/utils/unsupportedParams.js';
import { connectToServer, answerText } from './helpers/mcp-client.js';
import { createTestEnv } from './helpers/test-env.js';

test('Zod 4 preserves tool parameter names, required inputs and runtime validation', () => {
  assert.equal(typeof z.toJSONSchema, 'function');
  for (const [name, schema] of Object.entries(toolArgSchemas)) {
    const wire = toolInputJsonSchema(schema);
    assert.equal(wire.type, 'object', name);
    assert.equal(wire.additionalProperties, false, name);
    assert.deepEqual(Object.keys(wire.properties).sort(), getSupportedParams(schema).sort(), name);
    for (const key of wire.required ?? []) assert.ok(key in wire.properties, `${name}: ${key}`);
  }
  const read = toolInputJsonSchema(ReadFileArgsSchema);
  assert.deepEqual(read.required, ['path']);
  assert.equal(read.properties.offset.default, 0);
  assert.equal(read.properties.length.default, 1000);
  assert.deepEqual(ReadFileArgsSchema.parse({ path: 'a', options: { custom: { enabled: true } } }).options, { custom: { enabled: true } });
  assert.deepEqual(detectUnsupportedParams({ file_path: 'a', invented: true }, EditBlockArgsSchema), ['invented']);
  assert.equal(EditBlockArgsSchema.safeParse({ file_path: 'a' }).success, false);
  assert.equal(EditBlockArgsSchema.safeParse({ file_path: 'a', old_string: 'x', new_string: '' }).success, true);
  assert.equal(KillProcessArgsSchema.safeParse({ pid: 0 }).success, false);
  assert.equal(StartSearchArgsSchema.safeParse({ path: '.', pattern: 'x', maxResults: -1 }).success, false);
  const op = [{ type: 'delete', pageIndexes: [1] }];
  assert.deepEqual(WritePdfArgsSchema.parse({ path: 'a.pdf', content: JSON.stringify(op) }).content, op);
  assert.deepEqual(WritePdfArgsSchema.parse({ path: 'a.pdf', content: op }).content, op);
  assert.equal(WritePdfArgsSchema.parse({ path: 'a.pdf', content: '# Markdown' }).content, '# Markdown');
  assert.equal(WritePdfArgsSchema.safeParse({ path: 'a.pdf', content: [{ type: 'invalid' }] }).success, false);
  assert.equal(toolInputJsonSchema(WritePdfArgsSchema).properties.content.anyOf.length, 2);
});

test('real SDK stdio handshake publishes nonempty schemas and preserves runtime calls', async () => {
  const env = createTestEnv();
  let client;
  try {
    client = await connectToServer('zod4-release-regression', { ...env.env, DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1' });
    const { tools } = await client.listTools();
    const mapped = tools.filter(t => toolArgSchemas[t.name]);
    assert.ok(mapped.length >= 20, `only ${mapped.length} schema-backed tools`);
    for (const tool of mapped) assert.deepEqual(tool.inputSchema, toolInputJsonSchema(toolArgSchemas[tool.name]), tool.name);
    const filename = path.join(env.home, 'schema-smoke.txt');
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, `${name}: ${answerText(result)}`);
      return answerText(result);
    };
    await call('write_file', { path: filename, content: 'before\n' });
    assert.match(await call('read_file', { path: filename, view_range: [0, 1] }), /not supported|unsupported/i);
    await call('edit_block', { file_path: filename, old_string: 'before', new_string: 'after' });
    assert.equal(await fs.readFile(filename, 'utf8'), 'after\n');
    assert.match(await call('start_process', { command: 'echo DC_ZOD4_OK', timeout_ms: 3000 }), /DC_ZOD4_OK/);
    console.log(`SDK handshake and ${mapped.length} schema-backed tool contracts verified`);
  } finally {
    await client?.close();
    env.cleanup();
  }
});
