/**
 * `GET /v1/ferrets/:ferretId/time`: where ONE ferret's time and token cost went, as a timeline.
 *
 * EVERY MILLISECOND IS COUNTED ONCE. `main` is one unbroken run of spans from the first event to the last (or to now for a
 * live ferret): what the ferret was doing or waiting for. What ran BESIDE it (a command left in the background) is in
 * `beside` and is never added to a total again, so `totals` always adds up to `wallMs`.
 *
 * NOTHING MISSING IS GUESSED. Time no record explains is `none`; a background command whose end nobody recorded has
 * `endKnown: false`; a cost that cannot be priced is `null` with its sentence.
 *
 * WHAT IT CARRIES IS NUMBERS, FIXED WORDS AND THE SHORT NAMES CONTEXT ALREADY SHOWS. No command line, no message text, no path.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';

const Count = z.number().int().nonnegative();
const Ms = z.number().int().nonnegative();

/** What a stretch of time went on. The app owns the words and colours; the order here is the order of a tie. */
export const TIME_KINDS = [
  /** A model request in flight, from what started it to its last record. */
  'model',
  /** Tests, builds, type checks and linters run on this machine. */
  'build',
  /** Watching CI: `gh run watch`, `gh pr checks`, a loop around either. */
  'ci',
  /** A sleep or a wait loop that watches nothing we can name. */
  'sleep',
  /** Every other command, tool and MCP call. */
  'command',
  /** Waiting for another ferret: `fy wait`, or a gap another ferret's message ended. */
  'ferret',
  /** An open question or approval, until it was answered. */
  'you',
  /** Between turns until a person wrote: nothing was asked of them, the ferret was simply idle. */
  'idle',
  /** No record explains it. */
  'none',
] as const;
export const TimeKindSchema = z.enum(TIME_KINDS);
export type TimeKind = z.infer<typeof TimeKindSchema>;

/** The finer word of a command, decided by Conversation's reader from the masked command; only this word leaves it. */
export const TIME_COMMANDS = [
  'test',
  'typecheck',
  'lint',
  'build',
  'install',
  'git',
  'ci',
  'sleep',
  'ferret',
  'search',
] as const;
export const TimeCommandSchema = z.enum(TIME_COMMANDS);

export const TimeSpanSchema = z.strictObject({
  kind: TimeKindSchema,
  /** The ferret did nothing itself: it was between turns, or its call only watched something. Drawn striped. */
  waiting: z.boolean(),
  /** Offsets from `startedAt`. */
  from: Ms,
  to: Ms,
  /** The turn it fell in, from 1; absent before the first. */
  turn: Count.optional(),
  /** The tool's name, and its masked short name (a file's name, a command's first word), exactly as Context shows them. */
  tool: z.string().max(96).optional(),
  target: z.string().max(80).optional(),
  command: TimeCommandSchema.optional(),
  failed: z.literal(true).optional(),
  /** How many failed commands a FOLDED span holds (it is set with `failed`); a span that failed on its own counts one. */
  failures: Count.optional(),
  /** Set when this span stands for several short neighbours of one kind that were too narrow to draw: how many. */
  folded: Count.optional(),
  /** Where its record starts in the transcript: opens the place in the chat. Absent for a gap and a folded span. */
  offset: Count.optional(),
});
export type TimeSpan = z.infer<typeof TimeSpanSchema>;

/** A command left running in the background. `to` is when its end was reported, or the last event when it never was. */
export const TimeBesideSchema = TimeSpanSchema.extend({ endKnown: z.boolean() });
export type TimeBeside = z.infer<typeof TimeBesideSchema>;

/** The four parts a turn's cost is made of, in USD micros. They add up to the turn's `usdMicros`. */
export const TimeCostPartsSchema = z.strictObject({
  /** Context sent again and read from the cache. */
  cached: Count,
  /** Input written to the cache again because a long wait let it expire (Context's `ttl-gap` miss). */
  rebuilt: Count,
  /** All other new input. */
  fresh: Count,
  output: Count,
});
export type TimeCostParts = z.infer<typeof TimeCostPartsSchema>;

export const TimeTurnSchema = z.strictObject({
  n: Count,
  from: Ms,
  to: Ms,
  calls: Count,
  model: z.string().nullable(),
  usdMicros: Count.nullable(),
  parts: TimeCostPartsSchema.nullable(),
  /** Why the cost is null, or covers only some of the turn's calls. */
  why: z.string().optional(),
  offset: Count.optional(),
});
export type TimeTurn = z.infer<typeof TimeTurnSchema>;

