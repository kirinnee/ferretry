import { describe, expect, test } from 'bun:test';
import { harnessVersionReader } from '../../../../daemon/lib/ferrets/harness-version.ts';

const probe = (versions: string[]) => {
  let calls = 0;
  const waiting: (() => void)[] = [];
  return {
    calls: () => calls,
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
    discover: async (_key: string) => {
      calls += 1;
      const version = versions[Math.min(calls, versions.length) - 1];
      await new Promise<void>(go => waiting.push(go));
      return { found: true, version };
    },
  };
};

describe('the harness version reader', () => {
  test('concurrent readers (a list marking three ferrets at once) share ONE probe', async () => {
    const p = probe(['1.0.0']);
    const read = harnessVersionReader({ discover: p.discover, nowMs: () => 0, ttlMs: 60_000 });
    const all = Promise.all([read('claude-code'), read('claude-code'), read('claude-code')]);
    p.release();
    expect(await all).toEqual(['1.0.0', '1.0.0', '1.0.0']);
    expect(p.calls()).toBe(1);
  });

  test('inside the minute a later reader is answered from the held read; after it, the tool is asked again', async () => {
    const p = probe(['1.0.0', '1.1.0']);
    let now = 0;
    const read = harnessVersionReader({ discover: p.discover, nowMs: () => now, ttlMs: 60_000 });
    const first = read('claude-code');
    p.release();
    await first;
    now = 59_000;
    expect(await read('claude-code')).toBe('1.0.0');
    expect(p.calls()).toBe(1);
    now = 61_000;
    const later = read('claude-code');
    p.release();
    expect(await later).toBe('1.1.0');
  });

  test('a FRESH read (a launch) bypasses the held answer and replaces it, so the next comparison agrees with what the launch recorded', async () => {
    const p = probe(['1.0.0', '2.0.0']);
    const read = harnessVersionReader({ discover: p.discover, nowMs: () => 0, ttlMs: 60_000 });
    const stale = read('claude-code');
    p.release();
    expect(await stale).toBe('1.0.0');
    // The tool auto-updated inside the minute.
    const launch = read('claude-code', { fresh: true });
    p.release();
    expect(await launch).toBe('2.0.0');
    expect(await read('claude-code')).toBe('2.0.0');
    expect(p.calls()).toBe(2);
  });

  test('a probe that FAILED is asked again after the minute, not kept for good', async () => {
    let calls = 0;
    let now = 0;
    const read = harnessVersionReader({
      discover: async () => {
        calls += 1;
        if (calls === 1) throw new Error('timeout');
        return { found: true, version: '1.2.3' };
      },
      nowMs: () => now,
      ttlMs: 60_000,
    });
    expect(await read('claude-code')).toBeUndefined();
    now = 30_000;
    expect(await read('claude-code')).toBeUndefined();
    expect(calls).toBe(1);
    now = 61_000;
    expect(await read('claude-code')).toBe('1.2.3');
    expect(calls).toBe(2);
  });

  test('a harness that cannot be read answers nothing, and a failing probe does too', async () => {
    const none = harnessVersionReader({ discover: async () => undefined, nowMs: () => 0, ttlMs: 1 });
    expect(await none('x')).toBeUndefined();
    const boom = harnessVersionReader({
      discover: async () => {
        throw new Error('timeout');
      },
      nowMs: () => 0,
      ttlMs: 1,
    });
    expect(await boom('x')).toBeUndefined();
    const missing = harnessVersionReader({ discover: async () => ({ found: false }), nowMs: () => 0, ttlMs: 1 });
    expect(await missing('x')).toBeUndefined();
  });
});
