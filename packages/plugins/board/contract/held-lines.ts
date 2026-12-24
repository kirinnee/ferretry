/**
 * WHAT THE OWNER DECIDED ABOUT A PLAN WHILE THE FERRET OF ITS TASK WAS STOPPED (`state/board/held-lines.json`). The words wait here until it runs again,
 * by whatever way: a line the board sends reaches a stopped ferret as the owner's own message and starts it, which an answer to a plan is not.
 */
import { InstantSchema, PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { CardIdSchema } from './refs.ts';

export const HeldLineSchema = z.strictObject({
  task: CardIdSchema,
  version: PositiveIntegerSchema,
  verb: z.enum(['approve', 'change']),
  line: z.string().min(1).max(4000),
  /** The line's name in Asks' outbox: the same one is never delivered twice. */
  sendId: z.string().min(1).max(200),
  /** Whether the answer came from a device that may start a ferret (or one Asks knew nothing about). */
  wakes: z.boolean(),
  /** What the owner was asked about it last: one trouble is one question. */
  asked: z.strictObject({ key: z.string().min(1).max(200), code: z.string(), at: InstantSchema.optional() }).optional(),
  /** When the owner pressed Start. */
  pressed: InstantSchema.optional(),
  /** The owner leaves its ferret stopped: nobody is asked again, and the line still waits for it. */
  left: z.literal(true).optional(),
});
export type HeldLine = z.infer<typeof HeldLineSchema>;

export const HeldLinesFileSchema = z.strictObject({
  format: z.literal(1),
  lines: z.array(HeldLineSchema),
  /** Whether Asks says of a device's answer if it may start ferrets: without that no press on Start could count. */
  devicesKnown: z.boolean().optional(),
});
export type HeldLinesFile = z.infer<typeof HeldLinesFileSchema>;