/**
 * One cell of the exact sum: the time and the number of stretches the ferret spent on (kind, waiting, command word, tool, masked
 * target), kept BEFORE any folding, so the cells add up to the totals. At most TIME_LIMITS.breakdown cells: what a ferret touched
 * beyond its 200 largest names is poured into one `other` cell per (kind, waiting), exact in time and count and said so. The sum is exact; a
 * named cell is "at least this much" once an `other` cell of its kind exists (what was poured never comes back).
 */
export const TimeBreakdownRowSchema = z.strictObject({
  kind: TimeKindSchema,
  waiting: z.boolean(),
  command: TimeCommandSchema.optional(),
  tool: z.string().max(96).optional(),
  target: z.string().max(80).optional(),
  /** Stands for every name beyond the largest 200 over all kinds: no tool, no target, no command. */
  other: z.literal(true).optional(),
  ms: Ms,
  /** How many stretches were written down (a call that went on across a seam counts once). */
  count: Count,
});
export type TimeBreakdownRow = z.infer<typeof TimeBreakdownRowSchema>;

/** The most spans, background commands and turns one answer carries; a narrower window shows what was folded. */
export const TIME_LIMITS = {
  spans: 1_500,
  beside: 300,
  turns: 1_000,
  longestWaits: 10,
  /** 200 named cells, at most one "other" and one unnamed cell per (kind, waiting): 9 kinds, 2 states. */
  breakdown: 236,
} as const;

export const TimeAnalysisSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  computedAt: InstantSchema,
  /** `read`: every byte was read. `partial` and `unreadable` say why in `note`. */
  status: z.enum(['read', 'partial', 'unreadable']),
  note: z.string().optional(),
  /**
   * WHAT was cut short, when `status` is not `read` (empty when it is): `time` is the timeline (its end was not read, so the
   * last stretch is missing), `cost` is the price (Context's read stopped or doubts its own accounting, so `cost` is a floor or
   * unknown) and `turns` is the turn list (only the newest are listed; the time and the totals are whole).
   */
  cut: z.array(z.enum(['time', 'cost', 'turns'])).readonly(),
  startedAt: InstantSchema.nullable(),
  wallMs: Ms,
  /** The last span is still running: its end is `computedAt`. */
  live: z.boolean(),
  /** How many ferrets run under this one (any depth). Only a number: the page offers the Pack view when it is above 0. */
  helpers: Count,
  /**
   * The part of the timeline to look at, as offsets from `startedAt`. `main`, `beside` and `turns` carry every item that TOUCHES it,
   * UNCUT (its true from, to and length; the chart clips); only `totals` are cut to it, and add up to `to - from`.
   */
  window: z.strictObject({ from: Ms, to: Ms }),
  /** Adds up to the window (`wallMs` when it is the whole timeline), largest first. */
  totals: z.array(z.strictObject({ kind: TimeKindSchema, waiting: z.boolean(), ms: Ms })).readonly(),
  /**
   * The exact sum by what the ferret did, largest first. ONLY WHEN ASKED (`?breakdown=1`): it is the biggest part of an answer and a
   * page that is not drawing it never needs it. It covers the WHOLE timeline whatever the window is: its cells add up to
   * `wallMs` (and to `totals` when the window is the whole timeline), because a folded span cannot say what it held.
   */
  breakdown: z.array(TimeBreakdownRowSchema).max(TIME_LIMITS.breakdown).readonly().optional(),
  main: z.array(TimeSpanSchema).max(TIME_LIMITS.spans).readonly(),
  beside: z.array(TimeBesideSchema).max(TIME_LIMITS.beside).readonly(),
  besideTotal: Count,
  longestWaits: z.array(TimeSpanSchema).max(TIME_LIMITS.longestWaits).readonly(),
  /** Priced as Context prices them, newest last; `turnsTotal` counts them all. */
  turns: z.array(TimeTurnSchema).max(TIME_LIMITS.turns).readonly(),
  turnsTotal: Count,
  cost: z.strictObject({
    usdMicros: Count,
    parts: TimeCostPartsSchema,
    unpricedCalls: Count,
    why: z.string().optional(),
  }),
});
export type TimeAnalysis = z.infer<typeof TimeAnalysisSchema>;
