/**
 * WHAT THE BOARD AND THE ROUND RUNNER SAY TO EACH OTHER WHEN A TASK'S ROUNDS START BY THEMSELVES. The Board decides that nothing stands in the
 * way and gives ONE order; Loops, behind its one door, checks the money and starts the rounds. Board never imports Loops, so the shapes are
 * declared here and travel over the hook `board.work-dispatch`.
 */
import { InstantSchema, PositiveIntegerSchema, type Result } from '@ferretry/std';
import { z } from 'zod';

/** What a task keeps of its own starts: neither is ever taken back, so what ended never starts again for the same yes. */
export const WorkSelfStartSchema = z.strictObject({
  /** The version of the plan whose rounds were started. */
  ran: PositiveIntegerSchema.optional(),
  /** The version its stopped lead is resumed for, and when that was written down: before the resume, so whether it came to it is read from Ferrets. */
  leadResumed: z.strictObject({ version: PositiveIntegerSchema, at: InstantSchema }).optional(),
  /** Since when a wait with no end of its own holds this version back, and whether the owner was told. */
  stood: z
    .strictObject({ version: PositiveIntegerSchema, since: InstantSchema, told: z.literal(true).optional() })
    .optional(),
  /** What the owner picked last when they did not start: for which version, which question about it and what it was about, and when. */
  pick: z
    .strictObject({
      version: PositiveIntegerSchema,
      nth: PositiveIntegerSchema,
      about: z.enum(['lead', 'own', 'gone', 'start']),
      said: z.enum(['go-on', 'start', 'mine', 'leave']),
      at: InstantSchema,
    })
    .optional(),
});

/**
 * `state/board/rounds-switch.json`: since when the board starts rounds by itself, or `null` while it does not. `unread`: since when something it must
 * read before a start cannot be read, and whether the owner was told.
 */
export const RoundsSwitchFileSchema = z.strictObject({
  format: z.literal(1),
  since: InstantSchema.nullable(),
  unread: z.strictObject({ since: InstantSchema, told: z.literal(true).optional() }).optional(),
});
export type RoundsSwitchFile = z.infer<typeof RoundsSwitchFileSchema>;

/** The order to start the rounds of a task. `key` is the task and the version: the same key twice is one run. */
export interface RoundsOrder {
  readonly key: string;
  readonly task: string;
  readonly project: string;
  readonly version: number;
  /** The lead the rounds run under, as the Board knows it: never a claim of the one who starts them. */
  readonly lead: string;
}

const Why = z.string().min(1).max(500);
/** Which trouble it is, in a word that never changes: the reason may name an amount or a time, and the same trouble is asked about once. */
const Code = z
  .string()
  .regex(/^[a-z][a-z-]{0,39}$/u, 'a code is small letters and dashes')
  .optional();

/** What Loops says to an order. `later`, `unknown` and `needs-yes` are the money check's own answers. */
export const RoundsAnswerSchema = z.discriminatedUnion('said', [
  z.strictObject({ said: z.literal('started') }),
  /** Not now: `until` is when it may be asked again, in epoch milliseconds. */
  z.strictObject({ said: z.literal('later'), until: z.number().int().nonnegative().optional(), why: Why }),
  /** A figure it needs could not be read. */
  z.strictObject({ said: z.literal('unknown'), why: Why }),
  /** Only the owner lets it go on. */
  z.strictObject({ said: z.literal('needs-yes'), why: Why, code: Code }),
  z.strictObject({ said: z.literal('refused'), why: Why, code: Code }),
]);
export type RoundsAnswer = z.infer<typeof RoundsAnswerSchema>;

/** What a look ahead says: `ready`, or what the order would be answered now. */
export type RoundsReady = { readonly said: 'ready' } | Exclude<RoundsAnswer, { readonly said: 'started' }>;

/** How many ferrets the rounds of one task launch (its builder, and one or two reviewers by its risk), or why nobody can say. */
export type RoundsWeight = { readonly ferrets: number } | { readonly why: string };

/**
 * May this order still be carried out? The Board's one rule, read afresh each time it is asked: the switch, the owner's own yes to this version, the
 * task still at work, nothing in its way. The taker asks it directly before it makes a checkout and again before it starts the run.
 */
export type RoundsStill = () => Promise<Result<true, string>>;

/** The part of a taker that starts rounds. A taker without it starts none, and then the Board starts none. */
export interface RoundsTaker {
  /** Whether a run of this version was ever there, started by hand or by an order. `unknown` starts nothing. */
  ran(task: string, version: number): Promise<'none' | 'had' | 'unknown'>;
  weigh(task: string, project: string): Promise<RoundsWeight>;
  /** Would the order be carried out now? It has no effect: nothing is made, stored or started. Asked before a stopped lead is woken for it. */
  ready(order: RoundsOrder): Promise<RoundsReady>;
  start(order: RoundsOrder, still: RoundsStill): Promise<RoundsAnswer>;
}
