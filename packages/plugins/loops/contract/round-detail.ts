/** The task detail's Loops-owned read. These are current runner facts, never an app reclassification of history. */
import { z } from 'zod';
import { FindingSchema } from './round/finding.ts';
import { BreakerTripSchema, OWNER_CHOICES } from './round/breaker.ts';
import { ShaSchema } from './round/judge.ts';
import { RoundStateSchema, RoundTaskSchema, VerdictAtSchema } from './rounds.ts';
import { RoundRunStateSchema } from './round-run.ts';
import { STEP_BACK_DECISIONS } from './round/step-back.ts';
import { WatchRowSchema } from './watch-wire.ts';

const JudgeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('pass') }),
  // The last recorded "another round" (its round and head) while the run's current round reports its own wait state in `waiting`.
  z.strictObject({
    outcome: z.literal('another-round'),
    reasons: z.array(z.string()),
    round: z.number().int().positive(),
    head: ShaSchema,
    waiting: z.string(),
  }),
  z.strictObject({ outcome: z.literal('stop'), reason: BreakerTripSchema }),
  z.strictObject({ outcome: z.literal('waiting'), reason: z.string() }),
  z.strictObject({ outcome: z.literal('stopped'), reason: z.string() }),
  z.strictObject({ outcome: z.literal('tripped'), reason: z.string() }),
]);

export const RoundDetailSchema = z.strictObject({
  task: RoundTaskSchema,
  run: z.strictObject({ state: RoundRunStateSchema, reason: z.string().nullable() }).nullable(),
  round: z
    .strictObject({
      n: z.number().int().positive(),
      state: RoundStateSchema,
      headSha: ShaSchema.nullable(),
      visit: z.number().int().min(0),
      missed: z.boolean(),
      total: z.number().int().positive(),
    })
    .nullable(),
  verdicts: z.array(VerdictAtSchema),
  needs: z.array(FindingSchema),
  verify: z.array(FindingSchema),
  notes: z.array(FindingSchema),
  rulings: z.number().int().min(0),
  judge: JudgeSchema.nullable(),
  headStatus: z.string().nullable().default(null),
  breaker: z
    .strictObject({
      choices: z.array(z.strictObject({ choice: z.enum(OWNER_CHOICES), label: z.string(), description: z.string() })),
      askKey: z.string(),
      askId: z.string().nullable(),
      /** How the owner frees a HELD (stalled) task: the answer records the choice, this command lifts the hold. `null` when the trip holds nothing. */
      hold: z.string().nullable().default(null),
    })
    .nullable(),
  /** The run's one design review (step back after round 3), once its reviewer answered: what the card shows beside the rounds. */
  stepBack: z
    .strictObject({
      afterRound: z.number().int().positive(),
      decision: z.enum(STEP_BACK_DECISIONS),
      invariant: z.string().min(1),
      why: z.string().min(1),
    })
    .nullable()
    .default(null),
  watch: WatchRowSchema.nullable(),
});
export type RoundDetail = z.infer<typeof RoundDetailSchema>;
