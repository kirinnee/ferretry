import { describe, expect, it } from 'bun:test';
import {
  FOLLOW_AGAIN_MS,
  FOLLOW_BACKOFF_MAX_MS,
  FOLLOW_QUIET_MS,
  FOLLOW_RUNNING_MS,
  type FollowTimers,
  followDelayMs,
  followPause,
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

  it('plans the wait again from the 2 s step when the ferret STARTS working, and never asks twice at once', async () => {
    const clock = manualTimers();
    let working = false;
    let asked = 0;
    const stop = startFollowing({
      ask: async () => {
        asked += 1;
      },
      running: () => working,
      atOnce: false,
      timers: clock.timers,
    });
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_QUIET_MS]);
    working = true;
    stop.replan();
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_RUNNING_MS]);
    stop.replan();
    expect(clock.waiting.length).toBe(1);
    expect(await clock.fire()).toBe(FOLLOW_RUNNING_MS);
    expect(asked).toBe(1);
    stop();
  });

  it('keeps the back-off when it plans again, leaves a question on its way alone, and a ferret that stops changes nothing', async () => {
    const clock = manualTimers();
    let working = false;
    let fail = true;
    let release: () => void = () => undefined;
    let hold = false;
    const stop = startFollowing({
      ask: async () => {
        if (hold) await new Promise<void>(resolve => (release = resolve));
        if (fail) throw new Error('offline');
      },
      running: () => working,
      atOnce: true,
      timers: clock.timers,
    });
    await Promise.resolve();
    await Promise.resolve();
    // One failure: the quiet wait doubles (20 s); the ferret starts: 2 s doubled once = 4 s, not 2 s and not 20 s.
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_QUIET_MS * 2]);
    working = true;
    stop.replan();
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_RUNNING_MS * 2]);
    // The ferret stops: nothing is planned again.
    working = false;
    stop.replan();
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_RUNNING_MS * 2]);
    // A question on its way is not touched, and no second wait appears.
    hold = true;
    const waiting = clock.fire();
    await Promise.resolve();
    working = true;
    stop.replan();
    expect(clock.waiting).toEqual([]);
    release();
    fail = false;
    await waiting;
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(clock.waiting.length).toBe(1);
    stop();
  });

  it('planning again never makes a question later: it compares with what is LEFT of the wait', async () => {
    // 9.9 s of the quiet 10 s wait have gone: a question is due in 100 ms. The ferret starts working (a 2 s wait): it must NOT move to 2 s.
    for (const [gone, expected] of [
      [9_900, FOLLOW_QUIET_MS],
      // 7 s have gone, 3 s are left: 2 s is sooner, so it is planned again.
      [7_000, FOLLOW_RUNNING_MS],
    ] as const) {
      let clockNow = 0;
      const clock = manualTimers();
      const timers: FollowTimers = { ...clock.timers, now: () => clockNow };
      let working = false;
      const stop = startFollowing({ ask: async () => undefined, running: () => working, atOnce: false, timers });
      expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_QUIET_MS]);
      clockNow = gone;
      working = true;
      stop.replan();
      expect(clock.waiting.map(entry => entry.ms)).toEqual([expected]);
      stop();
    }
  });

  it('a pause waits on the clock, and ends at once when asking stops', async () => {
    const clock = manualTimers();
    const control = new AbortController();
    let done = false;
    const paused = followPause(FOLLOW_AGAIN_MS, control.signal, clock.timers).then(() => {
      done = true;
    });
    expect(clock.waiting.map(entry => entry.ms)).toEqual([FOLLOW_AGAIN_MS]);
    expect(done).toBe(false);
    control.abort();
    await paused;
    expect(done).toBe(true);
    expect(clock.waiting).toEqual([]);
  });
});
