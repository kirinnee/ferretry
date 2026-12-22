/**
 * The socket adapter's refusals a real kernel will not show: a descriptor that is not close-on-exec or would block is
 * refused (the calls are a test's own, over the real ones), and a read or a write that fails for a real reason throws
 * instead of being taken for "nothing there yet". Linux only, like the adapter.
 */
import { describe, expect, test } from 'bun:test';
import { dlopen, FFIType } from 'bun:ffi';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIBC } from '../../../host/adapters/pinned/directory-syscalls.ts';
import { listenPeerSocket, readNow, writeNow } from '../../../host/adapters/peer-socket.ts';

const F_GETFD = 1;
const F_GETFL = 3;

describe.skipIf(process.platform !== 'linux')('Linux', () => {
  const real = dlopen(LIBC, {
    socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    bind: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    listen: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    accept: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    close: { args: [FFIType.i32], returns: FFIType.i32 },
  }).symbols;
  /** The real calls, except that `fcntl` answers as the test says for one command. */
  const lying = (command: number, answer: number): Parameters<typeof listenPeerSocket>[1] =>
    ({
      socket: real.socket,
      bind: real.bind,
      listen: real.listen,
      accept: real.accept,
      getsockopt: real.getsockopt,
      close: real.close,
      fcntl: (fd: number, asked: number, argument: number): number =>
        asked === command ? answer : real.fcntl(fd, asked, argument),
    }) as unknown as Parameters<typeof listenPeerSocket>[1];

  test('a socket that is not close-on-exec, or that would block, is refused and leaves no file behind', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fy-ps-'));
    try {
      const path = join(dir, 's.sock');
      await expect(listenPeerSocket(path, lying(F_GETFD, 0))).rejects.toThrow(/not close-on-exec/u);
      await expect(listenPeerSocket(path, lying(F_GETFL, 0))).rejects.toThrow(/would block/u);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a read or a write that fails for a real reason throws; only "not yet" is told as such', () => {
    expect(() => readNow(-1, new Uint8Array(1), 0)).toThrow();
    expect(() => writeNow(-1, new Uint8Array(1), 0)).toThrow();
  });
});
