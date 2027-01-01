import type { Asleep } from '@ferretry/plugin-board/contract';
import { instantMs } from './time.ts';

/**
 * TIME ASLEEP DOES NOT COUNT. The way up counts the time it was there to look: a night in which the computer slept, or Ferretry did not
 * run, is no time in which a task stood still. A gap between two looks longer than {@link GAP_MS} is such a time, and it is remembered
 * as long as something older than it is.
 */

/** A look is taken every five minutes: when two of them are missing, nobody was there. */
const GAP_MS = 15 * 60_000;

/** The same for looks taken every `intervalMs`. */
export const gapOf = (intervalMs: number): number => Math.max(GAP_MS, 3 * intervalMs);

/** The gaps known at the look `now`: the ones before, and the one that ends with this look. `gapMs`: for looks the owner may space out. */
export const asleepAt = (
  known: readonly Asleep[],
  lastLook: string | undefined,
  now: string,
  gapMs = GAP_MS,
): readonly Asleep[] => {
  const last = instantMs(lastLook);
  const nowMs = instantMs(now);
  if (lastLook === undefined || last === undefined || nowMs === undefined || nowMs - last <= gapMs) return known;
  return [...known, { from: lastLook, to: now }];
};

/** The gaps that something remembered since `oldest` still needs. */
export const stillNeeded = (known: readonly Asleep[], oldest: readonly string[]): readonly Asleep[] => {
  const first = Math.min(...oldest.map(at => instantMs(at) ?? Number.POSITIVE_INFINITY));
  return known.filter(gap => (instantMs(gap.to) ?? 0) > first);
};
