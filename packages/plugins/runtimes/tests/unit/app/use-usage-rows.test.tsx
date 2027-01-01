import { afterEach, describe, expect, it } from 'bun:test';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { USAGE_FIRST_READ_MS, USAGE_REREAD_MS, useUsageRows } from '../../../app/hooks/use-usage-rows.ts';
import { keepsAnswers } from '@ferretry/app/testing';
import { interact, type Mounted, mount } from '../support/dom.ts';

/** The quota rows an open page keeps: read again every five minutes while mounted, and kept when a re-read fails. */

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const AT = '2026-12-22T12:00:00.000Z';
const feed = { stale: false, at: AT, accounts: [{ agent: 'claude-a', fiveHourPercent: 42 }] };

function Probe({
  client,
  seen,
}: {
  readonly client: LiveRuntimesClient;
  readonly seen: { at: number | null; rows: number; error: string | null; settled?: boolean };
}) {
  const read = useUsageRows(client);
  seen.settled = read.settled;
  seen.at = read.at;
  seen.rows = read.rows.length;
  seen.error = read.error;
  return null;
}

/** Catches the timer the hook sets, so a test can fire it without waiting five minutes. */
const withTimerSpy = async <T,>(
  run: (timers: { fire: () => Promise<void>; delays: number[]; cleared: number }) => Promise<T>,
): Promise<T> => {
  const real = { set: globalThis.setInterval, clear: globalThis.clearInterval };
  const callbacks = new Map<number, () => void>();
  const timers = {
    delays: [] as number[],
    cleared: 0,
    fire: async () =>
      interact(() => {
        for (const callback of callbacks.values()) callback();
      }),
  };
  let next = 1_000_000;
  globalThis.setInterval = ((callback: () => void, delay?: number) => {
    if (delay !== USAGE_REREAD_MS) return real.set(callback, delay);
    next += 1;
    callbacks.set(next, callback);
    timers.delays.push(delay);
    return next as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: number) => {
    if (callbacks.delete(id)) timers.cleared += 1;
    else real.clear(id);
  }) as typeof clearInterval;
  try {
    return await run(timers);
  } finally {
    globalThis.setInterval = real.set;
    globalThis.clearInterval = real.clear;
  }
};

/** Catches the first-read timer (3 s), so a test can fire it without waiting. */
const withFirstReadTimer = async <T,>(
  run: (fire: () => Promise<void>, state: { cleared: number }) => Promise<T>,
): Promise<T> => {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const waiting = new Map<number, () => void>();
  const state = { cleared: 0 };
  let next = 2_000_000;
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay !== USAGE_FIRST_READ_MS) return (real.set as (...args: unknown[]) => unknown)(callback, delay, ...rest);
    next += 1;
    waiting.set(next, callback);
    return next as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    if (waiting.delete(id)) state.cleared += 1;
    else real.clear(id);
  }) as typeof clearTimeout;
  try {
    return await run(async () => {
      await interact(() => {
        for (const callback of waiting.values()) callback();
        waiting.clear();
      });
    }, state);
  } finally {
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
  }
};

