/**
 * The process facts a helper connection is judged on, read from the REAL `/proc` (Linux only: the helper channel refuses to
 * open anywhere else) and from a fixture tree for the failures a real process cannot be made to show.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostProcessFacts } from '../../../host/adapters/process-facts.ts';

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-pf-'));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(process.platform !== 'linux')('Linux: /proc', () => {
  const facts = hostProcessFacts();
  /**
   * A freshly spawned child's /proc is its PARENT's until the child has exec'd (between fork and exec its arguments and
   * environment are the test runner's own), so read it again until the child's own program shows. The 5 s default of
   * Bun bounds the wait.
   */
  const readOnceExecuted = async (pid: number, program: string) => {
    for (let at = 0; at < 200; at += 1) {
      const read = await facts.read(pid);
      if (read?.arguments[0] === program) return read;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return facts.read(pid);
  };

  test('this process: its parent, a start time, the file it runs, its arguments and its environment', async () => {
    const own = await facts.read(process.pid);
    expect(own?.pid).toBe(process.pid);
    expect(own?.parent).toBe(process.ppid);
    expect(Number.isSafeInteger(own?.startedAt)).toBe(true);
    const file = statSync(process.execPath, { bigint: true });
    expect(own?.executable).toEqual({ dev: file.dev, ino: file.ino });
    expect(own?.arguments.length).toBeGreaterThan(0);
    expect(own?.environment.some(entry => entry.startsWith('PATH='))).toBe(true);
  });

  test('a child’s argument list and environment are exactly what it was started with, values included', async () => {
    const child = Bun.spawn(['/bin/sh', '-c', 'sleep 5', 'first', 'second'], {
      env: { PATH: '/usr/bin', BUN_OPTIONS: '', ONE: 'a=b' },
    });
    try {
      const read = await readOnceExecuted(child.pid, '/bin/sh');
      expect(read?.arguments).toEqual(['/bin/sh', '-c', 'sleep 5', 'first', 'second']);
      expect([...(read?.environment ?? [])].sort()).toEqual(['BUN_OPTIONS=', 'ONE=a=b', 'PATH=/usr/bin']);
    } finally {
      child.kill();
    }
  });

  test('a child started with no environment has an empty one (the judge refuses it)', async () => {
    const child = Bun.spawn(['/bin/sleep', '5'], { env: {} });
    try {
      expect((await readOnceExecuted(child.pid, '/bin/sleep'))?.environment).toEqual([]);
    } finally {
      child.kill();
    }
  });

  test('a pid that is gone, or not a pid, is unknown', async () => {
    const gone = Bun.spawn(['/bin/true']);
    await gone.exited;
    expect(await facts.read(gone.pid)).toBeUndefined();
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(await facts.read(pid)).toBeUndefined();
  });
});

describe('a fixture /proc tree', () => {
  const tree = (files: Record<string, string | undefined>): ReturnType<typeof hostProcessFacts> => {
    const root = mkdtempSync(join(work, 'proc-'));
    mkdirSync(join(root, '7'));
    for (const [name, text] of Object.entries(files))
      if (text !== undefined) writeFileSync(join(root, '7', name), text);
    symlinkSync(process.execPath, join(root, '7', 'exe'));
    return hostProcessFacts({ procRoot: root });
  };
  const stat = '7 (x) S 4242 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1005 0';

  test('stat, cmdline and environ are all read; a missing one makes everything unknown', async () => {
    const whole = await tree({ stat, cmdline: 'a\0b\0', environ: 'X=1\0Y=2\0' }).read(7);
    expect(whole?.parent).toBe(4242);
    expect(whole?.startedAt).toBe(1005);
    expect(whole?.arguments).toEqual(['a', 'b']);
    expect(whole?.environment).toEqual(['X=1', 'Y=2']);
    expect(await tree({ stat, cmdline: 'a\0' }).read(7)).toBeUndefined();
    expect(await tree({ stat, environ: 'X=1\0' }).read(7)).toBeUndefined();
    expect(await tree({ cmdline: 'a\0', environ: 'X=1\0' }).read(7)).toBeUndefined();
    expect(await tree({ stat: 'garbage', cmdline: 'a\0', environ: 'X=1\0' }).read(7)).toBeUndefined();
  });

  test('the stages read only what they are asked for: stat alone needs no cmdline or environ, the file stage no more than the file', async () => {
    const onlyStat = await tree({ stat }).read(7, 'stat');
    expect(onlyStat).toEqual({
      pid: 7,
      parent: 4242,
      startedAt: 1005,
      depth: 'stat',
      executable: undefined,
      arguments: [],
      environment: [],
    });
    const withFile = await tree({ stat }).read(7, 'executable');
    expect(withFile?.depth).toBe('executable');
    expect(withFile?.executable).toBeDefined();
    expect(withFile?.arguments).toEqual([]);
    expect((await tree({ stat, cmdline: 'a\0', environ: 'X=1\0' }).read(7, 'full'))?.depth).toBe('full');
    expect(await tree({ stat }).read(7, 'full')).toBeUndefined();
  });

  test('a file that cannot be read as a file makes everything unknown, and an unreadable exe is an unknown file, not a refusal to read', async () => {
    const root = mkdtempSync(join(work, 'proc-'));
    mkdirSync(join(root, '7'));
    writeFileSync(join(root, '7', 'stat'), stat);
    // No `exe` link at all: the file it runs is unknown, and the facts still come back for the judge to refuse.
    expect((await hostProcessFacts({ procRoot: root }).read(7, 'executable'))?.executable).toBeUndefined();
    // `cmdline` is a folder: opening it works and reading it fails, which is unknown, never a throw.
    mkdirSync(join(root, '7', 'cmdline'));
    writeFileSync(join(root, '7', 'environ'), 'X=1\0');
    expect(await hostProcessFacts({ procRoot: root }).read(7, 'full')).toBeUndefined();
  });

  test('an environment larger than 1 MiB is unknown, never read whole', async () => {
    const huge = `X=${'a'.repeat(1_048_600)}\0`;
    expect(await tree({ stat, cmdline: 'a\0', environ: huge }).read(7)).toBeUndefined();
  });
});
