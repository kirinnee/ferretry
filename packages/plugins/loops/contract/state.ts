import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * `state/loops/loops.sqlite`: loops, runs and cursors (PLAN §2.3), on the kernel's worker-db. `schema: 1`, no migration.
 * `store: 'sqlite'` and not a cache: a wiped cache would lose the request log and the outbox.
 */
export const LOOPS_STORE = defineState({ name: 'loops', path: 'loops.sqlite', store: 'sqlite', format: 1 });

/** One wake that was sent (or is about to be): when, and the tick it answers (so a retried tick is counted once). */
const WakeStampSchema = z.strictObject({
  at: z.number().int().min(0),
  tick: z.number().int().min(0),
  /** The reason said before this wake: a retry of the same tick decides again from it, so the reservation and the reason are one fact. */
  prev: z.string().max(300).optional(),
  /** The delivery is not settled (it has neither arrived nor been given up): it counts in full, however old, and every try sets `at` to now. */
  pending: z.literal(true).optional(),
});

/**
 * What the wake limit knows about ONE start of a watch (its stored generation). `limit` is absent while the default stands;
 * `endFilled` says the end was filled in (7 days) because none was given; `reported` is the reason last said to the ferret
 * (cleared by a quiet check); `wakes` are the wakes of the last 24 hours; `limitStopped` is the mark of a stop by the limit.
 */
export const WatchWakeEntrySchema = z.strictObject({
  generation: z.number().int().min(1),
  limit: z.number().int().min(1).max(1000).optional(),
  endFilled: z.literal(true).optional(),
  reported: z.string().max(300).optional(),
  wakes: z.array(WakeStampSchema).max(1000),
  /** The latest time this file has seen: a clock that goes back never gives wakes back (a jump forward is accepted, see `reserveWake`). */
  seenAt: z.number().int().min(0).optional(),
  limitStopped: z.strictObject({ at: z.number().int().min(0), limit: z.number().int().min(1) }).optional(),
});
export type WatchWakeEntry = z.infer<typeof WatchWakeEntrySchema>;

export const WatchWakesFileSchema = z.strictObject({ watches: z.record(z.string(), WatchWakeEntrySchema) });
export type WatchWakesFile = z.infer<typeof WatchWakesFileSchema>;
export const EMPTY_WATCH_WAKES: WatchWakesFile = Object.freeze({ watches: Object.freeze({}) });

/**
 * `state/loops/watch-wakes.json`: how often each watch may wake its ferret and what it already said. It is a SEPARATE small file
 * on purpose: `loops.sqlite` and the two JSON documents in it are strict, so a table, a column or a key added there would make the
 * build before this one call the owner's whole store damaged; this file is one that build never opens. Written BEFORE a wake is
 * sent (a crash then counts one wake too many, never one too few). At most 200 watches, each holding the last 24 hours.
 */
export const WATCH_WAKES_STATE = defineState({
  name: 'watch-wakes',
  path: 'watch-wakes.json',
  store: 'json',
  maxBytes: 8 * 1024 * 1024,
  format: 1,
  schema: WatchWakesFileSchema,
});
