/**
 * WHAT THE OWNER SEES OF ONE TASK'S REBUILD LOOP (`GET /v1/rounds/:task/loop`): rounds as groups, the seats in each, what each
 * round decided and the small notes. A fact that is not known is `null` and the screen says "not known": never a 0, because a
 * 0 reads as "cost nothing" or "an empty context".
 */
import { z } from 'zod';
import { RoundStateSchema, RoundTaskSchema } from './rounds.ts';
import { RoundRunStateSchema } from './round-run.ts';
import { ShaSchema } from './round/judge.ts';

/** The seats the owner sees, in the words of the loop (`rebuild/seats.ts` names the stored ones). */
export const LOOP_SEATS = ['builder', 'reviewer', 'dampener', 'checkpointer', 'redesign'] as const;
export const LoopSeatSchema = z.enum(LOOP_SEATS);
export type LoopSeatKind = z.infer<typeof LoopSeatSchema>;

const Count = z.number().int().nonnegative();

export const LoopSeatReadSchema = z.strictObject({
  role: LoopSeatSchema,
  /** The focus areas a reviewer looked at (`edge-cases, data`); `null` for every other seat. */
  area: z.string().nullable(),
  ferret: z.string().min(1),
  /** The model it runs, as Ferrets names it; `null` when it cannot be read. */
  model: z.string().nullable(),
  /** When its ferret began (epoch ms) and ended; `to` is `null` while it runs. */
  from: Count,
  to: Count.nullable(),
  /** In the machine's start line: what it waits for, in a person's words. Waiting is not counted in its minutes. */
  waiting: z.string().nullable(),
  tokens: z.strictObject({ input: Count, cached: Count, output: Count }).nullable(),
  /** Whole USD micros at list prices; `null` when no price is known for it. */
  usdMicros: Count.nullable(),
  /** The fullest its context got: tokens, and the window when it is known. */
  context: z.strictObject({ tokens: Count, window: Count.nullable() }).nullable(),
  /** Usage has read this ferret only in part (still being read, or cut by a limit): its figures are a floor, never the whole. */
  partial: z.boolean(),
});
export type LoopSeatRead = z.infer<typeof LoopSeatReadSchema>;

export const LoopRoundReadSchema = z.strictObject({
  n: z.number().int().positive(),
  state: RoundStateSchema,
  head: ShaSchema.nullable(),
  seats: z.array(LoopSeatReadSchema),
  /** What the round decided, in one line each: the builder's sends back, the weighing, the two late checks. */
  decided: z.array(z.string()),
});
export type LoopRoundRead = z.infer<typeof LoopRoundReadSchema>;

export const LoopReadSchema = z.strictObject({
  task: RoundTaskSchema,
  /** `null`: no run of the rebuild loop is on this task. */
  run: z
    .strictObject({ state: RoundRunStateSchema, reason: z.string().nullable(), of: z.number().int().positive() })
    .nullable(),
  rounds: z.array(LoopRoundReadSchema),
  /** The small notes of the last weighing, one line each. */
  notes: z.array(z.string()),
});
export type LoopRead = z.infer<typeof LoopReadSchema>;
