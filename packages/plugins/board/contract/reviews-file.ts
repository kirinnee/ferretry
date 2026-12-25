import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BoardInstantSchema, TASK_ID_PATTERN } from './refs.ts';

/** A commit as git names it: lower-case hex, SHA-1 or SHA-256 (the same words the rounds' pass carries). */
const ShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, 'a full lower-case commit id');

/** One task's mark: the rounds passed it for this approved spec version, on this commit, at this instant. */
const ReviewMarkSchema = z.strictObject({
  specVersion: z.number().int().positive(),
  sha: ShaSchema,
  at: BoardInstantSchema,
});
export type ReviewMark = z.infer<typeof ReviewMarkSchema>;

/**
 * `state/board/reviews.json`: which tasks a round PASSED, kept apart from the task so the task's own shape does not move. Written only
 * by the round outcome (`passed`), read by the move to built. A task that is dropped or gone loses its row at the next mark.
 */
const ReviewsFileSchema = z.strictObject({
  format: z.literal(1),
  tasks: z.record(z.string().regex(TASK_ID_PATTERN), ReviewMarkSchema),
});
export type ReviewsFile = z.infer<typeof ReviewsFileSchema>;

/** The declaration of that file. Capped; a damaged file reads as unreadable, never as a pass. */
export const REVIEWS = defineState({
  name: 'reviews',
  path: 'reviews.json',
  store: 'json',
  format: 1,
  schema: ReviewsFileSchema,
  maxBytes: 4_194_304,
  onDamaged: {
    narrower: 'a damaged review file reads as unreadable, so a ferret never builds a task on a pass it cannot show',
  },
});
