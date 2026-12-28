/**
 * WHAT A PLAN OF THE WORK SAYS, as the route answers and `fy board plan` reads it (Work 5.0 wiring E5).
 *
 * The plan is a reading, never an order: `assign` and `preempt` name what the scheduler WOULD start or pause, and nothing in
 * this build acts on them unless `work.dispatch` is on (E6; off by default). `stalled` and `failed` are also written onto the tasks by the planning tick;
 * a preview changes none and reports what the next tick WOULD change (`failed`, `stalled`, `resumed`, `kept`).
 */
import { z } from 'zod';
import { CardIdSchema } from './refs.ts';

const TaskIdList = z.array(CardIdSchema);

/**
 * WHY A TASK WAITS, as a code a reader can switch on (the sentence beside it is for people). The scheduler's own type is derived from
 * this one, so a code the scheduler emits can never be one the route refuses.
 *   capacity     a project or machine cap is full
 *   spend        a spend limit would be passed
 *   no-price     a spend limit applies and a ferret of today has no known price, so the limit cannot be checked
 *   no-capacity  the project has no capacity entry
 *   lead         nothing here can start its rounds or timer yet (a make or watch task nobody holds): it takes no place
 */
export const StalledCodeSchema = z.enum(['capacity', 'spend', 'no-price', 'no-capacity', 'lead', 'unit', 'start']);
export type StalledCode = z.infer<typeof StalledCodeSchema>;

export const WorkPlanSchema = z.strictObject({
  assign: z.array(
    z.strictObject({
      card: CardIdSchema,
      to: z.enum(['helper', 'lead']),
      frees: z.number().int().positive().optional(),
    }),
  ),
  stalled: z.array(z.strictObject({ card: CardIdSchema, code: StalledCodeSchema, why: z.string() })),
  failed: z.array(z.strictObject({ card: CardIdSchema, why: z.literal('deadline passed') })),
  preempt: z.array(z.strictObject({ pause: CardIdSchema, for: CardIdSchema })),
});
export type WorkPlanWire = z.infer<typeof WorkPlanSchema>;

/** The ferrets of today, under a limit that applies, whose cost nobody can state: `ferrets` names the first of them, `count` counts them all. */
export const NoPriceTodaySchema = z.strictObject({
  count: z.number().int().positive(),
  ferrets: z.array(z.strictObject({ ferret: z.string().min(1), model: z.string().min(1).optional() })),
  /** A price for its model is all that every one of them lacks: prices typed in by the owner end it. */
  onlyPricesMissing: z.literal(true).optional(),
  /** How many others are known only as "at least" and count as the most they can be. */
  uncertain: z.number().int().nonnegative(),
});
export type NoPriceToday = z.infer<typeof NoPriceTodaySchema>;

export const WorkPlanReportSchema = z.strictObject({
  /** When the plan was made (the daemon's clock). */
  at: z.string(),
  /** Whether the planning tick acts on this plan (`work.dispatch` in board.yaml): `off` is the default, and a tick then starts, stops and orders nothing. */
  dispatchMode: z.enum(['off', 'on']).default('off'),
  /** `null` when the board could not be read as a schedule: the sentence is in `problem`. */
  plan: WorkPlanSchema.nullable(),
  problem: z.string().optional(),
  /** A spend limit is set and today's spend could not be read: the plan was made without that figure. */
  spendUnread: z.literal(true).optional(),
  /** Dispatch is on, a spend limit applies and a ferret has no known price: nothing starts by itself there until the owner says go on for today. */
  noPrice: NoPriceTodaySchema.optional(),
  /** Stalled tasks left stalled because a spend limit applies and today's spend is unknown (a stall is never cleared on a guess). Said by a tick and by a preview alike. */
  kept: TaskIdList.default([]),
  /** The rows the sweep fails: written by a tick, the dry run of it in a preview ("would fail"). */
  failed: TaskIdList,
  /** The tasks the pass stalls: written by a tick, the ones the next tick WOULD stall in a preview. */
  stalled: TaskIdList,
  /** The stalled tasks the pass sends back: written by a tick, the ones the next tick WOULD resume in a preview. */
  resumed: TaskIdList,
  refused: z.array(z.strictObject({ task: CardIdSchema, why: z.string() })),
  /** The dispatcher's decisions this pass committed (a tick) or would commit (a preview): one durable intent per task, each executed by the reconciler (E6h-v2). */
  intents: z
    .array(z.strictObject({ task: CardIdSchema, kind: z.enum(['start', 'continue', 'lead', 'stop', 'hand-back']) }))
    .default([]),
  /** A ready step whose unit's idle agent takes it (W1): no new ferret and no new place. */
  continues: z.array(z.strictObject({ task: CardIdSchema, ferret: z.string().min(1) })).default([]),
  /** Projects this pass left alone (nothing started, stalled or resumed there; the sweep still fails an overdue task there), each with why: one project never stops the others. */
  closed: z.array(z.strictObject({ project: z.string(), why: z.string() })).default([]),
});
export type WorkPlanReport = z.infer<typeof WorkPlanReportSchema>;
