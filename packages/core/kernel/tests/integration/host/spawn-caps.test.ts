import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { bunSpawn, DEFAULT_SPAWN_LIMITS } from '../../../host/adapters/process.ts';

const base = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
const spawn = bunSpawn(base);
const MIB = 1024 * 1024;
/** Writes 10 MiB (or forever) to stdout. */
const FLOOD = 'head -c 10485760 /dev/zero';
const ENDLESS = 'while :; do printf "%4096s" x; done';

describe('kernel.spawn run has a byte cap and a deadline (CORE-1)', () => {
  test('the host default is 60 s and 1 MiB', () => {
    expect(DEFAULT_SPAWN_LIMITS.timeout).toBe(milliseconds(60_000));
    expect(DEFAULT_SPAWN_LIMITS.maxBytes).toBe(MIB);
  });

  test('a child writing 10 MiB is an error at 1 MiB and is killed at once', async () => {
    const failure = await spawn.run('sh', ['-c', `${ENDLESS}`], { timeout: milliseconds(20_000) }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    // the sentence names the command, the limit hit and how to raise it
    expect(failure?.message).toContain('sh wrote more than 1048576 bytes');
    expect(failure?.message).toContain('maxBytes');
    expect(failure?.message).toContain('allowTruncated');
    const ten = await spawn.run('sh', ['-c', FLOOD]).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(ten?.message).toContain('wrote more than');
  });

  test('exactly the cap is not a cut', async () => {
    const result = await spawn.run('sh', ['-c', 'head -c 1048576 /dev/zero']);
    expect(result.stdout.length).toBe(MIB);
    expect(result.truncated).toBeUndefined();
  });

  test('with allowTruncated the answer is 1 MiB and says it was cut', async () => {
    const result = await spawn.run('sh', ['-c', ENDLESS], { allowTruncated: true, timeout: milliseconds(20_000) });
    expect(result.stdout.length).toBe(MIB);
    expect(result.truncated).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBe('SIGKILL');
  });

  test('a caller-named maxBytes wins over the default, on stderr too', async () => {
    const small = await spawn.run('sh', ['-c', 'printf abcdef'], { maxBytes: 3, allowTruncated: true });
    expect(small.stdout).toBe('abc');
    expect(small.truncated).toBe(true);
    const noisy = await spawn.run('sh', ['-c', 'printf abcdef >&2'], { maxBytes: 3 }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(noisy).toBeInstanceOf(Error);
  });

  test('a child that names no timeout is killed at the host default', async () => {
    const quick = bunSpawn(base, undefined, {}, {}, {}, { timeout: milliseconds(200), maxBytes: MIB });
    const result = await quick.run('sleep', ['999']);
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBe('SIGTERM');
  });

  test('a grandchild holding the pipe cannot hang the caller past the deadline', async () => {
    const quick = bunSpawn(base, undefined, {}, {}, {}, { timeout: milliseconds(200), maxBytes: MIB });
    await quick.run('sh', ['-c', 'sleep 30 & wait']);
  });

  test('runBytes also gets the default deadline', async () => {
    const quick = bunSpawn(base, undefined, {}, {}, {}, { timeout: milliseconds(200), maxBytes: MIB });
    const slow = await quick.runBytes('sleep', ['999']);
    expect(slow.timedOut).toBe(true);
  });

  describe('a kill takes the whole process group', () => {
    const gone = async (pid: number): Promise<boolean> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          process.kill(pid, 0);
        } catch {
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return false;
    };
    const grandchildOf = (stdout: string): number => Number(stdout.split('\n')[0]);

    test('the byte cap kills a sleeping grandchild too', async () => {
      const result = await spawn.run('sh', ['-c', `sleep 300 & echo $!; ${ENDLESS}`], {
        allowTruncated: true,
        timeout: milliseconds(20_000),
      });
      const pid = grandchildOf(result.stdout);
      expect(Number.isInteger(pid)).toBe(true);
      expect(await gone(pid)).toBe(true);
    });

    test('the deadline kills a sleeping grandchild too', async () => {
      const result = await spawn.run('sh', ['-c', 'sleep 300 & echo $!; wait'], { timeout: milliseconds(300) });
      expect(result.exitCode).toBeNull();
      const pid = grandchildOf(result.stdout);
      expect(Number.isInteger(pid)).toBe(true);
      expect(await gone(pid)).toBe(true);
    });

    test('a child that ignores SIGTERM is SIGKILLed after a moment, grandchild included', async () => {
      const result = await spawn.run('sh', ['-c', "trap '' TERM; sleep 300 & echo $!; wait"], {
        timeout: milliseconds(300),
      });
      expect(result.exitCode).toBeNull();
      expect(await gone(grandchildOf(result.stdout))).toBe(true);
    });

    test('runBytes kills the group at its deadline', async () => {
      const result = await spawn.runBytes('sh', ['-c', 'sleep 300 & echo $!; wait'], { timeout: milliseconds(300) });
      expect(result.timedOut).toBe(true);
      expect(await gone(grandchildOf(new TextDecoder().decode(result.stdout)))).toBe(true);
    });
  });
});
