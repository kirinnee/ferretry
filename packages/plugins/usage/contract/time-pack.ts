/**
 * `GET /v1/ferrets/:ferretId/time/pack`: a lead and everything under it, one lane per ferret on one clock.
 *
 * A lane is placed by its OWN first event against the pack's earliest one. Its `totals` are exact (from the ferret's own fold)
 * and add up to `to - from`; its `spans` are that fold drawn in at most {@link TIME_PACK_LIMITS}.lanePieces pieces. Folding goes
 * strictly first (waiting is not joined with working); a lane still over its share is folded the way Time folds (the longest kind
 * wins). It never loses a failure. What a limit left out says so (`status`, `cut`), never a guess.
 *
 * NUMBERS AND FIXED WORDS ONLY, and the names Ferrets already shows. No command, message text or path. A ferret sees only its
 * own lineage here, and no count of anything outside it.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';
import { TIME_LIMITS, TimeBreakdownRowSchema, TimeKindSchema } from './time.ts';

const Id = FerretIdSchema;
const Count = z.number().int().nonnegative();
const Ms = z.number().int().nonnegative();

export const TIME_PACK_LIMITS = { lanes: 40, spans: 3_000, lanePieces: 300, breakdownNamed: 32 } as const;

/** One bar of a lane: offsets in ms from the PACK's start. Neighbours too thin to draw are folded. */
export const PackSpanSchema = z.strictObject({
  kind: TimeKindSchema,
  waiting: z.boolean(),
  from: Ms,
  to: Ms,
  failed: z.literal(true).optional(),
  /** How many failed commands the span holds, set with `failed`. */
  failures: Count.optional(),
});

export const PackLaneSchema = z.strictObject({
  ferret: Id,
  /** Absent for the root. */
  parent: Id.optional(),
  depth: Count,
  name: z.string().min(1),
  title: z.string().min(1).optional(),
  live: z.boolean(),
  /** `read`, or why its picture is short: `partial` = its END was not read; `unread` = the limit came first; `unreadable` = no transcript. */
  status: z.enum(['read', 'partial', 'unread', 'unreadable']),
  /** null when nothing of it was read: no bar is drawn and no time is counted. */
  from: Ms.nullable(),
  to: Ms.nullable(),
  spans: z.array(PackSpanSchema).readonly(),
  /** Exact, from its own fold; add up to `to - from`. */
  totals: z.array(z.strictObject({ kind: TimeKindSchema, waiting: z.boolean(), ms: Ms })).readonly(),
  /**
   * The same exact sum as Time's `breakdown`, ONLY WHEN ASKED (`?breakdown=1`) and in at most {@link TIME_PACK_LIMITS}.breakdownNamed
   * named cells a lane (the rest in one `other` cell per kind, still adding up); its cells add up to the lane's length.
   */
  breakdown: z.array(TimeBreakdownRowSchema).max(TIME_LIMITS.breakdown).readonly().optional(),
  /** Context's own figure for this ferret. null = not known, with `costWhy`; a number with `costWhy` is a floor. */
  usdMicros: Count.nullable(),
  costWhy: z.string().optional(),
});
export type PackLane = z.infer<typeof PackLaneSchema>;

/**
 * What Ferrets KNOWS happened between two ferrets of the pack, oldest first: `started` (parent to helper, its creation) and
 * `finished` (helper to parent, only when it said `signal done`: finishedAt). No message text, no guess at what was in it.
 */
export const PackHandoffSchema = z.strictObject({ kind: z.enum(['started', 'finished']), from: Id, to: Id, at: Ms });

export const TimePackSchema = z.strictObject({
  v: z.literal(1),
  ferret: Id,
  computedAt: InstantSchema,
  startedAt: InstantSchema.nullable(),
  wallMs: Ms,
  /** Tree order: a helper right under the ferret that started it, oldest first. */
  lanes: z.array(PackLaneSchema).max(TIME_PACK_LIMITS.lanes).readonly(),
  /** All the caller may read, shown or not. */
  lanesTotal: Count,
  /** Among the lanes shown. */
  handoffs: z.array(PackHandoffSchema).readonly(),
  cut: z.array(z.enum(['lanes', 'time', 'cost'])).readonly(),
  note: z.string().optional(),
});
export type TimePack = z.infer<typeof TimePackSchema>;
