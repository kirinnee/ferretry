import { useState } from 'react';

/**
 * WHICH ANSWER A SCREEN DRAWS, when several reads of one list are on their way at once (the first read, and the reads an event or
 * the computer coming back start). One rule for all of them, kept beside {@link useReread}:
 *
 * - A read takes a NUMBER when it STARTS ({@link ReadTickets.start}).
 * - Its answer is drawn when it LANDS WELL, if its number is higher than the last one drawn ({@link ReadTickets.land}); an older
 *   answer that comes late is dropped, a newer one that came first is never overwritten by it.
 * - An answer that fails takes no part: the caller does not call `land`, so the number it took draws nothing and a read still on
 *   its way is not thrown away because of it.
 * - A read that STARTS OVER (another computer, "Try again") passes `restart`: reads numbered below it are of the old start and never
 *   draw.
 */
export interface ReadTickets {
  /** The number of a read that starts now. `restart` retires every read numbered lower. */
  readonly start: (options?: { readonly restart?: boolean }) => number;
  /** Whether the answer of read `number` is drawn now (and, if so, it is the last one drawn). Call it once per answer. */
  readonly land: (number: number) => boolean;
}

export const readTickets = (): ReadTickets => {
  let taken = 0;
  let drawn = 0;
  let floor = 0;
  return {
    start: options => {
      taken += 1;
      if (options?.restart === true) floor = taken;
      return taken;
    },
    land: number => {
      if (number <= drawn || number < floor) return false;
      drawn = number;
      return true;
    },
  };
};

/** One {@link ReadTickets} for the life of a screen. */
export const useReadTickets = (): ReadTickets => useState(readTickets)[0];
