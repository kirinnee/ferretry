/**
 * WHAT A PLAN OF THE WORK SAYS, as the route answers and `fy board plan` reads it (Work 5.0 wiring E5).
 *
 * The plan is a reading, never an order: `assign` and `preempt` name what the scheduler WOULD start or pause, and nothing in
 * this build acts on them (dispatch is E6). `stalled` and `failed` are also written onto the tasks by the planning tick;
 * the lists in `wrote` say which tasks a tick changed (a preview changes none).
 */
import { z } from 'zod';
import { CardIdSchema } from './refs.ts';

const TaskIdList = z.array(CardIdSchema);

export const WorkPlanSchema = z.strictObject({
  assign: z.array(z.strictObject({ card: CardIdSchema, to: z.enum(['helper', 'lead']) })),
  stalled: z.array(
    z.strictObject({ card: CardIdSchema, code: z.enum(['capacity', 'spend', 'no-capacity']), why: z.string() }),
  ),
  failed: z.array(z.strictObject({ card: CardIdSchema, why: z.literal('deadline passed') })),
  preempt: z.array(z.strictObject({ pause: CardIdSchema, for: CardIdSchema })),
});
export type WorkPlanWire = z.infer<typeof WorkPlanSchema>;

export const WorkPlanReportSchema = z.strictObject({
  /** When the plan was made (the daemon's clock). */
  at: z.string(),
  /** `null` when the board could not be read as a schedule: the sentence is in `problem`. */
  plan: WorkPlanSchema.nullable(),
  problem: z.string().optional(),
  /** A spend limit is set and today's spend could not be read: the plan was made without that figure. */
  spendUnread: z.literal(true).optional(),
  /** What the pass wrote: tasks it marked failed or stalled, and stalled ones it released. Empty for a preview. */
  /** Stalled tasks left stalled because a spend limit applies and today's spend is unknown (a stall is never cleared on a guess). */
  kept: TaskIdList.default([]),
  failed: TaskIdList,
  stalled: TaskIdList,
  resumed: TaskIdList,
  refused: z.array(z.strictObject({ task: CardIdSchema, why: z.string() })),
  /** Projects this pass left alone (nothing started, stalled or resumed there; the sweep still fails an overdue task there), each with why: one project never stops the others. */
  closed: z.array(z.strictObject({ project: z.string(), why: z.string() })).default([]),
});
export type WorkPlanReport = z.infer<typeof WorkPlanReportSchema>;
