/**
 * A listening Unix socket whose peers the KERNEL names (Linux only). Bun's own `Bun.listen({ unix })` hands a handler no
 * descriptor, so `SO_PEERCRED` cannot be read; this opens the socket through `bun:ffi` instead (the precedent is
 * `pinned/descriptor-calls.ts`). macOS has no code here: the helper channel refuses to open there (`linux_only`), so no
 * unproved `LOCAL_PEERPID`, `xucred` or `fcntl` call on a Mac ships.
 *
 * The listener AND every accepted connection are non-blocking and close-on-exec, and each flag is READ BACK after it is
 * set: a call that reports success but left a descriptor blocking would stop the daemon's main thread inside `accept`, so
 * a flag that is not set refuses. Nothing here waits: `accept()` answers `undefined` when nobody is there, and reads and
 * writes answer `again` when the kernel would block. The caller polls, under its own time limits.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { chmod, rm } from 'node:fs/promises';
import { readSync, writeSync } from 'node:fs';
import { LIBC } from './pinned/directory-syscalls.ts';

const libc = dlopen(LIBC, {
  socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  bind: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  listen: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  accept: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
}).symbols;

/** The C calls the socket needs: the real ones, or a test's own to reach the failures a real kernel will not show. */
type Libc = typeof libc;

const AF_UNIX = 1;
const SOCK_STREAM = 1;
const F_GETFD = 1;
const F_SETFD = 2;
const F_GETFL = 3;
const F_SETFL = 4;
const FD_CLOEXEC = 1;
const O_NONBLOCK = 0x800;
const SOL_SOCKET = 1;
const SO_PEERCRED = 17;

/** `sun_path` is 108 bytes on Linux; a limit under it keeps room for the NUL. */
const MAX_SOCKET_PATH_BYTES = 103;

/** The one failure sentence every refused call shares; the call's name is the only variable part. */
function check(sys: Libc, result: number, what: string, closing?: number): number {
  if (result < 0) {
    if (closing !== undefined) sys.close(closing);
    throw new Error(`the helper socket could not ${what}`);
  }
  return result;
}

/** Sets non-blocking and close-on-exec on `fd`, then reads both back; a flag that is not set throws (and closes `fd`). */
function mark(sys: Libc, fd: number, closing?: number): void {
  check(sys, sys.fcntl(fd, F_SETFD, FD_CLOEXEC), 'close on exec', closing);
  check(
    sys,
    sys.fcntl(fd, F_SETFL, check(sys, sys.fcntl(fd, F_GETFL, 0), 'read flags', closing) | O_NONBLOCK),
    'not block',
    closing,
  );
  if ((check(sys, sys.fcntl(fd, F_GETFD, 0), 'read flags', closing) & FD_CLOEXEC) === 0) {
    if (closing !== undefined) sys.close(closing);
    throw new Error('the helper socket is not close-on-exec');
  }
  if ((check(sys, sys.fcntl(fd, F_GETFL, 0), 'read flags', closing) & O_NONBLOCK) === 0) {
    if (closing !== undefined) sys.close(closing);
    throw new Error('the helper socket would block');
  }
}

/** A peer, as the kernel names it. The descriptor is the connection itself: read and write it, then close it. */
export interface PeerConnection {
  readonly fd: number;
  readonly pid: number;
  readonly uid: number;
}

export interface PeerListener {
  /** The next waiting connection, or `undefined` when none is. Never blocks. */
  accept(): PeerConnection | undefined;
  /** Stops listening and removes the socket file, if this listener made it. Idempotent. */
  close(): Promise<void>;
}

/** `struct ucred { pid, uid, gid }`, as the kernel fills it for the peer at connect time. */
const credentials = (sys: Libc, fd: number): { pid: number; uid: number } => {
  const answer = new Int32Array(3);
  const length = new Uint32Array([answer.byteLength]);
  check(sys, sys.getsockopt(fd, SOL_SOCKET, SO_PEERCRED, ptr(answer), ptr(length)), 'read the peer', fd);
  return { pid: answer[0] as number, uid: answer[1] as number };
};

/** Opens and listens at `path` (a fresh name in a private folder) and makes the file `0600`. */
export async function listenPeerSocket(path: string, sys: Libc = libc): Promise<PeerListener> {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES)
    throw new Error(
      `the helper socket path is longer than ${MAX_SOCKET_PATH_BYTES} bytes, so no socket can be made there`,
    );
  const fd = check(sys, sys.socket(AF_UNIX, SOCK_STREAM, 0), 'open');
  let open = true;
  // Only a file THIS listener made is ever removed: a failed bind leaves whatever was at the name.
  let made = false;
  const release = async (): Promise<void> => {
    if (!open) return;
    open = false;
    sys.close(fd);
    if (made) await rm(path, { force: true });
  };
  try {
    mark(sys, fd);
    // sockaddr_un: a two-byte family, then the path.
    const address = Buffer.alloc(110);
    address.set([AF_UNIX, 0]);
    address.write(path, 2);
    check(sys, sys.bind(fd, ptr(address), address.length), 'bind');
    made = true;
    await chmod(path, 0o600);
    check(sys, sys.listen(fd, 8), 'listen');
  } catch (error) {
    await release();
    throw error;
  }
  return {
    accept: () => {
      if (!open) return undefined;
      const connection = sys.accept(fd, null, null);
      if (connection < 0) return undefined;
      mark(sys, connection, connection);
      return { fd: connection, ...credentials(sys, connection) };
    },
    close: release,
  };
}

/** Closes a connection. The caller closes each descriptor once. */
export const closeConnection = (fd: number): void => {
  libc.close(fd);
};

const WOULD_BLOCK = new Set(['EAGAIN', 'EWOULDBLOCK']);
const wouldBlock = (error: unknown): boolean => WOULD_BLOCK.has((error as { code?: string } | null)?.code ?? '');

/** Reads into `target` at `offset`: the byte count, `0` when the peer ended, or `again` when nothing is there yet. Throws on a real error. */
export function readNow(fd: number, target: Uint8Array, offset: number): number | 'again' {
  try {
    return readSync(fd, target, offset, target.length - offset, null);
  } catch (error) {
    if (wouldBlock(error)) return 'again';
    throw error;
  }
}

/** Writes `bytes` from `offset`: the byte count, or `again` when the kernel would block. Throws on a real error. */
export function writeNow(fd: number, bytes: Uint8Array, offset: number): number | 'again' {
  try {
    return writeSync(fd, bytes, offset, bytes.length - offset, null);
  } catch (error) {
    if (wouldBlock(error)) return 'again';
    throw error;
  }
}
