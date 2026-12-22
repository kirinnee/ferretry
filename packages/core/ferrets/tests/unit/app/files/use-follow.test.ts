import { describe, expect, it } from 'bun:test';
import {
  FOLLOW_BACKOFF_MAX_MS,
  FOLLOW_QUIET_MS,
  FOLLOW_RUNNING_MS,
  type FollowTimers,
  followDelayMs,
  startFollowing,
} from '../../../../app/features/files/use-follow.ts';

/** A clock the test turns by hand: nothing here waits for real time. */
const manualTimers = () => {
  const waiting: { id: number; run: () => void; ms: number }[] = [];
  let next = 0;
  const timers: FollowTimers = {
    set: (run, ms) => {
      next += 1;
      waiting.push({ id: next, run, ms });
      return next;
    },
    clear: handle => {
      const at = waiting.findIndex(entry => entry.id === handle);
      if (at >= 0) waiting.splice(at, 1);
    },
  };
  /** Fires the one waiting timer and lets what it started settle; answers the wait it had. */
  const fire = async (): Promise<number> => {
    const entry = waiting.shift();
    if (entry === undefined) throw new Error('nothing is waiting');
    entry.run();
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    return entry.ms;
  };
  return { timers, waiting, fire };
};

describe('how often an open file is asked about', () => {
  it('every 2 s while the ferret works, every 10 s when it does not, and a failure doubles the wait up to a minute', () => {
    expect(followDelayMs(true, 0)).toBe(FOLLOW_RUNNING_MS);
    expect(followDelayMs(false, 0)).toBe(FOLLOW_QUIET_MS);
    expect([1, 2, 3].map(failures => followDelayMs(true, failures))).toEqual([4000, 8000, 16000]);
    expect(followDelayMs(false, 9)).toBe(FOLLOW_BACKOFF_MAX_MS);
  });

  it('asks after the first wait, one question at a time, and the pace follows whether the ferret works NOW', async () => {
    const clock = manualTimers();
    let working = true;
    let asked = 0;
    let open = 0;
    let most = 0;
    const stop = startFollowing({
      ask: async () => {
        asked += 1;
        open += 1;
        most = Math.max(most, open);
        await Promise.resolve();
        open -= 1;
      },
      running: () => working,
      atOnce: false,
      timers: clock.timers,
    });
    expect(asked).toBe(0);
    expect(await clock.fire()).toBe(FOLLOW_RUNNING_MS);
    working = false;
    expect(await clock.fire()).toBe(FOLLOW_RUNNING_MS);
    expect(await clock.fire()).toBe(FOLLOW_QUIET_MS);
    expect([asked, most]).toEqual([3, 1]);
    stop();
  });

  it('asks at once when it comes back, backs off after a failure and goes back to the pace after an answer', async () => {
    const clock = manualTimers();
    let fail = true;
    let asked = 0;
    const stop = startFollowing({
      ask: async () => {
        asked += 1;
        if (fail) throw new Error('offline');
      },
      running: () => true,
      atOnce: true,
      timers: clock.timers,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(asked).toBe(1);
    expect(clock.waiting.map(entry => entry.ms)).toEqual([4000]);
    expect(await clock.fire()).toBe(4000);
    expect(clock.waiting.map(entry => entry.ms)).toEqual([8000]);
    fail = false;
    expect(await clock.fire()).toBe(8000);
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_RUNNING_MS]);
    stop();
  });

  it('stopping cancels the wait, tells a question on its way to stop, and drops its answer', async () => {
    const clock = manualTimers();
    let signal: AbortSignal | undefined;
    let release: () => void = () => undefined;
    const stop = startFollowing({
      ask: s => {
        signal = s;
        return new Promise<void>(resolve => {
          release = resolve;
        });
      },
      running: () => true,
      atOnce: true,
      timers: clock.timers,
    });
    expect(signal?.aborted).toBe(false);
    stop();
    expect(signal?.aborted).toBe(true);
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(clock.waiting).toEqual([]);
  });
});
