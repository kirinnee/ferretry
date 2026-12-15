/**
 * Line comments held for the next review ("Add to review"). Each remembers the head commit it was written against: a
 * review is made against ONE commit, so a comment written on an older one cannot ride along once the pull request moves.
 */
import type { PendingComment } from '../../../contract/index.ts';

export interface PendingEntry {
  /** This device's own key for the entry (never sent). */
  readonly key: string;
  readonly commitId: string;
  readonly comment: PendingComment;
}

/** The entries written on a commit other than `head`. */
export const staleEntries = (entries: readonly PendingEntry[], head: string): readonly PendingEntry[] =>
  entries.filter(entry => entry.commitId !== head);

/** What the Review button says: how many comments wait for it. */
export const pendingLabel = (count: number): string =>
  count === 0 ? 'Review' : `Review · ${String(count)} ${count === 1 ? 'comment' : 'comments'}`;
