/**
 * A listening Unix socket whose peers the KERNEL names. Bun's own `Bun.listen({ unix })` hands a handler no descriptor,
 * so `SO_PEERCRED` (Linux) and `LOCAL_PEERPID` / `LOCAL_PEERCRED` (macOS) cannot be read; this opens the socket through
 * `bun:ffi` instead (the precedent is `pinned/descriptor-calls.ts`, and the SSH grant agent's `LOCAL_PEERPID` read).
 *
 * One code path serves both systems: the platform difference is DATA (the address layout, the option numbers and which
 * word of the answer is the pid or the uid), so a Linux run executes every line a macOS run does. What only a Mac can
 * prove — the `libSystem` symbols and the option numbers — is the `skipIf(platform !== 'darwin')` half of the same test
 * file, run by the `kernel-darwin` step.
 *
 * The listener is non-blocking and POLLED (`accept()` answers `undefined` when nobody is waiting); an accepted
 * connection is blocking with a receive and send timeout, so a silent peer can hold one read for seconds, never for ever.
 * Every descriptor is close-on-exec: a child the daemon starts later never inherits one.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { chmod, rm } from 'node:fs/promises';
import { read, write } from 'node:fs';
import { LIBC } from './pinned/directory-syscalls.ts';

const darwin = process.platform === 'darwin';

const libc = dlopen(LIBC, {
  socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  bind: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  listen: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  accept: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  setsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
}).symbols;

const AF_UNIX = 1;
const SOCK_STREAM = 1;
const F_GETFL = 3;
const F_SETFL = 4;
const F_SETFD = 2;
const FD_CLOEXEC = 1;
const O_NONBLOCK = darwin ? 0x4 : 0x800;
const SOL_SOCKET = darwin ? 0xffff : 1;
const SO_RCVTIMEO = darwin ? 0x1006 : 20;
const SO_SNDTIMEO = darwin ? 0x1005 : 21;

/** `sun_path` is 104 bytes on macOS and 108 on Linux; one limit, with room for the NUL, keeps both honest. */
export const MAX_SOCKET_PATH_BYTES = 103;

/**
 * Which `getsockopt` answers a peer's pid and uid, and which 32-bit word of its answer holds each. macOS: `LOCAL_PEERPID`,
 * and `LOCAL_PEERCRED` (`struct xucred { version, uid, … }`, 19 words). Linux: `SO_PEERCRED` (`struct ucred { pid, uid, gid }`).
 * One line each, so a Linux run executes the line a macOS run does.
 */
const PEER_PID = darwin ? { level: 0, option: 2, words: 1, at: 0 } : { level: 1, option: 17, words: 3, at: 0 };
const PEER_UID = darwin ? { level: 0, option: 1, words: 19, at: 1 } : { level: 1, option: 17, words: 3, at: 1 };

/** The one failure sentence every refused call shares; the call's name is the only variable part. */
function check(result: number, what: string, closing?: number): number {
  if (result < 0) {
    if (closing !== undefined) libc.close(closing);
    throw new Error(`the helper socket could not ${what}`);
  }
  return result;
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
  /** Stops listening and removes the socket file. Idempotent. */
  close(): Promise<void>;
}

const asked = (fd: number, query: typeof PEER_PID, closing: number): number => {
  const answer = new Int32Array(query.words);
  const length = new Uint32Array([answer.byteLength]);
  check(libc.getsockopt(fd, query.level, query.option, ptr(answer), ptr(length)), 'read the peer', closing);
  return answer[query.at] as number;
};

const timeout = (fd: number, seconds: number, closing: number): void => {
  const value = new BigInt64Array([BigInt(seconds), 0n]);
  for (const option of [SO_RCVTIMEO, SO_SNDTIMEO])
    check(libc.setsockopt(fd, SOL_SOCKET, option, ptr(value), value.byteLength), 'bound a connection', closing);
};

/** Opens and listens at `path` (a fresh name in a private folder) and makes the file `0600`. */
export async function listenPeerSocket(path: string): Promise<PeerListener> {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES)
    throw new Error(
      `the helper socket path is longer than ${MAX_SOCKET_PATH_BYTES} bytes, so no socket can be made there`,
    );
  const fd = check(libc.socket(AF_UNIX, SOCK_STREAM, 0), 'open');
  let open = true;
  const release = async (): Promise<void> => {
    if (!open) return;
    open = false;
    libc.close(fd);
    await rm(path, { force: true });
  };
  try {
    check(libc.fcntl(fd, F_SETFD, FD_CLOEXEC), 'close on exec');
    // sockaddr_un starts with its length and family on macOS, and with a two-byte family on Linux.
    const address = Buffer.alloc(darwin ? 106 : 110);
    address.set(darwin ? [address.length, AF_UNIX] : [AF_UNIX, 0]);
    address.write(path, 2);
    check(libc.bind(fd, ptr(address), address.length), 'bind');
    await chmod(path, 0o600);
    check(libc.listen(fd, 8), 'listen');
    check(libc.fcntl(fd, F_SETFL, check(libc.fcntl(fd, F_GETFL, 0), 'read flags') | O_NONBLOCK), 'not block');
  } catch (error) {
    await release();
    throw error;
  }
  return {
    accept: () => {
      if (!open) return undefined;
      const connection = libc.accept(fd, null, null);
      if (connection < 0) return undefined;
      check(libc.fcntl(connection, F_SETFD, FD_CLOEXEC), 'close on exec', connection);
      // A connection is read blocking, bounded by the timeouts: clear what the listener passed down on macOS.
      const flags = check(libc.fcntl(connection, F_GETFL, 0), 'read flags', connection);
      check(libc.fcntl(connection, F_SETFL, flags & ~O_NONBLOCK), 'block', connection);
      timeout(connection, 2, connection);
      return {
        fd: connection,
        pid: asked(connection, PEER_PID, connection),
        uid: asked(connection, PEER_UID, connection),
      };
    },
    close: release,
  };
}

/** Closes a connection. */
export const closeConnection = (fd: number): void => {
  libc.close(fd);
};

const MAX_REQUEST_BYTES = 4096;

/** The first line a peer sends (without its newline), or `undefined` when it is silent, too long or ends first. */
export async function readLine(fd: number): Promise<string | undefined> {
  const buffer = Buffer.alloc(MAX_REQUEST_BYTES);
  let length = 0;
  while (length < buffer.length) {
    const count = await new Promise<number>(resolve =>
      read(fd, buffer, length, buffer.length - length, null, (error, bytes) => resolve(error === null ? bytes : -1)),
    );
    if (count <= 0) return undefined;
    const start = length;
    length += count;
    const newline = buffer.subarray(start, length).indexOf(0x0a);
    if (newline >= 0) return buffer.toString('utf8', 0, start + newline);
  }
  return undefined;
}

/** Writes every byte, or throws. */
export async function writeAll(fd: number, bytes: Uint8Array): Promise<void> {
  let sent = 0;
  while (sent < bytes.length) {
    const count = await new Promise<number>((resolve, reject) =>
      write(fd, bytes, sent, bytes.length - sent, null, (error, written) =>
        error === null ? resolve(written) : reject(error),
      ),
    );
    sent += count;
  }
}
