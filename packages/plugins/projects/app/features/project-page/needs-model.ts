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

/** The whole strip as a sentence ("2 asks, 1 red check"), or `null` when nothing needs the owner. */
export const needsSentence = (reading: NeedsReading): string | null => {
  const parts = [
    ...(reading.asks === null ? [] : [asksWords(reading.asks.count)]),
    ...(reading.checks === null ? [] : [checksWords(reading.checks.count)]),
  ];
  return parts.length === 0 ? null : parts.join(', ');
};
