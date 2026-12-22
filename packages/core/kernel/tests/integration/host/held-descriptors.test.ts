/**
 * The two descriptors a helper channel holds for docker (Linux): the bound program, and a memory file sealed against write,
 * grow, shrink and sealing. The failures a real kernel will not show (a call that fails, a seal that is missing, a
 * descriptor a child could inherit, a copy that does not hold the bytes) are reached through the calls a test hands over.
 */
import { describe, expect, test } from 'bun:test';
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdProgram, sealedMemory } from '../../../host/adapters/held-descriptors.ts';

type Calls = NonNullable<Parameters<typeof sealedMemory>[1]>;
const F_GETFD = 1;
const F_ADD_SEALS = 1033;
const F_GET_SEALS = 1034;

/** Calls that behave like a healthy kernel over an ordinary file, except where the test says otherwise. */
const calls = (change: Partial<Calls> = {}): Calls => ({
  memfd_create: () => openSync('/dev/null', constants.O_RDWR),
  fcntl: (_fd, command) => (command === F_GETFD ? 1 : command === F_GET_SEALS ? 15 : 0),
  ...change,
});

describe.skipIf(process.platform !== 'linux')('Linux', () => {
  const program = realpathSync(process.execPath);
  const file = statSync(program, { bigint: true });
  const identity = { device: file.dev, inode: file.ino };

  test('holdProgram: the bound file, read-only, close-on-exec, held until closed (and closing twice is harmless)', async () => {
    const held = await holdProgram(program, identity);
    const flags = /flags:\s*(\d+)/u.exec(readFileSync(`/proc/self/fdinfo/${held.fd}`, 'utf8'))?.[1] ?? '0';
    expect(parseInt(flags, 8) & 0o2000000).not.toBe(0);
    expect(parseInt(flags, 8) & 0o3).toBe(0);
    const route = statSync(`/proc/self/fd/${held.fd}`, { bigint: true });
    expect([route.dev, route.ino]).toEqual([file.dev, file.ino]);
    // Ended by its own file handle, once: the second call is the same outcome, and the number is not closed twice.
    await held.close();
    await held.close();
    expect(() => fstatSync(held.fd)).toThrow();
  });

  test('holdProgram: another file, a folder, a missing path and a link all refuse, and leave nothing open', async () => {
    await expect(holdProgram(program, { device: identity.device, inode: identity.inode + 1n })).rejects.toThrow(
      /not the file/u,
    );
    await expect(holdProgram('/', identity)).rejects.toThrow(/not the file/u);
    await expect(holdProgram('/nonexistent/helper', identity)).rejects.toThrow();
    await expect(holdProgram('/proc/self/exe', identity)).rejects.toThrow();
  });

  test('ROUND 3: a name that became a named pipe is refused at once, never waited for (tried in a child that is killed after 3 s)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fy-hd-'));
    try {
      const fifo = join(dir, 'pipe');
      expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
      const script = join(dir, 'child.ts');
      const module = new URL('../../../host/adapters/held-descriptors.ts', import.meta.url).pathname;
      // The child tries, and says what happened: a test that opened a named pipe by hand could be stopped by it, so it is never tried here.
      writeFileSync(
        script,
        `import { holdProgram } from '${module}';
try {
  await holdProgram(process.env.FIFO!, { device: 0n, inode: 0n });
  console.log('opened');
} catch (error) {
  console.log((error as Error).message);
}
`,
      );
      const child = Bun.spawn([process.execPath, script], { env: { FIFO: fifo }, stdout: 'pipe', stderr: 'ignore' });
      const killer = setTimeout(() => child.kill(9), 3000);
      const said = await new Response(child.stdout).text();
      clearTimeout(killer);
      await child.exited;
      expect(child.signalCode).toBeNull();
      expect(said).toMatch(/not the file/u);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('holdProgram: a descriptor a child could inherit is refused and closed', async () => {
    let seen = -1;
    await expect(
      holdProgram(program, identity, {
        memfd_create: () => -1,
        fcntl: fd => {
          seen = fd;
          return 0;
        },
      }),
    ).rejects.toThrow(/close-on-exec/u);
    expect(() => fstatSync(seen)).toThrow();
  });

  test('sealedMemory: exactly the bytes, never writable, never resizable, close-on-exec', async () => {
    const bytes = new TextEncoder().encode('{"credHelpers":{"x":"fy"}}');
    const memory = sealedMemory(bytes);
    try {
      const path = `/proc/self/fd/${memory.fd}`;
      expect(readFileSync(path)).toEqual(Buffer.from(bytes));
      const writer = openSync(path, constants.O_RDWR);
      try {
        expect(() => writeSync(writer, 'x', 0)).toThrow();
        expect(() => ftruncateSync(writer, 0)).toThrow();
        expect(() => ftruncateSync(writer, 1 << 20)).toThrow();
      } finally {
        closeSync(writer);
      }
      expect(readFileSync(path)).toEqual(Buffer.from(bytes));
      const flags = /flags:\s*(\d+)/u.exec(readFileSync(`/proc/self/fdinfo/${memory.fd}`, 'utf8'))?.[1] ?? '0';
      expect(parseInt(flags, 8) & 0o2000000).not.toBe(0);
    } finally {
      await memory.close();
    }
    const empty = sealedMemory(new Uint8Array(0));
    expect(readFileSync(`/proc/self/fd/${empty.fd}`).length).toBe(0);
    await empty.close();
    // A memory file's number is ours alone (no file handle owns it): one that is already gone is what close() wanted.
    const gone = sealedMemory(new Uint8Array(0));
    closeSync(gone.fd);
    await gone.close();
    await gone.close();
  });
});

describe('the failures a kernel will not show', () => {
  const bytes = new TextEncoder().encode('abc');

  test('a memory file that cannot be made refuses', () => {
    expect(() => sealedMemory(bytes, calls({ memfd_create: () => -1 }))).toThrow(/could not make a sealed copy/u);
  });

  test('seals that are refused, or that are missing when read back, refuse and leave nothing open', () => {
    let seen = -1;
    const track = (fd: number): void => {
      seen = fd;
    };
    expect(() =>
      sealedMemory(
        bytes,
        calls({
          memfd_create: () => {
            const fd = openSync('/dev/null', constants.O_RDWR);
            track(fd);
            return fd;
          },
          fcntl: (_fd, command) => (command === F_ADD_SEALS ? -1 : 0),
        }),
      ),
    ).toThrow(/seals were refused/u);
    expect(() => fstatSync(seen)).toThrow();
    expect(() => sealedMemory(bytes, calls({ fcntl: (_fd, command) => (command === F_GET_SEALS ? 7 : 0) }))).toThrow(
      /seal is missing/u,
    );
    expect(() => sealedMemory(bytes, calls({ fcntl: (_fd, command) => (command === F_GET_SEALS ? -1 : 0) }))).toThrow(
      /seal is missing/u,
    );
  });

  test('a descriptor that is not close-on-exec, or that does not hold the bytes it was given, refuses', () => {
    expect(() =>
      sealedMemory(
        bytes,
        calls({ fcntl: (_fd, command) => (command === F_GETFD ? 0 : command === F_GET_SEALS ? 15 : 0) }),
      ),
    ).toThrow(/close-on-exec/u);
    // /dev/null takes every byte and keeps none.
    expect(() => sealedMemory(bytes, calls())).toThrow(/does not hold the bytes/u);
  });
});
