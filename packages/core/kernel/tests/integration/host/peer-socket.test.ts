/**
 * The socket adapter's refusals a real kernel will not show: a descriptor that is not close-on-exec or would block is
 * refused (the calls are a test's own, over the real ones), and a read or a write that fails for a real reason throws
 * instead of being taken for "nothing there yet". Linux only, like the adapter.
 */
import { describe, expect, test } from 'bun:test';
import { dlopen, FFIType } from 'bun:ffi';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

  test('ROUND 4: on a real connection a silent peer and a deaf peer (a full send buffer) give "again" at once, never a wait (tried in a child that is killed after 15 s)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fy-ps-wait-'));
    try {
      const script = join(dir, 'child.ts');
      const module = new URL('../../../host/adapters/peer-socket.ts', import.meta.url).pathname;
      // The calls are synchronous: a bare call in the test runner would stop it if they ever waited, so a child tries them.
      writeFileSync(
        script,
        `import { closeConnection, listenPeerSocket, readNow, writeNow } from '${module}';
const listener = await listenPeerSocket(process.env.SOCK!);
// A peer that connects and says nothing, and never reads a byte.
const client = await Bun.connect({ unix: process.env.SOCK!, socket: { data() {}, error() {}, close() {} } });
let peer;
for (let i = 0; i < 200 && peer === undefined; i += 1) {
  peer = listener.accept();
  if (peer === undefined) await Bun.sleep(10);
}
if (peer === undefined) throw new Error('no connection');
const silent = readNow(peer.fd, new Uint8Array(16), 0);
// The deaf peer: write until the send buffer is full (finite: at most 256 MiB), which must answer 'again', not wait.
const chunk = new Uint8Array(65536);
let deaf = 'wrote';
for (let i = 0; i < 4096; i += 1) {
  if (writeNow(peer.fd, chunk, 0) === 'again') {
    deaf = 'again';
    break;
  }
}
console.log(JSON.stringify({ silent, deaf }));
closeConnection(peer.fd);
client.end();
await listener.close();
process.exit(0);
`,
      );
      const child = Bun.spawn([process.execPath, script], {
        env: { SOCK: join(dir, 's.sock') },
        stdout: 'pipe',
        stderr: 'ignore',
      });
      const killer = setTimeout(() => child.kill(9), 15000);
      const said = await new Response(child.stdout).text();
      clearTimeout(killer);
      await child.exited;
      expect(child.signalCode).toBeNull();
      expect(JSON.parse(said)).toEqual({ silent: 'again', deaf: 'again' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a read or a write that fails for a real reason throws; only "not yet" is told as such', () => {
    expect(() => readNow(-1, new Uint8Array(1), 0)).toThrow();
    expect(() => writeNow(-1, new Uint8Array(1), 0)).toThrow();
  });
});
