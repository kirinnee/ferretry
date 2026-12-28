import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import type { FerretWaiting } from './ids.ts';

/**
 * A HELPER'S TURN IS OVER AND IT NEVER SAID DONE: the one word core/ferrets gives `fy wait` (and, later, the rounds).
 *
 * ONE judge in Ferrets decides it (`daemon/lib/over/judge.ts`); everything else only reads this word. The word is a read of
 * its own, never a field of `FerretSummary` (that shape is strict: an open old page would refuse a new field).
 *
 * Somebody waits = the poll itself: `POST /v1/ferrets/:ferretId/waited` renews a lease in memory ("somebody waits until now +
 * n seconds"). There is no "I stop waiting" call: a closed terminal lets the lease run out. Only while a lease holds may the
 * judge ask the helper its one question, so nobody loses a minute for a helper nobody waits for.
 */

/** The most characters of the agent's last words a wait is told, counted from the end of its text. */
export const OVER_LAST_WORDS_MAX = 2_000;
/** What a text cut to {@link OVER_LAST_WORDS_MAX} characters starts with, so the reader knows the start is missing. */
export const OVER_LAST_WORDS_CUT = '[earlier words cut] ';

/**
 * The route a `fy wait` renews its lease on and reads the word from. It answers the ferret's own words (a chat text), so it
 * carries the `secrets` guard like the message routes, and a ferret caller must be the ferret itself or one of its lead's own
 * (`mayTouch`; stricter than reading a summary): a ferret that waits for one that is not its helper is refused each poll and
 * waits as it always did.
 */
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
  /**
   * The newest text the agent itself said, from its transcript (never its screen: an idle pane shows an input box, status
   * lines and a grey suggestion), masked, and at most {@link OVER_LAST_WORDS_MAX} characters from the END; a longer text
   * starts with {@link OVER_LAST_WORDS_CUT}. Absent when the transcript could not be read or holds none.
   */
  lastWords: z.string().min(1).max(OVER_LAST_WORDS_MAX).optional(),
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
 *
 * A helper that needs its lead writes the question as its last words and gives NO signal: that ends the lead's wait with those words
 * (exit 4) and leaves the helper alive. `signal help` STOPS an autonomous ferret. A wait is told with what it waits for and
 * until when: one that names nothing ends the lead's wait as well ({@link isOpenWait}).
 */
export const overQuestionText = (binary: string): string =>
  `Your turn is over and nothing of yours is running. Finished: \`${binary} signal done "<result>"\`. Need an answer or a decision from your lead: write it here as your last words and end your turn without a signal, your lead gets them. Waiting for something that comes by itself: \`${binary} signal waiting --on "<what>" --until <how long, like 45m>\`. Otherwise go on.`;

/**
 * Whether a declared wait names nothing that could end it: no time, no condition, and no other ferret. Its own LEAD does not count
 * as one: the lead sits in `fy wait` for this very ferret, so the two would wait for each other. The judge ends the lead's wait on
 * it, and `fy wait` says so beforehand.
 */
export const isOpenWait = (waiting: FerretWaiting, lead: string | undefined): boolean =>
  waiting.until === undefined &&
  waiting.condition === undefined &&
  (waiting.peer === undefined || waiting.peer === lead);

/**
 * The key of one question: ferret, launch count and the instant its claim was written (the stored record's `at`), so a restart
 * or two askers are ONE message (it is the Mailbox's send id as well, `ferrets.wake`). A turn's end is NOT the key: a turn can
 * be shorter than two looks, so no look-based instant names it.
 */
export const overQuestionKey = (ferret: string, launch: number, askedAt: string): string =>
  `over:${ferret}:${launch}:${askedAt}`;

/**
 * Whether anything runs in the background after a turn: only a positive `none` lets the judge ask. `some` and `unknown` (a
 * harness that cannot say, Claude's report without its two lists, a screen or transcript that could not be read) never ask; the
 * wait goes on as before.
 */
export type BackgroundFact = 'none' | 'some' | 'unknown';

/** What the daemon hands a harness when it asks `Harness.backgroundWork`. */
export interface BackgroundWorkInput {
  /**
   * What the harness's own report of the END of its last turn said (Claude's `Stop` word), and only while no later turn has
   * begun; `undefined` when it said nothing, none was seen since the daemon started, or a later turn made it old.
   */
  readonly report: 'none' | 'some' | undefined;
  /** The masked text of the ferret's pane (screen and scrollback), or `undefined` when it could not be read. */
  screen(): Promise<string | undefined>;
}
