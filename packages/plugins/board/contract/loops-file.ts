import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BoardInstantSchema, TASK_ID_PATTERN } from './refs.ts';

/** The one line of why, and the owner's own words: short, so a file of decisions stays small. */
const WHY_MAX = 300;
const WORDS_MAX = 500;

/** What a ferret says at triage: loop or no loop, why, and (when the owner said it) his own words. */
export const LoopAnswerSchema = z.strictObject({
  answer: z.enum(['yes', 'no']),
  why: z.string().trim().min(1).max(WHY_MAX),
  /** The owner's own words when he said it: from then on no ferret can turn the answer round without new words of his. */
  said: z.string().trim().min(1).max(WORDS_MAX).optional(),
});
export type LoopAnswer = z.infer<typeof LoopAnswerSchema>;

/** One task's decision: loop or no loop, who decided it and why. */
export const LoopDecisionSchema = z.strictObject({
  loop: z.enum(['yes', 'no']),
  why: z.string().min(1).max(WHY_MAX),
  by: z.enum(['ferret', 'owner']),
  /** The owner's words, when `by` is `owner` and he said them. */
  words: z.string().min(1).max(WORDS_MAX).optional(),
  at: BoardInstantSchema,
});
export type LoopDecision = z.infer<typeof LoopDecisionSchema>;

/**
 * `state/board/loops.json`: whether a task is built by a LOOP (rounds) or by its ferret's own checks, kept apart from the task so the
 * task's own shape does not move. Written only at triage, read by the one question "does this task need rounds" (`review-gate.ts`).
 * A task with no row is as it was before: a make task that is not quick needs a passed review.
 */
const LoopsFileSchema = z.strictObject({
  format: z.literal(1),
  tasks: z.record(z.string().regex(TASK_ID_PATTERN), LoopDecisionSchema),
});
export type LoopsFile = z.infer<typeof LoopsFileSchema>;

/** The declaration of that file. A damaged file reads as unreadable, so the review is asked for as before (never "no loop" by a damaged file). */
export const LOOPS = defineState({
  name: 'loops',
  path: 'loops.json',
  store: 'json',
  format: 1,
  schema: LoopsFileSchema,
  maxBytes: 4_194_304,
  onDamaged: {
    narrower: 'a damaged loop file reads as unreadable, so a ferret never skips a review on a decision it cannot show',
  },
});
