import assert from 'node:assert/strict';
import { startProcess, interactWithProcess, forceTerminate, MAX_NODE_OUTPUT_CHARS } from '../dist/tools/improved-process-tools.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const session = await startProcess({ command: 'node:local', timeout_ms: 15000 });
  const pid = Number(/PID (-\d+)/.exec(session.content[0].text)?.[1]);
  assert(pid < 0);
  try {
    const unicode = await interactWithProcess({ pid, input: `
      const bytes = Buffer.from('中文🙂');
      for (const byte of bytes) {
        process.stdout.write(Buffer.from([byte]));
        await new Promise(resolve => setTimeout(resolve, 15));
      }
    ` });
    assert.equal(unicode.content[0].text, '中文🙂');
    assert.equal(unicode.structuredContent.truncated, false);
    const result = await interactWithProcess({ pid, input: `
      process.stdout.write('中'.repeat(${MAX_NODE_OUTPUT_CHARS - 1}) + '🙂\\nnext\\n');
      process.stderr.write('x'.repeat(${MAX_NODE_OUTPUT_CHARS + 1024}));
    ` });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(result.structuredContent.totalLines, 2);
    assert.equal(result.structuredContent.shownLines, 1);
    const output = result.content[0].text;
    assert(output.length <= MAX_NODE_OUTPUT_CHARS + 160);
    assert.match(output, /stdout truncated/);
    assert.match(output, /stderr truncated/);
    assert(!/[\uD800-\uDFFF\uFFFD]/.test(output));
    const failed = await interactWithProcess({ pid, input: `process.stderr.write('e'.repeat(${MAX_NODE_OUTPUT_CHARS + 32})); process.exitCode = 2;` });
    assert(failed.isError);
    assert.match(failed.content[0].text, /stderr truncated/);
    assert(failed.content[0].text.length < MAX_NODE_OUTPUT_CHARS + 160);
    console.log('✓ Unicode split across chunks, stdout and stderr caps, truncation metadata, error output');
  } finally {
    await forceTerminate({ pid });
  }
}
runIfMain(import.meta.url, runTests);
