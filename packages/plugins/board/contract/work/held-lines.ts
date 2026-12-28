/**
 * WHAT THE OWNER DECIDED ABOUT A PLAN WHILE THE FERRET OF ITS TASK WAS STOPPED (`state/board/held-lines.json`). The words wait here until it runs again,
 * by whatever way: a line the board sends reaches a stopped ferret as the owner's own message and starts it, which an answer to a plan is not.
 */
import { InstantSchema, PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { CardIdSchema } from '../refs.ts';

/** The longest line that can wait. */
export const MAX_HELD_LINE = 4000;

export const HeldLineSchema = z.strictObject({
  task: CardIdSchema,
  version: PositiveIntegerSchema,
  verb: z.enum(['approve', 'change']),
  line: z.string().min(1).max(MAX_HELD_LINE),
  /** The line's name in Asks' outbox: the same one is never delivered twice. */
  sendId: z.string().min(1).max(200),
  /** What the owner was asked about it last: one trouble is one question. */
  asked: z.strictObject({ key: z.string().min(1).max(200), code: z.string(), at: InstantSchema.optional() }).optional(),
});
export type HeldLine = z.infer<typeof HeldLineSchema>;

export const HeldLinesFileSchema = z.strictObject({
  format: z.literal(1),
  lines: z.array(HeldLineSchema),
});
export type HeldLinesFile = z.infer<typeof HeldLinesFileSchema>;
