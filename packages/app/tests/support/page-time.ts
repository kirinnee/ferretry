/**
 * The page clock for a suite that waits on the client's own timers (a re-read backoff, a redial step, a deadline): call
 * `holdPageTime()` once at the top of the file. Every test then runs on a hand-moved clock (`installManualClock`), `wait`
 * moves it, and `until` moves it a millisecond at a time until a condition holds. Nothing really waits.
 *
 * It moves one millisecond at a time with a real turn of the event loop (`setImmediate`, not a timer) between, so every
 * answer a timer releases settles before the next timer is due.
 */
import { afterEach, beforeEach } from 'bun:test';
import { installManualClock, type ManualClock } from '../../src/testing/manual-clock.ts';

export interface PageTime {
  /** Moves the page clock by `ms`. */
  readonly wait: (ms: number) => Promise<void>;
  /** Moves the page clock until `condition` holds; fails after `limit` milliseconds of page time. */
  readonly until: (condition: () => boolean, what: string, limit?: number) => Promise<void>;
}

export function holdPageTime(): PageTime {
  let clock: ManualClock | undefined;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(() => clock?.restore());
  const wait = async (ms: number): Promise<void> => {
    for (let spent = 0; spent < ms; spent += 1) {
      clock?.advance(1);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  };
  const until = async (condition: () => boolean, what: string, limit = 2_000): Promise<void> => {
    for (let spent = 0; !condition(); spent += 1) {
      if (spent > limit) throw new Error(`waited ${limit} ms of page time for ${what}`);
      await wait(1);
    }
  };
  return { wait, until };
}
