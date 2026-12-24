import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * A HELPER'S TURN IS OVER AND IT NEVER SAID DONE: the one word core/ferrets gives `fy wait` (and, later, the rounds).
 *
 * ONE judge in Ferrets decides it (`daemon/lib/over/judge.ts`); everything else only reads this word. The word is a read of
 * its own, never a field of `FerretSummary` (that shape is strict: an open old page would refuse a new field).
 *
 * Somebody waits = the poll itself: `POST /v1/ferrets/:ferretId/waited` renews a lease in memory ("somebody waits until now +
 * n seconds"). There is no "I stop waiting" call: a closed terminal lets the lease run out. Only while a lease holds may the
 * judge ask the helper its one question (owner ruling d, 2026-12-24).
 */

/** The route a `fy wait` renews its lease on and reads the word from; the same right as reading that ferret's summary. */
export const WAITED_ROUTE = 'POST /v1/ferrets/:ferretId/waited';

/** The shortest and the longest lease one call may ask for, in seconds. */
export const WAITED_MIN_SECONDS = 5;
export const WAITED_MAX_SECONDS = 120;

/** How long a ferret must sit idle, without a break, before the judge may ask (milliseconds). Measured: 4 of 4 queued turns began within 0.63 s. */
export const OVER_SETTLE_MS = 5_000;

/** The one thing a wait sends: how long its lease runs. Strict: nothing else is read. */
export const WaitedRequestSchema = z.strictObject({
  forSeconds: z.number().int().min(WAITED_MIN_SECONDS).max(WAITED_MAX_SECONDS),
});
export type WaitedRequest = z.infer<typeof WaitedRequestSchema>;

/** "Over without done": the turn that answered the question ended too, and nothing was said done. */
export const OverWordSchema = z.strictObject({
  /** When that turn ended (the daemon's clock). */
  since: InstantSchema,
  /** The closing words of its screen, masked and bounded (`lastWordsOf`); absent when the screen showed nothing. */
  lastWords: z.string().min(1).optional(),
});
export type OverWord = z.infer<typeof OverWordSchema>;

/** What a wait is told: whether the question was asked (at any time for this turn) and, when it is over, the word. */
export const WaitedAnswerSchema = z.strictObject({
  asked: z.boolean(),
  over: OverWordSchema.nullable(),
});
export type WaitedAnswer = z.infer<typeof WaitedAnswerSchema>;

/** Who may claim a turn's one question: the over-judge, or the Warden's "Are you done?". Never both for the same turn. */
export const TURN_QUESTION_ASKERS = ['over', 'warden'] as const;
export type TurnQuestionAsker = (typeof TURN_QUESTION_ASKERS)[number];

/**
 * The answer to a claim of this turn's one question: `taken` (the claimant may ask now), `held` (the other asker has it, or
 * this one already asked for this turn), `unknown` (the turn could not be read: do not ask).
 */
export type TurnQuestionClaim = 'taken' | 'held' | 'unknown';

/**
 * The words of the question, said once per launch and turn. `binary` is the CLI's own name, from its one source: the caller
 * passes it, this file names none.
 */
export const overQuestionText = (binary: string): string =>
  `Your turn is over and nothing of yours is running. Finished: \`${binary} signal done "<result>"\`. Waiting for something: \`${binary} signal waiting\`. Otherwise go on.`;

/**
 * The key of one question: ferret, launch count and the instant its claim was written (the stored record's `at`), so a restart
 * or two askers are ONE message (it is the Mailbox's send id as well, `ferrets.wake`). A turn's end is NOT the key: a turn can
 * be shorter than two looks, so no look-based instant names it.
 */
export const overQuestionKey = (ferret: string, launch: number, askedAt: string): string =>
  `over:${ferret}:${launch}:${askedAt}`;

/**
 * How many ends of turns (`turn-done` reports of the same launch) after a claim keep the claim held: the first is the end of the
 * turn that answered (the over-judge reads it), the second is a later turn, which takes the word away and allows one new question.
 */
export const TURN_ENDS_HOLDING_A_CLAIM = 2;

/**
 * Whether a background fact lets the judge ask: only a positive "none" does. `some` and `unknown` (Codex until it is proven
 * readable, Claude's report without its two lists, a screen that could not be read) never ask; the wait goes on as before.
 */
export type BackgroundFact = 'none' | 'some' | 'unknown';
