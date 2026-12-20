import type { ProjectNeed } from '../../../contract/index.ts';

/** What each source has said so far. A kind that is absent has not answered (or has nothing). */
export interface NeedsReading {
  readonly asks: ProjectNeed | null;
  readonly checks: ProjectNeed | null;
}

export const NO_NEEDS: NeedsReading = { asks: null, checks: null };

/** A source's answer counts only when it counts something: a zero is "nothing needs you". */
export const countedNeed = (need: ProjectNeed | null): ProjectNeed | null =>
  need !== null && need.count > 0 ? need : null;

/** `1 ask`, `2 asks`. */
export const asksWords = (count: number): string => `${count} ${count === 1 ? 'ask' : 'asks'}`;

/** `1 red check`, `3 red checks`. */
export const checksWords = (count: number): string => `${count} red ${count === 1 ? 'check' : 'checks'}`;
