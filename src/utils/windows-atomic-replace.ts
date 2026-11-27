import path from 'node:path';

// Windows FileRenameInfoEx, introduced in Windows 10. REPLACE_IF_EXISTS and
// POSIX_SEMANTICS keep existing read handles attached to the old file while
// new opens see the new file. No IGNORE_READONLY_ATTRIBUTE flag is used.
// Load only on a contended atomic write on Windows; never for normal moves.
async function loadBindings() {
  const { default: koffi } = await import('koffi');
  const kernel = koffi.load('kernel32.dll');
  return {
    create: kernel.func('intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)'),
    set: kernel.func('int __stdcall SetFileInformationByHandle(intptr_t, int, void *, uint32_t)'),
    close: kernel.func('int __stdcall CloseHandle(intptr_t)'),
  };
}

let bindings: ReturnType<typeof loadBindings> | undefined;

/** Best effort native replacement; false leaves the ordinary retry path in charge. */
export async function tryWindowsAtomicReplace(from: string, to: string, beforeAttempt?: () => void | Promise<void>): Promise<boolean> {
  if (process.platform !== 'win32' || !['x64', 'arm64', 'ia32'].includes(process.arch)) return false;
  let api: Awaited<ReturnType<typeof loadBindings>>;
  try {
    api = await (bindings ??= loadBindings());
  } catch {
    return false; // unsupported native binary or older host
  }
  await beforeAttempt?.(); // do not swallow failed commit guards
  const name = Buffer.from(path.resolve(to), 'utf16le');
  const wide = process.arch !== 'ia32';
  const start = wide ? 20 : 12;
  const info = Buffer.alloc(start + name.length + 2);
  info.writeUInt32LE(3, 0); // REPLACE_IF_EXISTS | POSIX_SEMANTICS
  info.writeUInt32LE(name.length, wide ? 16 : 8);
  name.copy(info, start);
  const handle = api.create(path.resolve(from), 0x10000, 7, null, 3, 0x02000000, null);
  if (Number(handle) === -1) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      api.set.async(handle, 22, info, info.length, (error: unknown, result: number) => resolve(!error && Boolean(result)));
    });
  } catch {
    return false;
  } finally {
    api.close(handle);
  }
}
