import { afterAll, afterEach, beforeEach } from 'bun:test';
import { flushKept } from '../../../app/hooks/use-kept.ts';

/** The longest real wait a unit row may spend (`scripts/test/unit-real-guard.ts`). */
const LONGEST_REAL_MS = 50;

/** What stood under a parked timer whose parking is over: such a one is still put back by a row that took its own timers away after that. */
const under = new WeakMap<object, unknown>();
const without = <Timer extends object>(timer: Timer): Timer =>
  under.has(timer) ? without(under.get(timer) as Timer) : timer;
/** Takes parked timers away that a row put back after their parking was over. */
export const clearParked = (): void => {
  globalThis.setTimeout = without(globalThis.setTimeout);
  globalThis.setInterval = without(globalThis.setInterval);
};

/**
 * Parks every wait longer than a row may spend: it never ends by itself. Gives back what ends the parking. A parked saving never
 * comes, and `use-kept.ts` starts no other while one is on its way, so what waits is written before the real timers are back:
 * else the next file that waits for a saving on its own clock would never see it.
 *
 * A row may put timers of its own over the parked ones and take them away before or after the parking ends. So both ways leave the real ones: what somebody else
 * put there meanwhile is not touched, and a parked timer that is put back late parks nothing any more. Left behind, it held every later file of the process.
 */
export const parkWaits = (): (() => void) => {
  clearParked();
  const real = globalThis.setTimeout;
  const realEvery = globalThis.setInterval;
  let isParking = true;
  // A parked wait is still a handle that can be cleared.
  const parked = ((run: () => void, ms?: number, ...rest: unknown[]) =>
    isParking && Number(ms) > LONGEST_REAL_MS
      ? real(() => undefined, 0)
      : real(run, ms, ...(rest as []))) as unknown as typeof setTimeout;
  // A look that comes again and again (`shell/use-stood-still.ts`, every 100 ms) comes due in a row that a busy machine makes long.
  const parkedEvery = ((run: () => void, ms?: number, ...rest: unknown[]) =>
    isParking && Number(ms) > LONGEST_REAL_MS
      ? real(() => undefined, 0)
      : realEvery(run, ms, ...(rest as []))) as unknown as typeof setInterval;
  globalThis.setTimeout = parked;
  globalThis.setInterval = parkedEvery;
  return () => {
    flushKept();
    isParking = false;
    under.set(parked, real);
    under.set(parkedEvery, realEvery);
    if (globalThis.setTimeout === parked) globalThis.setTimeout = real;
    if (globalThis.setInterval === parkedEvery) globalThis.setInterval = realEvery;
  };
};

/**
 * For a file whose rows fill a kept field. The words of a kept field are written 400 ms after the last key (`hooks/use-kept.ts`);
 * on a loaded server a row lasts longer than that, and the guard then refuses the row for a wait it never asked for. Nothing a row
 * expects can hang on such a wait, for the same guard would refuse it. What a row wants written it writes itself (`flushKept`).
 * Call it once at the top of a file, right after `ensureDom()`.
 */
export const parkLongWaits = (): void => {
  let release = (): void => undefined;
  beforeEach(() => {
    release = parkWaits();
  });
  afterEach(() => release());
  afterAll(clearParked);
};