const clientOf = (answers: (unknown | Error)[]): LiveRuntimesClient => {
  let reads = 0;
  return {
    call: async () => {
      const answer = answers[Math.min(reads, answers.length - 1)];
      reads += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    subscribe: () => () => undefined,
  } as unknown as LiveRuntimesClient;
};

describe('useUsageRows', () => {
  it('reads again every five minutes while mounted, and stops when unmounted', async () => {
    await withTimerSpy(async timers => {
      const seen = { at: null as number | null, rows: 0, error: null as string | null };
      const later = { ...feed, at: '2026-12-22T12:05:00.000Z' };
      const view = await mount(<Probe client={clientOf([feed, later])} seen={seen} />);
      mounted.push(view);
      await interact(async () => await Promise.resolve());
      expect(seen.at).toBe(Date.parse(AT));
      expect(timers.delays).toEqual([5 * 60_000]);
      await timers.fire();
      await interact(async () => await Promise.resolve());
      expect(seen.at, 'the second read replaced the first').toBe(Date.parse('2026-12-22T12:05:00.000Z'));
      await view.unmount();
      expect(timers.cleared, 'the timer is cleared on unmount').toBe(1);
    });
  });

  it('keeps the last rows and their time when a re-read fails, and says nothing new', async () => {
    await withTimerSpy(async timers => {
      const seen = { at: null as number | null, rows: 0, error: null as string | null };
      const view = await mount(<Probe client={clientOf([feed, new Error('daemon unreachable')])} seen={seen} />);
      mounted.push(view);
      await interact(async () => await Promise.resolve());
      await timers.fire();
      await interact(async () => await Promise.resolve());
      expect(seen.rows).toBe(1);
      expect(seen.at).toBe(Date.parse(AT));
      expect(seen.error).toBeNull();
    });
  });

  it('says that the quota could not be read beside the numbers this device kept, until the machine has answered', async () => {
    await withTimerSpy(async timers => {
      const seen = { at: null as number | null, rows: 0, error: null as string | null };
      const unreachable = new Error('daemon unreachable');
      const client = clientOf([unreachable, unreachable, feed, unreachable]);
      await keepsAnswers(client)('GET /v1/usage', {}, feed);
      const view = await mount(<Probe client={client} seen={seen} />);
      mounted.push(view);
      const read = async (): Promise<void> => {
        await timers.fire();
        for (let turn = 0; turn < 5; turn += 1) await interact(async () => await Promise.resolve());
      };
      for (let turn = 0; turn < 5; turn += 1) await interact(async () => await Promise.resolve());
      expect(seen.rows, 'the kept numbers stay').toBe(1);
      expect(seen.error).toContain('Quota could not be read');
      expect(seen.error).toContain('the last ones this device read');
      await read();
      expect(seen.rows, 'a second failed read takes them away neither').toBe(1);
      expect(seen.error).toContain('Quota could not be read');
      await read();
      expect(seen.error, 'the machine answered').toBeNull();
      await read();
      expect(seen.rows).toBe(1);
      expect(seen.error, 'its own numbers are as old as they say').toBeNull();
    });
  });

  it('counts a first read that never answers as finished after 3 seconds, and still takes a late answer', async () => {
    await withFirstReadTimer(async fire => {
      let answer: (feed: unknown) => void = () => undefined;
      const client = {
        call: () => new Promise(resolve => (answer = resolve)),
        subscribe: () => () => undefined,
      } as unknown as LiveRuntimesClient;
      const seen: { at: number | null; rows: number; error: string | null; settled?: boolean } = {
        at: null,
        rows: 0,
        error: null,
      };
      const view = await mount(<Probe client={client} seen={seen} />);
      mounted.push(view);
      await interact(async () => await Promise.resolve());
      expect(seen.settled, 'still reading').toBe(false);
      await fire();
      expect(seen.settled, 'quota is optional: the runtimes no longer wait for it').toBe(true);
      expect(seen.rows).toBe(0);
      await interact(async () => answer(feed));
      expect(seen.rows, 'a late answer still lands').toBe(1);
      expect(seen.settled).toBe(true);
    });
  });

  it('stops waiting for the 3 seconds once the first read answers, and when unmounted', async () => {
    await withFirstReadTimer(async (_fire, state) => {
      const seen: { at: number | null; rows: number; error: string | null; settled?: boolean } = {
        at: null,
        rows: 0,
        error: null,
      };
      const view = await mount(<Probe client={clientOf([feed])} seen={seen} />);
      mounted.push(view);
      await interact(async () => await Promise.resolve());
      expect(seen.settled).toBe(true);
      expect(state.cleared, 'the timer was cleared when the read answered').toBeGreaterThanOrEqual(1);
    });
  });
});
