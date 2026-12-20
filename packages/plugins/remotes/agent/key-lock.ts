import { dlopen, FFIType, read, type Pointer, suffix } from 'bun:ffi';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { join } from 'node:path';

/** A stable inode, never unlinked: flock excludes other commands and is released by the kernel after a crash. */
export function lockRotation(directory: string, name = 'identity.rotation.lock'): (() => void) | undefined {
  const fd = openSync(join(directory, name), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || (file.mode & 0o077) !== 0 || (process.getuid !== undefined && file.uid !== process.getuid()))
      throw new Error('The worker key lock must be a private file owned by this user.');
    const errno = process.platform === 'darwin' ? '__error' : '__errno_location';
    const library = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : `libc.${suffix}.6`, {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      [errno]: { args: [], returns: FFIType.ptr },
    });
    const errnoOf = library.symbols[errno] as () => Pointer | null;
    let held = false;
    try {
      for (let tries = 0; tries < 100; tries += 1) {
        if (library.symbols.flock(fd, 2 | 4) === 0) {
          held = true;
          break;
        }
        const at = errnoOf();
        const code = at === null ? 0 : read.i32(at, 0);
        if (code === osConstants.errno.EWOULDBLOCK) break;
        if (code !== osConstants.errno.EINTR) throw new Error('Cannot lock this machine’s key; retry the rotation.');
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
