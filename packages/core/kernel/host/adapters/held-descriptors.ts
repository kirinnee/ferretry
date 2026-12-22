/**
 * The two descriptors a helper channel holds for docker, Linux only (nothing here loads on macOS: the helper channel
 * refuses to open there, and the C library is read on first use, never at import).
 *
 *   `holdProgram`  the bound helper program, opened ONCE and compared with the identity it had when it was bound. Docker
 *                  is given `/proc/<daemon pid>/fd/<fd>` as the helper entry's text, so the kernel starts THAT file whatever
 *                  its path, or any folder above it, was renamed to meanwhile.
 *   `sealedMemory` a memory file (`memfd`) holding exactly the given bytes, sealed against write, grow, shrink and further
 *                  sealing. The kernel refuses the write seal while ANY writable mapping of it exists, and refuses a writable
 *                  mapping after it, so nothing can change what a reader of `/proc/<daemon pid>/fd/<fd>` sees: not a
 *                  change time that does not move, and not a change that is put back.
 *
 * Both descriptors are close-on-exec (no child of the daemon inherits them), and the flag is READ BACK: one that is not set
 * refuses. A descriptor stays open until `close()`; the caller keeps it until docker has ended.
 *
 * THE PROGRAM LIES ON A DISK, so `holdProgram` is asynchronous (a file handle of `fs/promises`, closed by its own
 * `handle.close()`, never by closing its number by hand: the handle would close the number again later, perhaps on another
 * file). The memory file never waits on a disk (a few hundred bytes, sealed and read back in one piece), so `sealedMemory`
 * stays synchronous, and is declared as such in the synchronous-IO ledger.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { closeSync, constants, fstatSync, readSync, writeSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { LIBC } from './pinned/directory-syscalls.ts';

/** One open descriptor: its number, and the one way to end it. */
export interface HeldDescriptor {
  readonly fd: number;
  /** Ends the descriptor, once: a second call is the same outcome. A failure is told, and the descriptor is gone anyway. */
  close(): Promise<void>;
}

const O_CLOEXEC = 0o2000000;
const FD_CLOEXEC = 1;
const F_GETFD = 1;
const F_ADD_SEALS = 1033;
const F_GET_SEALS = 1034;
const MFD_CLOEXEC = 1;
const MFD_ALLOW_SEALING = 2;
/** F_SEAL_SEAL | F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_WRITE. */
const ALL_SEALS = 1 | 2 | 4 | 8;

/** The two C calls these descriptors need; a test hands over its own to reach the failures a real kernel will not show. */
interface HeldCalls {
  memfd_create(name: Uint8Array, flags: number): number;
  fcntl(fd: number, command: number, argument: number): number;
}

let loaded: HeldCalls | undefined;
const calls = (): HeldCalls => {
  if (loaded !== undefined) return loaded;
  const { symbols } = dlopen(LIBC, {
    memfd_create: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  });
  loaded = {
    memfd_create: (name, flags) => symbols.memfd_create(ptr(name), flags),
    fcntl: (fd, command, argument) => symbols.fcntl(fd, command, argument),
  };
  return loaded;
};

/** A memory file's end: the number is ours alone (no file handle owns it), so it is closed by number, once. */
const memoryCloser = (fd: number): (() => Promise<void>) => {
  let ended: Promise<void> | undefined;
  return () =>
    (ended ??= (async () => {
      try {
        closeSync(fd);
      } catch {
        // A descriptor that is already gone is what was wanted.
      }
    })());
};

/** Reads close-on-exec back from the kernel; a descriptor a child could inherit is refused (the caller closes it). */
function requireCloseOnExec(sys: HeldCalls, fd: number, what: string): void {
  const flags = sys.fcntl(fd, F_GETFD, 0);
  if (flags < 0 || (flags & FD_CLOEXEC) === 0)
    throw new Error(`the helper channel could not make the ${what} close-on-exec`);
}

/** Opens `path` read-only, never through a link, and refuses unless it is the file with `identity`. */
export async function holdProgram(
  path: string,
  identity: { readonly device: bigint; readonly inode: bigint },
  sys: HeldCalls = calls(),
): Promise<HeldDescriptor> {
  // O_NONBLOCK: a name that became a named pipe opens at once (and `isFile()` below refuses it), instead of stopping the daemon until a writer comes.
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_CLOEXEC);
  try {
    const file = await handle.stat({ bigint: true });
    if (!file.isFile() || file.dev !== identity.device || file.ino !== identity.inode)
      throw new Error('the helper program is not the file that was bound');
    requireCloseOnExec(sys, handle.fd, 'helper program');
  } catch (error) {
    // The handle closes its own number, here and nowhere else.
    await handle.close().catch(() => undefined);
    throw error;
  }
  return { fd: handle.fd, close: handleCloser(handle) };
}

/** A file handle's end: once, by the handle itself, so its number is never closed twice. */
function handleCloser(handle: FileHandle): () => Promise<void> {
  let ended: Promise<void> | undefined;
  return () => (ended ??= handle.close());
}

/** A memory file with exactly `bytes`, sealed against write, grow, shrink and sealing, the seals read back. */
export function sealedMemory(bytes: Uint8Array, sys: HeldCalls = calls()): HeldDescriptor {
  const fd = sys.memfd_create(Buffer.from('ferretry-sealed\0'), MFD_CLOEXEC | MFD_ALLOW_SEALING);
  if (fd < 0) throw new Error('the helper channel could not make a sealed copy of a file');
  const refuse = (sentence: string): never => {
    closeSync(fd);
    throw new Error(`the helper channel could not make a sealed copy of a file: ${sentence}`);
  };
  let written = 0;
  while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written, written);
  if (sys.fcntl(fd, F_ADD_SEALS, ALL_SEALS) !== 0) refuse('the seals were refused');
  const seals = sys.fcntl(fd, F_GET_SEALS, 0);
  if (seals < 0 || (seals & ALL_SEALS) !== ALL_SEALS) refuse('a seal is missing');
  try {
    requireCloseOnExec(sys, fd, 'sealed copy');
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  const back = Buffer.alloc(bytes.length);
  let read = 0;
  while (read < bytes.length) {
    const count = readSync(fd, back, read, bytes.length - read, read);
    if (count === 0) break;
    read += count;
  }
  if (fstatSync(fd).size !== bytes.length || read !== bytes.length || Buffer.compare(back, bytes) !== 0)
    refuse('it does not hold the bytes it was given');
  return { fd, close: memoryCloser(fd) };
}
