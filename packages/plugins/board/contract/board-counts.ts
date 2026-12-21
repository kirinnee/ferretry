import { NonNegativeIntegerSchema } from '@ferretry/std';
import { z } from 'zod';

/** The header's counts, over the whole board the query scoped (not just this page). */
export const BoardCountsSchema = z.strictObject({
  /** Tasks in the same scope hidden by the public-only view, over the whole result, never one page. */
  privateHidden: NonNegativeIntegerSchema,
  closedHidden: NonNegativeIntegerSchema,
  stale: NonNegativeIntegerSchema,
  orphaned: NonNegativeIntegerSchema,
  active: NonNegativeIntegerSchema,
});
export type BoardCounts = z.infer<typeof BoardCountsSchema>;
