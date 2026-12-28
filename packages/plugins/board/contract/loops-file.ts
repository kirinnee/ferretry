import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BoardInstantSchema, TASK_ID_PATTERN } from './refs.ts';

/** The one line of why, and the owner's own words: short, so a file of decisions stays small. */
const WHY_MAX = 300;
const WORDS_MAX = 500;

/** One task's decision: loop or no loop, who decided it and why. */
const LoopDecisionSchema = z.strictObject({
  loop: z.enum(['yes', 'no']),
  why: z.string().min(1).max(WHY_MAX),
  by: z.enum(['ferret', 'owner']),
  /** The owner's words, when `by` is `owner` and he said them. */
  words: z.string().min(1).max(WORDS_MAX).optional(),
  at: BoardInstantSchema,
});
export type LoopDecision = z.infer<typeof LoopDecisionSchema>;

/**
 * `state/board/loops.json`: what an older build decided for a task at its triage, a LOOP (rounds) or its ferret's own checks. Nothing asks for it and
 * nothing writes it any more; it is read for the tasks that still carry an answer (`loop-stands.ts`), and the file stays as it is.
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
