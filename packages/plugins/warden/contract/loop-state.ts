import { z } from 'zod';

/** Bounded notification evidence, never a recovery intent or a copy of a tool's error. */
export const LoopNoteSchema = z.strictObject({
  key: z.string().regex(/^[a-f0-9]{64}$/u),
  generation: z.number().int().nonnegative(),
  turnId: z.string().min(1).max(256),
  firstId: z.string().min(1).max(256),
  firstCallId: z.string().min(1).max(256),
  cursor: z.string().min(1).max(256),
  hash: z.string().regex(/^[a-f0-9]{64}$/u),
  step: z.string().max(64),
  count: z.number().int().min(5),
  since: z.string().datetime(),
  told: z.boolean(),
});
export type LoopNote = z.infer<typeof LoopNoteSchema>;
