import { describe, expect, test } from 'bun:test';
import { suggestBound, UNBOUNDED } from '../../../daemon/features/suggestions/bound.ts';

/** A clock the test moves: `sleep` waits for it to pass (or for the abort), `nowMs` is what it says. */
function clock() {
  let now = 0;
  const sleepers: { at: number; wake: () => void; abort: () => void }[] = [];
  return {
    nowMs: () => now,
    sleep: (delay: unknown, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const at = now + Number(delay);
        const sleeper = { at, wake: resolve, abort: () => reject(new Error('aborted')) };
        sleepers.push(sleeper);
        signal?.addEventListener('abort', sleeper.abort, { once: true });
      }),
    advance: (ms: number) => {
      now += ms;
      for (const sleeper of sleepers.filter(item => item.at <= now)) sleeper.wake();
    },
  };
}

describe('suggestBound', () => {
  test('is expired once the time is up, or the job is told to stop', () => {
    const time = clock();
    const controller = new AbortController();
    const bound = suggestBound(time as never, controller.signal, 100);
    expect(bound.expired()).toBe(false);
    time.advance(100);
    expect(bound.expired()).toBe(true);
    const other = suggestBound(time as never, controller.signal, 10_000);
    expect(other.expired()).toBe(false);
    controller.abort();
    expect(other.expired()).toBe(true);
  });

  test('within answers what the call answered, when it answers in time', async () => {
    const time = clock();
    const bound = suggestBound(time as never, new AbortController().signal, 100);
    expect(await bound.within(Promise.resolve(7))).toBe(7);
  });

  test('within gives up on a call that never answers once the deadline and the grace have passed', async () => {
    const time = clock();
    const bound = suggestBound(time as never, new AbortController().signal, 100);
    const waiting = bound.within(new Promise<number>(() => undefined));
    time.advance(100);
    time.advance(1_000);
    expect(await waiting).toBeUndefined();
  });

  test('within gives up at once when the job is told to stop', async () => {
    const time = clock();
    const controller = new AbortController();
    const bound = suggestBound(time as never, controller.signal, 100_000);
    const waiting = bound.within(new Promise<number>(() => undefined));
    controller.abort();
    expect(await waiting).toBeUndefined();
  });

  test('UNBOUNDED never expires and just waits', async () => {
    expect(UNBOUNDED.expired()).toBe(false);
    expect(await UNBOUNDED.within(Promise.resolve(1))).toBe(1);
  });
});
