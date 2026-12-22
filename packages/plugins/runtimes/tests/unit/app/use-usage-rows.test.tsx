import { afterEach, describe, expect, it } from 'bun:test';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { USAGE_REREAD_MS, useUsageRows } from '../../../app/hooks/use-usage-rows.ts';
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
  readonly seen: { at: number | null; rows: number; error: string | null };
}) {
  const read = useUsageRows(client);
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
});
