import { afterEach, beforeEach } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock } from '@ferretry/app/testing';

/** Timers that a timer's own answer arms need their turn between steps, as in real time. */
const STEP_MS = 50;
const TURNS = 2;

/** A turn of the event loop: every promise already queued runs before it resolves, and it costs next to nothing. */
export const nextTurn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/**
 * A suite's page clock: the page's timers, `Date.now` and `performance.now` are a manual clock for every test in the
 * file, and `wait(ms)` moves it by `ms` inside the caller's `act`, in short steps with a turn of the event loop
 * between them, running each timer that comes due, in order. A debounce of 300 ms then costs no real time.
 * Call it once at the top of a suite, next to its other hooks.
 */
export const pageClock = (
  options: { readonly dom?: boolean } = {},
): { readonly wait: (milliseconds: number) => Promise<void> } => {
  let clock: ManualClock | null = null;
  beforeEach(() => {
    if (options.dom !== false) ensureDom(); // the first DOM registration replaces the global timers, so it comes first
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
          for (let turn = 0; turn < TURNS; turn += 1) await nextTurn();
        }
      });
    },
  };
};
