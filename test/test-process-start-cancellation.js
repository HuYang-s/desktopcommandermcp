import assert from 'node:assert/strict';
import { terminalManager } from '../dist/terminal-manager.js';
import { startProcess, interactWithProcess, forceTerminate } from '../dist/tools/improved-process-tools.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
  const controller = new AbortController();
  let result;
  let started = false;
  try {
    const pending = terminalManager.executeCommand(
      'node -e "setInterval(() => {}, 1000)"',
      60_000,
      process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/bash'),
      false,
      60_000,
      controller.signal,
    );
    await new Promise(resolve => setTimeout(resolve, 150));
    controller.abort(new Error('test MCP cancellation'));
    result = await Promise.race([
      pending,
      new Promise((_, reject) => setTimeout(() => reject(new Error('cancelled process did not settle')), 8000)),
    ]);
    started = true;
    assert.equal(result.cancelled, true, 'process start must report request cancellation');
    assert.equal(result.terminationConfirmed, true, 'process tree must be confirmed terminated');
    assert.equal(result.processState.isFinished, true, 'cancelled process must be finished');
    assert.equal(terminalManager.getSession(result.pid), undefined, 'cancelled process session must be cleaned up');
    console.log('PASS MCP cancellation terminates the started process tree and releases its session');

    const virtualSession = await startProcess({ command: 'node:local', timeout_ms: 60_000 });
    const virtualPid = virtualSession.structuredContent?.pid;
    assert.equal(typeof virtualPid, 'number', 'node:local session must start');
    const nodeController = new AbortController();
    const nodeExecution = interactWithProcess({ pid: virtualPid, input: 'while (true) {}', timeout_ms: 60_000 }, undefined, nodeController.signal);
    await new Promise(resolve => setTimeout(resolve, 150));
    nodeController.abort(new Error('test node:local cancellation'));
    const nodeResult = await Promise.race([
      nodeExecution,
      new Promise((_, reject) => setTimeout(() => reject(new Error('node:local execution did not cancel')), 8000)),
    ]);
    assert.equal(nodeResult.isError, true);
    assert.equal(nodeResult.structuredContent?.status, 'cancelled');
    await forceTerminate({ pid: virtualPid });
    console.log('PASS MCP cancellation terminates node:local execution without leaving a child process');
  } finally {
    if (result?.pid && !started) await terminalManager.forceTerminate(result.pid).catch(() => {});
  }
}

runIfMain(import.meta.url, runTests);
