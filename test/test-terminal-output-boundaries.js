import './helpers/test-home.js';
import './helpers/managed-transport-env.js';
import '../dist/runtime/tunnel-worker-env.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { MANAGED_TEXT_PAGE_CHARS } from '../dist/config.js';
import { configManager } from '../dist/config-manager.js';
import { terminalManager } from '../dist/terminal-manager.js';
import { readProcessOutput } from '../dist/tools/improved-process-tools.js';

// Pass the child's bytes through directly on Windows as well as on POSIX.
const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';

async function waitForTail(pid, ready) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const page = terminalManager.readOutputPaginated(pid, -10, 10);
    const text = page.lines.join('\n');
    if (ready(text, page)) return text;
    await delay(20);
  }
  assert.fail('Timed out waiting for the terminal output');
}

test('stdout and stderr each keep a UTF-8 character split between writes', async () => {
  // Write both prefixes alongside the first bytes of 中 and 😀. Receiving
  // both prefixes before allowing the suffixes guarantees separate chunks.
  const writer = [
    "process.stdout.write(Buffer.concat([Buffer.from('out-begin'), Buffer.from([0xe4, 0xb8])]))",
    "process.stderr.write(Buffer.concat([Buffer.from('err-begin'), Buffer.from([0xf0, 0x9f])]))",
    "process.stdin.once('data', () => {",
    "  process.stdout.end(Buffer.concat([Buffer.from([0xad]), Buffer.from('out-end')]))",
    "  process.stderr.end(Buffer.concat([Buffer.from([0x98, 0x80]), Buffer.from('err-end')]))",
    "  process.stdin.destroy()",
    "})",
  ].join(';');
  const { pid } = await terminalManager.executeCommand(`node -e "${writer}"`, 100, shell);
  try {
    await waitForTail(pid, text => text.includes('out-begin') && text.includes('err-begin'));
    terminalManager.readOutputPaginated(pid);
    // This child cannot write again until we resume it. An empty read must
    // return while it is still quiet, even when a long wait was requested.
    const empty = await readProcessOutput({ pid, length: 0, timeout_ms: 10_000 }, undefined, AbortSignal.timeout(1000));
    assert.ok(!empty.isError, empty.content[0].text);
    assert.match(empty.content[0].text, /Reading 0 new lines/);
    assert.ok(terminalManager.sendInputToProcess(pid, 'continue'));
    const output = await waitForTail(pid, (text, page) => page.isComplete && text.includes('out-end') && text.includes('err-end'));
    assert.doesNotMatch(output, /\uFFFD/);
    assert.match(output, /中out-end/);
    assert.match(output, /😀err-end/);
  } finally {
    if (terminalManager.getSession(pid)) await terminalManager.forceTerminate(pid);
  }
});

test('a capped tail keeps the end of the requested range and leaves the incremental cursor intact', async () => {
  const rowCount = 100_000;
  const row = 'abcdefghij';
  const writer = `process.stdout.write('${row}'.repeat(${rowCount / row.length}).split('').join(String.fromCharCode(10))+String.fromCharCode(10))`;
  const { pid } = await terminalManager.executeCommand(`node -e "${writer}"`, 10000, shell);
  await waitForTail(pid, (_, page) => page.totalLines === rowCount);
  const rangeStart = 3;
  const rangeLength = 80_000;
  const tail = terminalManager.readOutputPaginated(pid, -(rowCount - rangeStart), rangeLength);
  const expectedCount = Math.floor(MANAGED_TEXT_PAGE_CHARS / 2); // 1 character and its separator
  const expectedStart = rangeStart + rangeLength - expectedCount;
  assert.equal(tail.readFrom, expectedStart);
  assert.equal(tail.readCount, expectedCount);
  assert.equal(tail.remaining, rowCount - rangeStart - rangeLength);
  assert.equal(tail.lines.join(''), row.repeat(rowCount / row.length).slice(expectedStart, rangeStart + rangeLength));
  assert.deepEqual(terminalManager.readOutputPaginated(pid, 0, 3).lines, ['a', 'b', 'c']);
  assert.deepEqual(terminalManager.readOutputPaginated(pid, -3, 0).lines, []);
});

test('invalid explicit page bounds are rejected and a fractional saved line limit can still be used', async () => {
  const { pid } = await terminalManager.executeCommand('node -e "console.log(1); console.log(2); console.log(3)"', 5000, shell);
  await waitForTail(pid, (_, page) => page.totalLines === 3);
  for (const args of [{ offset: 0.5 }, { offset: -1.5 }, { length: 1.5 }, { length: -1 }]) {
    const result = await readProcessOutput({ pid, ...args });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Invalid arguments/);
  }
  const { fileReadLineLimit } = await configManager.getConfig();
  try {
    await configManager.setValue('fileReadLineLimit', 2.5);
    const result = await readProcessOutput({ pid, offset: -3 });
    assert.match(result.content[0].text, /Reading last 2 lines/);
    assert.match(result.content[0].text, /1\r?\n2/);
  } finally {
    await configManager.setValue('fileReadLineLimit', fileReadLineLimit);
  }
});
