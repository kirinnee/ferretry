/**
 * `GET /v1/dora/tasks/:taskId`: how long ONE WISH took, from the owner's words to the owner's yes, where that time went and what it cost.
 *
 * THE CLOCK COUNTS ONCE, MONEY COUNTS IN FULL. `parts` cuts the time from `start` to `end` so that every millisecond is in exactly one
 * part: they add up to `wallMs`. Two ferrets side by side are one hour on the clock and two hours of money.
 *
 * ONE MEASUREMENT. Nothing is measured here: the ferrets' time is Time's fold, the money and the tokens are Context's, the moves are the
 * Board's and the questions are Asks'. This plugin adds them up.
 *
 * NOTHING MISSING IS GUESSED. Time nobody recorded is the part `not-known`, a price nobody knows is `null` with its sentence, and work of a
 * ferret that held several tasks at the same moment is `not-placed`: it is said apart and never shared out.
 */
import { z } from 'zod';

const Ms = z.number().int().nonnegative();
const Count = z.number().int().nonnegative();
const Instant = z.iso.datetime({ offset: true });

/**
 * What a moment went on. THE ORDER IS THE RULE: when several things are true at one moment, the first of them in this list names it, so
 * work always wins over a wait, and a wait somebody can end wins over one nobody can.
 */
export const WISH_PARTS = [
  /** A ferret wrote, thought or read while the task was being built. */
  'building',
  /** The same, by a ferret that was started to review. */
  'reviewing',
  /** The same, while its plan was written. */
  'planning',
  /** The same, while somebody found out what is needed. */
  'finding-out',
  /** The same, after it was built (the merge, the last checks, the words about it). */
  'finishing',
  /** The same, where the Board does not say what the task was at. */
  'other-work',
  /** Tests, builds, type checks and linters. */
  'tests',
  /** Every other command and tool. */
  'commands',
  /** A ferret worked, but it held several tasks at that moment. */
  'not-placed',
  /** A question to the owner was open, or a ferret waited for a person, and nobody worked. */
  'waiting-you',
  /** The machine had no room for its ferret. */
  'waiting-room',
  /** A ferret waited for another one, or the task for another task. */
  'waiting-ferret',
  /** A ferret watched the checks of a pull request. */
  'waiting-ci',
  /** A ferret slept until a time. */
  'waiting-timer',
  /** A ferret held the task and no record says what it did. */
  'not-known',
  /** No ferret was at it. */
  'nobody',
] as const;
export const WishPartSchema = z.enum(WISH_PARTS);
export type WishPart = z.infer<typeof WishPartSchema>;

/** The parts in which a ferret itself was at work. */
export const WORK_PARTS: ReadonlySet<WishPart> = new Set(WISH_PARTS.slice(0, WISH_PARTS.indexOf('waiting-you')));

/** Money and tokens. `usdMicros` is `null` when nothing of it has a known price; with `why` a number is "at least". */
export const SpendSchema = z.strictObject({
  usdMicros: Count.nullable(),
  why: z.string().min(1).optional(),
  inputTokens: Count,
  cachedInputTokens: Count,
  outputTokens: Count,
});
export type Spend = z.infer<typeof SpendSchema>;

export const WISH_LIMITS = { strip: 240, ferrets: 40, notes: 12 } as const;

export const WishFerretSchema = z.strictObject({
  id: z.string().min(1).max(128),
  /** `null`: its record is gone. */
  name: z.string().min(1).nullable(),
  role: z.enum(['worked', 'reviewed']),
  /** Its own working time on this task: side by side work counts in full here. */
  workedMs: Ms,
  spend: SpendSchema.nullable(),
  /** `partial` and `unreadable`: why the figures are short is in the answer's notes. */
  status: z.enum(['read', 'partial', 'unreadable']),
});
export type WishFerret = z.infer<typeof WishFerretSchema>;

export const WishSchema = z.strictObject({
  v: z.literal(1),
  task: z.string().min(1).max(16),
  computedAt: Instant,
  /** `words`: when the owner wrote it. `task`: when the task was made, because nobody recorded when it was asked for. */
  start: z.strictObject({ at: Instant, from: z.enum(['words', 'task']) }),
  /**
   * How it stands. `yes`: the owner's own yes to the result, and the clock stops there. `done`: it is done and no yes of the owner is
   * recorded. `dropped`: given up. `built`: built, and the clock runs until the yes. `open`: at work.
   */
  end: z.strictObject({ at: Instant, kind: z.enum(['yes', 'done', 'dropped', 'built', 'open']) }),
  wallMs: Ms,
  /** The longest first; they add up to `wallMs`. `spend`: what the ferrets used while the task was at it, only on the parts a model works in. */
  parts: z
    .array(z.strictObject({ part: WishPartSchema, ms: Ms, spend: SpendSchema.nullable() }))
    .max(WISH_PARTS.length)
    .readonly(),
  /** The same time as a strip, in at most {@link WISH_LIMITS}.strip pieces (the longest part of a piece names it): offsets from `start`. */
  strip: z
    .array(z.strictObject({ part: WishPartSchema, from: Ms, to: Ms }))
    .max(WISH_LIMITS.strip)
    .readonly(),
  /** All of it together; `null` when nothing was read (Usage is off, or no ferret was on it). */
  spend: SpendSchema.nullable(),
  /** The part of the ferrets' money that belongs to several tasks at once: NOT in `spend`. */
  notPlaced: SpendSchema.nullable(),
  ferrets: z.array(WishFerretSchema).max(WISH_LIMITS.ferrets).readonly(),
  ferretsTotal: Count,
  /** How often it went back after it was built or done, and how often its plan was replaced after the yes to it. */
  cameBack: Count,
  planReplaced: Count,
  /** `partial`: a limit cut the read, and the next request reads on. */
  status: z.enum(['read', 'partial']),
  /** What is not in these figures and why, in whole sentences. */
  notes: z.array(z.string().min(1)).max(WISH_LIMITS.notes).readonly(),
});
export type Wish = z.infer<typeof WishSchema>;
