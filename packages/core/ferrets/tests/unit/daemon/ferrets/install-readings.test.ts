import { describe, expect, test } from 'bun:test';
import type { Harness } from '../../../../contract/index.ts';
import {
  INSTALL_DEADLINE_MS,
  INSTALL_FOUND_TTL_MS,
  INSTALL_MISSING_TTL_MS,
  InstallReadings,
} from '../../../../daemon/lib/ferrets/install-readings.ts';

type Discovery = Awaited<ReturnType<Harness['discover']>>;
type Timer = { readonly at: number; readonly fire: () => void; cancelled: boolean };

/** A clock the test moves by hand, and a harness whose discover() the test settles by hand. */
function fixture(keys: readonly string[] = ['claude-code', 'codex']) {
  let now = 0;
  const timers: Timer[] = [];
  const calls: string[] = [];
  const settle = new Map<string, (found: Discovery) => void>();
  const fail = new Map<string, (error: unknown) => void>();
  const readings = new InstallReadings({
    keys: () => keys,
    harness: key => ({
      discover: () => {
        calls.push(key);
        return new Promise<Discovery>((resolve, reject) => {
          settle.set(key, resolve);
          fail.set(key, reject);
        });
      },
    }),
    now: () => now,
    after: (ms, fire) => {
      const timer: Timer = { at: now + ms, fire, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return {
    readings,
    calls,
    flush,
    settler: (key: string) => settle.get(key),
    settle: async (key: string, found: Discovery) => {
      settle.get(key)?.(found);
      await flush();
    },
    reject: async (key: string, error: unknown) => {
      fail.get(key)?.(error);
      await flush();
    },
    advance: async (ms: number) => {
      now += ms;
      for (const timer of timers) if (!timer.cancelled && timer.at <= now) timer.fire();
      await flush();
    },
  };
}

const FOUND: Discovery = { found: true, binary: '/home/someone/bin/claude', version: '2.1.0' };

describe('the install readings', () => {
  test('a first read answers at once with no reading and starts exactly one discover()', async () => {
    const f = fixture();
    expect(f.readings.read('claude-code')).toBeUndefined();
    expect(f.readings.read('claude-code')).toBeUndefined();
    await f.flush();
    expect(f.calls).toEqual(['claude-code']);
  });

  test('a finished discover() is the next reading: installed with its version, and the binary path never leaves', async () => {
    const f = fixture();
    f.readings.read('claude-code');
    await f.flush();
    await f.settle('claude-code', FOUND);
    expect(f.readings.read('claude-code')).toEqual({ found: true, version: '2.1.0' });
    expect(JSON.stringify(f.readings.read('claude-code'))).not.toContain('/home/');
  });

  test('a version longer than the app accepts is cut to 64 characters at the daemon', async () => {
    const f = fixture();
    f.readings.read('claude-code');
    await f.flush();
    await f.settle('claude-code', { found: true, binary: '/x/claude', version: '9.9.9-nightly+'.padEnd(100, 'x') });
    const reading = f.readings.read('claude-code');
    expect(reading).toEqual({ found: true, version: '9.9.9-nightly+'.padEnd(64, 'x') });
  });

  test("not installed carries the harness's own reason", async () => {
    const f = fixture();
    f.readings.read('codex');
    await f.flush();
    await f.settle('codex', { found: false, reason: 'codex was not found on this machine' });
    expect(f.readings.read('codex')).toEqual({ found: false, reason: 'codex was not found on this machine' });
  });

  test('every key is read on its own', async () => {
    const f = fixture();
    f.readings.read('claude-code');
    f.readings.read('codex');
    await f.flush();
    await f.settle('codex', { found: false, reason: 'no' });
    expect(f.readings.read('claude-code')).toBeUndefined();
    expect(f.readings.read('codex')).toEqual({ found: false, reason: 'no' });
  });

  test('a discover() that never answers is cut at the deadline and read as not installed; the read itself never waited', async () => {
    const f = fixture();
    expect(f.readings.read('claude-code')).toBeUndefined();
    await f.flush();
    await f.advance(INSTALL_DEADLINE_MS - 1);
    expect(f.readings.read('claude-code')).toBeUndefined();
    await f.advance(1);
    const reading = f.readings.read('claude-code');
    expect(reading?.found).toBe(false);
    expect(reading).toMatchObject({ reason: expect.stringContaining('did not answer') });
  });

  test('a discover() that throws is read as not installed, never as an error', async () => {
    const f = fixture();
    f.readings.read('codex');
    await f.flush();
    await f.reject('codex', new Error('spawn blew up at /secret/path'));
    const reading = f.readings.read('codex');
    expect(reading?.found).toBe(false);
    expect(JSON.stringify(reading)).not.toContain('/secret/path');
  });

  test('a late answer after the deadline does not overwrite the verdict, and a second discover() is not started while one is running', async () => {
    const f = fixture();
    f.readings.read('codex');
    await f.flush();
    await f.advance(INSTALL_DEADLINE_MS);
    await f.settle('codex', FOUND);
    expect(f.readings.read('codex')?.found).toBe(false);
    expect(f.calls).toEqual(['codex']);
  });

  test('the reading is served from memory until it is stale, then ONE background refresh starts and the old reading still answers', async () => {
    const f = fixture();
    f.readings.read('claude-code');
    await f.flush();
    await f.settle('claude-code', FOUND);
    await f.advance(INSTALL_FOUND_TTL_MS - 1);
    expect(f.readings.read('claude-code')).toEqual({ found: true, version: '2.1.0' });
    await f.flush();
    expect(f.calls).toEqual(['claude-code']);
    await f.advance(1);
    expect(f.readings.read('claude-code')).toEqual({ found: true, version: '2.1.0' });
    expect(f.readings.read('claude-code')).toEqual({ found: true, version: '2.1.0' });
    await f.flush();
    expect(f.calls).toEqual(['claude-code', 'claude-code']);
    await f.settle('claude-code', { ...FOUND, version: '2.2.0' });
    expect(f.readings.read('claude-code')).toEqual({ found: true, version: '2.2.0' });
  });

  test('a reread after an install is seen by the very next read, and an older look that ends later does not undo it', async () => {
    const f = fixture();
    f.readings.read('codex');
    await f.flush();
    await f.settle('codex', { found: false, reason: 'no' });
    await f.advance(INSTALL_MISSING_TTL_MS);
    // A stale look starts before the install ends, and says "missing" only after it.
    f.readings.read('codex');
    await f.flush();
    const older = f.settler('codex');
    const reread = f.readings.reread('codex');
    await f.flush();
    await f.settle('codex', FOUND);
    await reread;
    older?.({ found: false, reason: 'no' });
    await f.flush();
    expect(f.readings.read('codex')).toEqual({ found: true, version: FOUND.version });
  });

  test('a reread of a tool nobody installed a harness for does nothing', async () => {
    const f = fixture();
    await f.readings.reread('unknown');
    expect(f.calls).toEqual([]);
  });

  test('a missing tool is looked for again sooner than an installed one, so an install shows up', async () => {
    expect(INSTALL_MISSING_TTL_MS).toBeLessThan(INSTALL_FOUND_TTL_MS);
    const f = fixture();
    f.readings.read('codex');
    await f.flush();
    await f.settle('codex', { found: false, reason: 'not here' });
    await f.advance(INSTALL_MISSING_TTL_MS);
    f.readings.read('codex');
    await f.flush();
    expect(f.calls).toEqual(['codex', 'codex']);
    await f.settle('codex', { found: true, binary: '/b', version: '1.0.0' });
    expect(f.readings.read('codex')).toEqual({ found: true, version: '1.0.0' });
  });

  test('a key nobody provides has no reading and starts nothing', async () => {
    const f = fixture(['codex']);
    expect(f.readings.read('ghost')).toBeUndefined();
    await f.flush();
    expect(f.calls).toEqual([]);
  });
});
