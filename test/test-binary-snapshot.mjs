import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {createWorkspaceService} from '../deploy/multi-client/device-workspace.mjs';
import {dispatchWorkspace} from '../deploy/multi-client/private-workspace-rpc.mjs';

const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dc-snapshot-')));
const workspace = path.join(temp, 'share');
const approvalDirectory = path.join(temp, 'state');
const file = path.join(workspace, 'sample.pdf');
const originalOpen = fs.open;
try {
  await fs.mkdir(workspace);
  await fs.mkdir(approvalDirectory, {mode: 0o700});
  const payload = randomBytes(1024 * 1024);
  await fs.writeFile(file, payload);
  const service = await createWorkspaceService({workspace, approvalDirectory});

  // Count application reads of the fixture independently of OS page caching.
  let bytesRead = 0;
  fs.open = async function (name, ...args) {
    const handle = await originalOpen(name, ...args);
    if (name === file) {
      const read = handle.read.bind(handle);
      handle.read = async (...params) => {
        const result = await read(...params);
        bytesRead += result.bytesRead;
        return result;
      };
    }
    return handle;
  };
  const info = await dispatchWorkspace(service, 'reader', 'binary_info', {path: 'sample.pdf'});
  const chunks = [];
  const request = {path: 'sample.pdf', expected_sha256: info.sha256, offset: 0};
  while (request.offset < info.bytes) {
    const chunk = await dispatchWorkspace(service, 'reader', 'binary_chunk', request);
    assert(chunk.nextOffset > request.offset);
    request.offset = chunk.nextOffset;
    chunks.push(Buffer.from(chunk.base64, 'base64'));
  }
  assert.deepEqual(Buffer.concat(chunks), payload);
  assert.equal(bytesRead, payload.length);
  assert.equal(chunks.length, 43);
  request.offset = 0;
  await dispatchWorkspace(service, 'second-reader', 'binary_chunk', request);
  assert.equal(bytesRead, payload.length * 2);
  await fs.writeFile(file, randomBytes(payload.length));
  await assert.rejects(dispatchWorkspace(service, 'second-reader', 'binary_chunk', request), /changed/i);
  console.log('PASS 1 MiB read once for 43 chunks, client isolation and same-size replacement');
} finally {
  fs.open = originalOpen;
  await fs.rm(temp, {recursive: true, force: true});
}
