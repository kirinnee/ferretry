/**
 * CLOSING A TOPIC: the owner's `POST /v1/topics/:id/close` (with the reason, if they give one) and `POST /v1/topics/:id/open` (no body).
 * Strict, since it is written. Only the owner closes or opens a topic; the daemon refuses anyone else with the sentence.
 */
import { z } from 'zod';

/** The longest reason a close carries: one short line the ferret is told. */
export const TOPIC_CLOSE_WHY_LIMIT = 400;

export const TopicCloseSchema = z.strictObject({ why: z.string().max(TOPIC_CLOSE_WHY_LIMIT).optional() });
export type TopicClose = z.infer<typeof TopicCloseSchema>;

/**
 * THE LINES OF WHAT FERRETS TIDIED UP (`GET /v1/tidy`): one line per close, delete or join a ferret did by itself, newest first, with Undo there
 * for 30 days. `live` says Undo can still take it back now. Names and numbers only: no word of a topic or item beyond its title.
 */
export const TidyLineSchema = z.looseObject({
  id: z.number().int(),
  /** The topic or item that was tidied, as `A12`. */
  ask: z.string().min(1),
  title: z.string(),
  kind: z.enum(['closed', 'deleted', 'joined']),
  what: z.enum(['topic', 'item']),
  /** For a join: where it went, as `A9`. */
  into: z.string().optional(),
  byName: z.string().min(1),
  why: z.string().optional(),
  at: z.string().min(1),
  until: z.string().min(1),
  /** Undo is there now: not taken back, not past its day, and the thing not written since. */
  live: z.boolean(),
  undoneAt: z.string().optional(),
});
export type TidyLineView = z.infer<typeof TidyLineSchema>;
export const TidyLinesSchema = z.looseObject({
  lines: z.array(TidyLineSchema),
  /** Only on a read for one ferret (`?ferret=`): how many more lines than were sent there are. */
  more: z.number().int().nonnegative().optional(),
});
export type TidyLinesView = z.infer<typeof TidyLinesSchema>;
