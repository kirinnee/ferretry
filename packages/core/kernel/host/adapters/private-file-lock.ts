import { dlopen, FFIType, read, type Pointer, suffix } from 'bun:ffi';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { join } from 'node:path';

/** The native boundary, injectable so interrupted/failed syscalls are exercised without racing a real signal. */
interface FileLockSyscalls {
  lock(fd: number): number;
  errno(): number;
  close(): void;
}

function nativeFileLock(): FileLockSyscalls {
  const errno = process.platform === 'darwin' ? '__error' : '__errno_location';
  const library = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : `libc.${suffix}.6`, {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    [errno]: { args: [], returns: FFIType.ptr },
  });
  const errnoOf = library.symbols[errno] as () => Pointer | null;
  return {
    lock: fd => library.symbols.flock(fd, 2 | 4),
    errno: () => {
      const at = errnoOf();
      return at === null ? 0 : read.i32(at, 0);
    },
    close: () => library.close(),
  };
}

/** A private stable inode, never unlinked. flock excludes other attempts and the kernel releases it after a crash. */
export function lockPrivateFile(
  directory: string,
  name = 'identity.rotation.lock',
  purpose = 'worker key',
  native: () => FileLockSyscalls = nativeFileLock,
): (() => void) | undefined {
  const fd = openSync(join(directory, name), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || (file.mode & 0o077) !== 0 || (process.getuid !== undefined && file.uid !== process.getuid()))
      throw new Error(`The ${purpose} lock must be a private file owned by this user.`);
    const library = native();
    let held = false;
    try {
      for (let tries = 0; tries < 100; tries += 1) {
        if (library.lock(fd) === 0) {
          held = true;
          break;
        }
        const code = library.errno();
        if (code === osConstants.errno.EWOULDBLOCK) break;
        if (code !== osConstants.errno.EINTR)
          throw new Error(`Cannot acquire the ${purpose} lock; retry when this machine can lock files.`);
      }
    } finally {
      library.close();
    }
    if (held) return () => closeSync(fd);
    closeSync(fd);
    return undefined;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
