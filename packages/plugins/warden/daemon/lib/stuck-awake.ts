import { instantMs } from './time.ts';

/**
 * TIME ASLEEP DOES NOT COUNT. The way up counts the time it was there to look: a night in which the computer slept, or Ferretry did not
 * run, is no time in which a task stood still. A gap between two looks longer than {@link GAP_MS} is such a time, and it is remembered
 * as long as something older than it is.
 */

/** A look is taken every five minutes: when two of them are missing, nobody was there. */
export const GAP_MS = 15 * 60_000;

/** One time in which no look was taken. */
export interface Asleep {
  readonly from: string;
  readonly to: string;
}

/** The gaps known at the look `now`: the ones before, and the one that ends with this look. */
export const asleepAt = (known: readonly Asleep[], lastLook: string | undefined, now: string): readonly Asleep[] => {
  const last = instantMs(lastLook);
  const nowMs = instantMs(now);
  if (lastLook === undefined || last === undefined || nowMs === undefined || nowMs - last <= GAP_MS) return known;
  return [...known, { from: lastLook, to: now }];
};

/** The gaps that something remembered since `oldest` still needs. */
export const stillNeeded = (known: readonly Asleep[], oldest: readonly string[]): readonly Asleep[] => {
  const first = Math.min(...oldest.map(at => instantMs(at) ?? Number.POSITIVE_INFINITY));
  return known.filter(gap => (instantMs(gap.to) ?? 0) > first);
};

/** How much of the time between two instants was looked at, in milliseconds. */
export const awakeMs = (fromMs: number, toMs: number, asleep: readonly Asleep[]): number =>
  asleep.reduce((left, gap) => {
    const from = Math.max(fromMs, instantMs(gap.from) ?? toMs);
    const to = Math.min(toMs, instantMs(gap.to) ?? fromMs);
    return left - Math.max(0, to - from);
  }, toMs - fromMs);
