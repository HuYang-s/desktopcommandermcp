import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../dist/utils/atomic-write.js';
import { runIfMain, skip } from './helpers/run-if-main.js';

export default async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-atomic-replace-'));
  const dest = path.join(dir, 'config.json');
  try {
    await fs.writeFile(dest, 'old content');
    const reader = await fs.open(dest, 'r');
    try {
      await writeFileAtomic(dest, 'new content');
      assert.equal(await reader.readFile('utf8'), 'old content');
      assert.equal(await fs.readFile(dest, 'utf8'), 'new content');
      console.log('Existing reader sees old file; new opens see replacement.');
    } finally { await reader.close(); }
    await assert.rejects(writeFileAtomic(dest, 'rejected', {
      beforeCommit: () => { throw new Error('guard rejected'); },
    }), /guard rejected/);
    assert.equal(await fs.readFile(dest, 'utf8'), 'new content');
    assert.deepEqual(await fs.readdir(dir), ['config.json']);
    if (process.platform === 'win32') {
      await fs.chmod(dest, 0o444);
      try {
        await assert.rejects(writeFileAtomic(dest, 'must not replace read-only destination'), { code: 'EPERM' });
        assert.equal(await fs.readFile(dest, 'utf8'), 'new content');
      } finally { await fs.chmod(dest, 0o666); }
    } else {
      skip('Windows read-only destination semantics are platform specific');
    }
    console.log('Guard, permission semantics and cleanup verified.');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
runIfMain(import.meta.url, run);
