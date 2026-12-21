/**
 * TWO SMALL CLOCKS the list's choice of where to read from is made with. Each takes a `timers` port so a test turns time by hand.
 */

import { useEffect, useState } from 'react';

/** A one-shot timer that can be cancelled. */
export interface Timers {
  after(ms: number, run: () => void): () => void;
}

export const realTimers: Timers = {
  after: (ms, run) => {
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
  },
};

/**
 * `true` the moment `on` is, and it stays `true` until `on` has been `false` for `calmMs` without a break: a thing that flaps
 * is not believed on its first quiet moment. (A machine whose running ferrets did not fit the window once is not trusted
 * with the window again until it has fitted for a whole minute.)
 */
export function useLatched(on: boolean, calmMs: number, timers: Timers = realTimers): boolean {
  const [latched, setLatched] = useState(on);
  useEffect(() => {
    if (on) {
      setLatched(true);
      return undefined;
    }
    return timers.after(calmMs, () => setLatched(false));
  }, [on, calmMs, timers]);
  return latched || on;
}

/** `true` once `waiting` has held for `ms` without a break; `false` the moment it stops. */
export function useAfter(waiting: boolean, ms: number, timers: Timers = realTimers): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setDone(false);
      return undefined;
    }
    return timers.after(ms, () => setDone(true));
  }, [waiting, ms, timers]);
  return waiting && done;
}
