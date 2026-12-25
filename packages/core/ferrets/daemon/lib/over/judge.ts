import {
  OVER_SETTLE_MS,
  TURN_ENDS_HOLDING_A_CLAIM,
  type TurnQuestionAsker,
  WARDEN_CLAIM_ENDS,
} from '../../../contract/index.ts';

/**
 * THE ONE JUDGE OF "A HELPER'S TURN IS OVER AND IT NEVER SAID DONE". Pure: every fact arrives as an argument, read fresh by
 * `service.ts`, and the answer is one step. `fy wait` and the rounds only read what this decides.
 *
 * The rule:
 *
 * - A question is asked only while somebody WAITS (`leased`), of a helper (a parent, mode auto, on this machine), idle at its
 *   prompt for {@link OVER_SETTLE_MS} without a break, with nothing of its own going on: no declared wait or long work, no
 *   open question or dialog or draft (`screen`), no message queued or being typed (`pending`), no live helper under it, nothing in
 *   the background. A fact that cannot be read is `unknown`, and unknown never asks.
 * - The turn is named by the END of turns (`turn-done` reports), never by a look: a turn can be shorter than two looks. A
 *   question is asked only when the end of the PRESENT turn was reported ({@link endReported}): a turn somebody interrupted is
 *   not over by itself.
 * - OVER = the first turn end of the same launch AFTER the question was DELIVERED, while every fact above holds again and no
 *   later turn has begun. No report = never over: the wait goes on as it did. Until delivery no end counts: one on its way is
 *   the old turn's late report.
 * - A question is claimed first (written down before it is handed over), by the judge or by the Warden's "Are you done?":
 *   whoever claims first has this turn, the other stays quiet. The Warden's claim is spent after ONE turn end; the judge's own
 *   holds {@link TURN_ENDS_HOLDING_A_CLAIM} ends counted from its delivery: the first is the answer's, a later one frees one new
 *   question. A question Mailbox refused was never put: it is not asked again and never over, and its claim stays.
 */

/** A fact that may not be readable: only `none` lets the judge ask. */
export type Tri = 'none' | 'some' | 'unknown';

/** What a screen read shows of the pane: nothing in the way, something in the way, or it could not be read. */
export type ScreenFact = 'clear' | 'busy' | 'unknown';

/** One end of a turn this launch reported, on the daemon's clock. */
export interface TurnEnd {
  readonly atMs: number;
}

/** What was claimed for a ferret's turn, as the stored record says (`over-asked.json`), in milliseconds. */
export interface AskedFact {
  readonly by: TurnQuestionAsker;
  readonly atMs: number;
  /** The judge's own question only: when Mailbox's receipt said delivered. */
  readonly deliveredAtMs?: number;
  /** The judge's own question only: Mailbox refused it, so it was never put. */
  readonly refused?: true;
}

export interface OverFacts {
  readonly nowMs: number;
  /** Somebody waits for this ferret right now. */
  readonly leased: boolean;
  /** A live ferret on this machine with a parent and mode `auto`. */
  readonly helper: boolean;
  /** How long its registry state has been `idle` without a break; `undefined` when it is not idle. */
  readonly idleMs: number | undefined;
  /** It declared a wait or long work. */
  readonly declared: boolean;
  readonly screen: ScreenFact;
  /** A message to it is queued, being typed, held or not yet delivered. */
  readonly pending: Tri;
  /** Live helpers of its own, any depth; one that cannot be read counts as live (`unknown`). */
  readonly helpers: Tri;
  /** Whether anything runs in the background (the harness's own function, read of the last turn end). */
  readonly background: Tri;
  /** The ends of this launch's turns, oldest first. */
  readonly ends: readonly TurnEnd[];
  /** When the latest sign of a turn that BEGAN was seen (a prompt submitted, the registry going `working`); `undefined` when none. */
  readonly beganAtMs: number | undefined;
  /** The claim of this launch, when there is one. */
  readonly asked: AskedFact | undefined;
}

/** What to do now. `asked` says whether a question is out for the present turn (it rides in the wait's answer). */
export type OverStep =
  | { readonly do: 'nothing'; readonly asked: boolean }
  /** Claim the turn, write it down, then hand the question over. */
  | { readonly do: 'ask'; readonly asked: false }
  /** The judge's own question is claimed but its delivery is not known yet: hand it over again (same key) and look at the receipt. */
  | { readonly do: 'resend'; readonly asked: true }
  | { readonly do: 'over'; readonly asked: true; readonly sinceMs: number };

/**
 * The turn ends that count for a claim. The judge's own question counts from its DELIVERY (none before: an end between the claim
 * and the delivery is the old turn's late report); the Warden's counts from its claim, which is all the Warden's side can say.
 */
const endsAfterClaim = (asked: AskedFact, ends: readonly TurnEnd[]): readonly TurnEnd[] => {
  const from = asked.by === 'over' ? asked.deliveredAtMs : asked.atMs;
  return from === undefined ? [] : ends.filter(end => end.atMs > from);
};

/** Whether a claim still holds this turn: not yet followed by as many turn ends of its launch as its asker holds it for. */
export const claimHolds = (asked: AskedFact | undefined, ends: readonly TurnEnd[]): asked is AskedFact =>
  asked !== undefined &&
  endsAfterClaim(asked, ends).length < (asked.by === 'warden' ? WARDEN_CLAIM_ENDS : TURN_ENDS_HOLDING_A_CLAIM);

/** Every fact that lets a question be asked, or lets an over stand: all of them, read fresh, none unknown. */
export const mayAsk = (facts: OverFacts): boolean =>
  facts.leased &&
  facts.helper &&
  facts.idleMs !== undefined &&
  facts.idleMs >= OVER_SETTLE_MS &&
  !facts.declared &&
  facts.screen === 'clear' &&
  facts.pending === 'none' &&
  facts.helpers === 'none' &&
  facts.background === 'none';

/**
 * The END of the present turn was reported: a last end exists and no turn began after it. A turn somebody interrupted ends with
 * no report, and a daemon that restarted, or a launch with no hooks, has seen none: none of those is asked, because "idle for
 * five seconds" alone cannot tell a finished turn from a stopped one.
 */
const endReported = (facts: OverFacts): boolean => {
  const last = facts.ends.at(-1);
  return last !== undefined && (facts.beganAtMs === undefined || facts.beganAtMs <= last.atMs);
};

export function decideOver(facts: OverFacts): OverStep {
  const { asked, ends } = facts;
  if (!claimHolds(asked, ends))
    return mayAsk(facts) && endReported(facts) ? { do: 'ask', asked: false } : { do: 'nothing', asked: false };
  // Somebody has this turn's question. The Warden's is not ours to follow up: nothing is asked, nothing is over.
  if (asked.by !== 'over') return { do: 'nothing', asked: true };
  // Mailbox refused it: it was never put, so there is nothing to answer, nothing to resend and nothing over.
  if (asked.refused === true) return { do: 'nothing', asked: false };
  if (asked.deliveredAtMs === undefined)
    return facts.leased ? { do: 'resend', asked: true } : { do: 'nothing', asked: true };
  const [answer, later] = endsAfterClaim(asked, ends);
  // The first end after the delivery is the answer's. A later end, or a turn that has BEGUN since, has taken the word away.
  if (
    answer === undefined ||
    later !== undefined ||
    (facts.beganAtMs !== undefined && facts.beganAtMs > answer.atMs) ||
    !mayAsk(facts)
  )
    return { do: 'nothing', asked: true };
  return { do: 'over', asked: true, sinceMs: answer.atMs };
}
