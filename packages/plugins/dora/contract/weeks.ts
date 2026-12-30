/**
 * `GET /v1/dora/tasks/:taskId/weeks`: HOW THE LAST WEEKS WENT in the project this task is in: how many wishes were finished, how many of them the owner
 * said yes to, how long a wish took from the owner's words to its end, how often one came back, and how long a repair took.
 *
 * A wish is a public task (one the owner asked for) that is part of no other one and was not dropped. Its start and its end are the ones its own page says (`wish.ts`), so a figure here
 * is never another one there. A week is seven days back from now, so no time zone cuts it. Money is on the task's page only: adding up every
 * ferret of every task reads too much for a page.
 */
import { z } from 'zod';

const Ms = z.number().int().nonnegative();
const Count = z.number().int().nonnegative();
const Instant = z.iso.datetime({ offset: true });

export const WEEKS_LIMITS = { weeks: 8, slowest: 3 } as const;

export const WeekSchema = z.strictObject({
  from: Instant,
  to: Instant,
  /** The wishes that ended in it, and how many of them have the owner's own yes. */
  finished: Count,
  approved: Count,
  /** Half of them took no longer than this; `null` when none ended. */
  medianMs: Ms.nullable(),
  /** The wishes that went back at least once after they were built. */
  cameBack: Count,
  /** The repairs (tasks of kind bug) among them, and what half of those took at most. */
  repairs: Count,
  repairMedianMs: Ms.nullable(),
  /** The ones that took longest, longest first. */
  slowest: z
    .array(z.strictObject({ id: z.string().min(1).max(16), title: z.string(), ms: Ms }))
    .max(WEEKS_LIMITS.slowest)
    .readonly(),
});
export type Week = z.infer<typeof WeekSchema>;

export const WeeksSchema = z.strictObject({
  v: z.literal(1),
  project: z.string().min(1),
  computedAt: Instant,
  /** The newest first. */
  weeks: z.array(WeekSchema).max(WEEKS_LIMITS.weeks).readonly(),
  /** What is not in these figures and why, in whole sentences. */
  notes: z.array(z.string().min(1)).max(4).readonly(),
});
export type Weeks = z.infer<typeof WeeksSchema>;
