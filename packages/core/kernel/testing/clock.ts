import type { Duration, Instant } from '@ferretry/std';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import type { Cancel, Clock } from '../contract/ports.ts';

/** A clock the test drives: time moves only on `advance`, and timers due by then run in order. */
export interface DrivenClock extends Clock {
  advance(by: Duration | number): Promise<void>;
  /** Timers still waiting. */
  pending(): number;
  /**
   * What `advance` waits for before each timer and at its end. A leap fires its timers without a pause, so a database that answers on real turns of the loop
   * cannot answer in between: a world that has one lets it answer here. Absent: no wait.
   */
  between?: () => Promise<void>;
}

interface Timer {
  readonly id: number;
  due: number;
  readonly every?: number;
  readonly fn: () => void;
}

/** `fixedClock('2026-11-06T09:00:00Z')`: starts there and never moves by itself. */
export function fixedClock(start: string | Instant = '2026-11-06T09:00:00.000Z'): DrivenClock {
  let now = epochMs(start as Instant);
  if (!Number.isFinite(now)) now = Date.parse(start);
  let next = 1;
  const timers = new Map<number, Timer>();
  const schedule = (delay: number, fn: () => void, every?: number): Cancel => {
    const id = next++;
    timers.set(id, { id, due: now + Math.max(0, delay), ...(every === undefined ? {} : { every }), fn });
    return () => {
      timers.delete(id);
    };
  };
  const clock: DrivenClock = {
    now: () => instantFromEpochMs(now),
    nowMs: () => now,
    // A delay of zero or less is "on the next turn of the loop", like `sleep(0)`: it fires on one real turn OR an
    // `advance`, whichever comes first, and only once. A delay above zero waits for `advance` alone.
    after: (delay, fn) => {
      if (delay > 0) return schedule(delay, fn);
      let done = false;
      let turn: ReturnType<typeof setImmediate> | undefined;
      const fire = () => {
        if (done) return;
        done = true;
        if (turn !== undefined) clearImmediate(turn);
        cancelTimer();
        fn();
      };
      const cancelTimer = schedule(delay, fire);
      turn = setImmediate(fire);
      return () => {
        done = true;
        clearImmediate(turn);
        cancelTimer();
      };
    },
    every: (interval, fn) => schedule(interval, fn, Math.max(1, interval)),
    // A zero sleep is the daemon's "give the event loop a turn" (`yieldToLoop`), not a wait on time: it ends on one real
    // turn OR an `advance`, whichever comes first, or every write that yields would wait for an `advance` a request never
    // makes (it hung for ever), and a test that winds the clock until a job settles still moves it.
    sleep: (delay, signal) =>
      new Promise<void>((resolve, reject) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          cancel();
          resolve();
        };
        const cancel = schedule(delay, finish);
        if (delay <= 0) setImmediate(finish);
        signal?.addEventListener('abort', () => {
          done = true;
          cancel();
          reject(signal.reason);
        });
      }),
    async advance(by) {
      const until = now + by;
      for (;;) {
        if (clock.between !== undefined) await clock.between();
        const due = [...timers.values()].filter(t => t.due <= until).sort((a, b) => a.due - b.due || a.id - b.id)[0];
        if (due === undefined) break;
        now = Math.max(now, due.due);
        if (due.every === undefined) timers.delete(due.id);
        else due.due += due.every;
        due.fn();
        await Promise.resolve();
      }
      now = until;
      await Promise.resolve();
    },
    pending: () => timers.size,
  };
  return clock;
}
