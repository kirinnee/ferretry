import { afterEach, beforeEach } from 'bun:test';
import { installManualClock, interact, type ManualClock } from '@ferretry/app/testing';
import { nextTurn } from '../turns.ts';

/** Timers that a timer's own answer arms (a poll, then its next poll) need their turn between steps, as in real time. */
const STEP_MS = 50;

/**
 * A suite's page clock: the page's timers, `Date.now` and `performance.now` are a manual clock for every test in the file,
 * and `wait(ms)` moves it by `ms` inside the caller's `act`, in short steps with a turn of the event loop between them, running each timer that comes due, in order. A guard of 500 ms
 * or a wait of 5 s then costs no real time. Call it once at the top of a suite, next to its other hooks.
 */
export const pageClock = (): { readonly wait: (milliseconds: number) => Promise<void> } => {
  let clock: ManualClock | null = null;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(() => {
    clock?.restore();
    clock = null;
  });
  return {
    wait: async milliseconds => {
      const current = clock;
      if (current === null) throw new Error('pageClock().wait ran outside a test');
      await interact(async () => {
        for (let left = milliseconds; left > 0; left -= STEP_MS) {
          current.advance(Math.min(STEP_MS, left));
          await nextTurn();
        }
      });
    },
  };
};
