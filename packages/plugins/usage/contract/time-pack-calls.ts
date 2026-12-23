/**
 * `GET /v1/ferrets/:ferretId/time/pack/calls`: what ran INSIDE the shell commands of a lead and everything under it, added up
 * (the Command tree of `time-calls.ts`, over a whole pack).
 *
 * The tree is the exact sum of the runs of every ferret that was read, cut once at the end (never a sum of trees that were already
 * cut). What the pack's limits left out is counted in `ferrets` and said in `note`, never guessed. A ferret sees only its own
 * lineage here, and no count of anything outside it.
 *
 * NUMBERS AND FIXED WORDS ONLY: no ferret name, command line, argument or path.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';
import { CommandTreeSchema, TimeCallsSchema } from './time-calls.ts';

const Count = z.number().int().nonnegative();

export const TimePackCallsSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  computedAt: InstantSchema,
  /** One of the ferrets read is still running: the page reads again every few seconds; a pack that stopped, rarely. */
  live: z.boolean(),
  /** What ran inside the commands, by kind, over every ferret that was read. Empty when none had a tree. */
  tree: CommandTreeSchema,
  /**
   * Of the ferrets in the pack the caller may read: `total` of them, `shown` of those within the pack's limit of 40 (the lead, the
   * ones still running, the longest alive). Of the shown: `read` to the end, `partial` read in part, `unread` not reached (a read
   * limit), `unreadable`; and `noReadings`, read but with shell runs the meter has no numbers for.
   */
  ferrets: z.strictObject({
    total: Count,
    shown: Count,
    read: Count,
    partial: Count,
    unread: Count,
    unreadable: Count,
    noReadings: Count,
  }),
  /** `on`: the meter answered for at least one ferret. `off`: it answered for none, and `why` says so. */
  meter: TimeCallsSchema.shape.meter,
  note: z.string().optional(),
});
export type TimePackCalls = z.infer<typeof TimePackCallsSchema>;
