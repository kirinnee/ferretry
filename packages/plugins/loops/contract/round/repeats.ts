/**
 * REPEAT TRACKING. A need that matches a need from an earlier round is a REPEAT, and C64 shows repeats are incomplete
 * fixes (61 of 94 round-2+ findings): the fixer covered the cases named, and the reviewer found the next one. Counting
 * them is what lets the breaker ask "is the approach wrong?" after the same need comes back twice. "Matches" is the same
 * ISSUE (`Finding.issue`), never the same place or wording.
 */
import type { Finding } from './finding.ts';
import { sameNeed } from './identity.ts';

export interface TrackedNeed {
  readonly need: Finding;
  /** In how many EARLIER rounds a matching need was open. 0 is a first appearance. */
  readonly repeatCount: number;
  /** The first round (1-based) it appeared in; the current round when it is new. */
  readonly firstRound: number;
}

/**
 * `earlier[i]` holds round i+1's needs; `current` is the round being judged (round `earlier.length + 1`).
 * A round counts once however many of its needs match.
 */
export const trackRepeats = (
  earlier: readonly (readonly Finding[])[],
  current: readonly Finding[],
): readonly TrackedNeed[] =>
  current.map(need => {
    const hits = earlier.flatMap((round, i) => (round.some(p => sameNeed(p, need)) ? [i + 1] : []));
    return { need, repeatCount: hits.length, firstRound: hits[0] ?? earlier.length + 1 };
  });
