/**
 * WHAT THE BOARD AND THE ROUND RUNNER SAY TO EACH OTHER WHEN A TASK'S ROUNDS START BY THEMSELVES. The Board decides that nothing stands in the
 * way and gives ONE order; Loops, behind its one door, checks the money and starts the rounds. Board never imports Loops, so the shapes are
 * declared here and travel over the hook `board.work-dispatch`.
 */
import { InstantSchema, PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';

/** What a task keeps of its own starts: neither is ever taken back, so what ended never starts again for the same yes. */
export const WorkSelfStartSchema = z.strictObject({
  /** The version of the plan whose rounds were started. */
  ran: PositiveIntegerSchema.optional(),
  /** The version its stopped lead was resumed for. */
  leadResumed: PositiveIntegerSchema.optional(),
});

/** `state/board/rounds-switch.json`: since when the board starts rounds by itself, or `null` while it does not. */
export const RoundsSwitchFileSchema = z.strictObject({ format: z.literal(1), since: InstantSchema.nullable() });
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

/** What Loops says to an order. `later`, `unknown` and `needs-yes` are the money check's own answers. */
export const RoundsAnswerSchema = z.discriminatedUnion('said', [
  z.strictObject({ said: z.literal('started') }),
  /** Not now: `until` is when it may be asked again, in epoch milliseconds. */
  z.strictObject({ said: z.literal('later'), until: z.number().int().nonnegative().optional(), why: Why }),
  /** A figure it needs could not be read. */
  z.strictObject({ said: z.literal('unknown'), why: Why }),
  /** Only the owner lets it go on. */
  z.strictObject({ said: z.literal('needs-yes'), why: Why }),
  z.strictObject({ said: z.literal('refused'), why: Why }),
]);
export type RoundsAnswer = z.infer<typeof RoundsAnswerSchema>;

/** How many ferrets the rounds of one task launch (its builder, and one or two reviewers by its risk), or why nobody can say. */
export type RoundsWeight = { readonly ferrets: number } | { readonly why: string };

/** The part of a taker that starts rounds. A taker without it starts none, and then the Board starts none. */
export interface RoundsTaker {
  /** Whether a run of this version was ever there, started by hand or by an order. `unknown` starts nothing. */
  ran(task: string, version: number): Promise<'none' | 'had' | 'unknown'>;
  weigh(task: string, project: string): Promise<RoundsWeight>;
  start(order: RoundsOrder): Promise<RoundsAnswer>;
}
