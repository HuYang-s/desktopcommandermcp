import { execFileSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

/**
 * Creates a path whose fs.readFile never completes, so each read holds a libuv
 * threadpool thread the way a read on a stalled cloud or network mount does.
 *
 * macOS/Linux: a FIFO that nobody writes to.
 * Windows: a named pipe whose server accepts every connection and never sends.
 *
 * Returns { path, close }; close() releases the pipe server / the FIFO's readers.
 */
export async function createStalledReadTarget(name = 'dc-stall') {
  const id = `${name}-${process.pid}-${Date.now()}`;

  if (process.platform !== 'win32') {
    // In the temporary folder's real path, like the test homes (see test-env.js)
    const fifo = path.join(fs.realpathSync.native(os.tmpdir()), id);
    // A child process, so it doesn't use the threadpool; no shell, so the path reaches it as written
    execFileSync('mkfifo', [fifo]);
    // Hold a writer open BEFORE readers start, so they block in read(), not
    // in an open() that races a transient writer at cleanup on Darwin.
    const writer = fs.openSync(fifo, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    let closed = false;
    return {
      path: fifo,
      close: () => {
        if (closed) return;
        closed = true;
        try {
          fs.rmSync(fifo, { force: true });
        } finally {
          fs.closeSync(writer);
        }
      },
    };
  }

  const pipePath = `\\\\.\\pipe\\${id}`;
  const sockets = new Set();
  const server = net.createServer((socket) => {
    // Hold the connection open and never write: the reader's ReadFile blocks
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipePath, resolve);
  });
  server.unref();
  return {
    path: pipePath,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

/** One reader per FIFO/pipe: Darwin may leave concurrent reads on a shared
 * FIFO blocked after the last writer closes; Windows also limits pending pipe
 * instances. Independent targets preserve real threadpool pressure and release
 * each blocked syscall on teardown. */
export async function createStalledReadTargets(count, name = 'dc-stall') {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('invalid stalled read count');
  const targets = [];
  try {
    for (let i = 0; i < count; i++) targets.push(await createStalledReadTarget(`${name}-${i}`));
  } catch (error) {
    for (const target of targets) target.close();
    throw error;
  }
  let closed = false;
  return {
    paths: targets.map(target => target.path),
    close() {
      if (closed) return;
      closed = true;
      for (const target of targets) target.close();
    },
  };
}
