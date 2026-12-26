import type { Tri } from './judge.ts';

/** What the walk reads of the ferrets below one: who its children are, and whether a child is live, ended or unreadable. */
export interface HelperReads {
  children(ferret: string): readonly string[];
  /** `live` (anything but stopped), `ended`, or `unknown` (no record, and not known to be archived). */
  stateOf(ferret: string): 'live' | 'ended' | 'unknown';
}

/**
 * LIVE HELPERS OF ITS OWN, ANY DEPTH. One that cannot be read counts as live: a lead that may still have a helper at work is
 * never asked. `some` is the first live one found; `unknown` when none is live but one could not be read; else `none`.
 * A loop in the records ends the walk.
 */
export function liveHelpers(reads: HelperReads, ferret: string): Tri {
  const seen = new Set<string>([ferret]);
  const queue = [...reads.children(ferret)];
  let unreadable = false;
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const state = reads.stateOf(next);
    if (state === 'live') return 'some';
    if (state === 'unknown') unreadable = true;
    queue.push(...reads.children(next));
  }
  return unreadable ? 'unknown' : 'none';
}
