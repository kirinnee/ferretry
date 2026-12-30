/**
 * When a read that a limit cut short goes on. While each answer brings more it goes on at once; an answer that says what the one before
 * said (a transcript that waits for its next line) doubles the wait, so an open section does not keep the machine reading.
 */
import type { Wish } from '../../contract/index.ts';

export const READ_ON_MS = 2_000;
const LONGEST_MS = 60_000;

export interface ReadOn {
  readonly at: string;
  readonly figures: string;
  readonly waitMs: number;
}

/** The wait after this answer; `undefined`: it was read to its end. Asked twice about one answer it says the same. */
export const readOn = (
  before: ReadOn | undefined,
  wish: Pick<Wish, 'status' | 'computedAt' | 'spend' | 'ferrets'>,
): ReadOn | undefined => {
  if (wish.status !== 'partial') return undefined;
  if (before?.at === wish.computedAt) return before;
  const figures = JSON.stringify([wish.spend, wish.ferrets]);
  const waitMs = before?.figures === figures ? Math.min(before.waitMs * 2, LONGEST_MS) : READ_ON_MS;
  return { at: wish.computedAt, figures, waitMs };
};
