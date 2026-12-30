/**
 * WHAT A MERGE CAME TO (docs/board.md "A merge wakes the lead"): the Board's notes of a merge and of a close, and the two facts a task keeps of them
 * ({@link applyEvent} in `../facts.ts`). A read carries only a window of the story, so what was told is never looked up in it. Pure, and beside the schemas.
 */
import { z } from 'zod';
import type { PrLink, TaskEvent } from '../wire.ts';
import { BoardInstantSchema } from '../refs.ts';

const numbersOf = (prs: readonly Pick<PrLink, 'number'>[]): string =>
  `PR ${prs.map(pr => `#${String(pr.number)}`).join(', ')}`;
/** How the note of a merge begins in a task's story. */
export const mergeNote = (prs: readonly Pick<PrLink, 'number'>[], then: string): string =>
  `${numbersOf(prs)} merged: ${then}`;
/** The note of a merge after which its lead moved the task at once: it says what happened, and nobody has to hear it. */
export const ownMergeNote = (prs: readonly Pick<PrLink, 'number'>[]): string =>
  `${numbersOf(prs)} merged, and the task was moved by hand since`;
const MERGE_NOTE = /^PR #\d+(?:, #\d+)* merged: /u;
const CLOSED_NOTE = /^PR #\d+ was closed without merging$/u;

/** The reason of the move the Board makes for a word said before (`fy task on-merge`). */
export const MOVED_REASON = 'its pull request is merged, and its lead said before that it moves then';
/** The reason of the move the Board makes for a done that was kept. */
export const DONE_REASON = 'its lead said done';
/** What the story says of a move that was meant and not made. */
const NOT_MOVED = 'Not moved on the merge: ';
export const notMovedNote = (why: string): string => `${NOT_MOVED}${why}`;

/** A merge of the task's pull requests that nobody has gone on from by hand. */
export const MergeFactSchema = z.object({
  /** When the story said it, by this machine's clock. */
  at: BoardInstantSchema,
  /** The Board moved it, as its lead had said. */
  moved: z.object({ from: z.string(), to: z.string() }).optional(),
  /** A move that was meant and not made. */
  why: z.string().optional(),
});
export type MergeFact = z.infer<typeof MergeFactSchema>;

export interface PullFacts {
  readonly merge?: MergeFact | undefined;
  /** When one of its pull requests was closed without a merge, and nobody has gone on by hand or linked another one since. */
  readonly closedAt?: string | undefined;
}

/** A move its lead had said before: by its word for the merge, or by a done that was kept. */
const wasSaid = (move: Extract<TaskEvent, { type: 'staged' }>): boolean =>
  move.reason === MOVED_REASON || (move.reason === DONE_REASON && move.actor.kind === 'daemon');

/** Both facts after one more event. A move the machine makes by itself ends neither: the lead has not heard of it. */
export const pullFactsAfter = ({ merge, closedAt }: PullFacts, event: TaskEvent): PullFacts => {
  if (event.type === 'staged') {
    if (!wasSaid(event)) return event.actor.kind === 'daemon' ? { merge, closedAt } : {};
    return merge === undefined
      ? { closedAt }
      : {
          closedAt,
          merge: { at: merge.at, moved: { from: merge.moved?.from ?? event.from ?? 'triage', to: event.to } },
        };
  }
  // Another one is linked: it takes the place of the closed one.
  if (event.type === 'linked' && event.field === 'pr') return { merge };
  if (event.type !== 'note' || event.actor.kind !== 'daemon') return { merge, closedAt };
  if (MERGE_NOTE.test(event.text)) return { closedAt, merge: { at: event.at } };
  if (CLOSED_NOTE.test(event.text)) return { merge, closedAt: event.at };
  if (merge !== undefined && event.text.startsWith(NOT_MOVED))
    return { closedAt, merge: { ...merge, why: event.text.slice(NOT_MOVED.length) } };
  return { merge, closedAt };
};
