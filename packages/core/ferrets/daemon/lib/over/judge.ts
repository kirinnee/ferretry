import { OVER_SETTLE_MS, type TurnQuestionAsker } from '../../../contract/index.ts';

/**
 * THE ONE JUDGE OF "A HELPER'S TURN IS OVER AND IT NEVER SAID DONE". Pure: every fact arrives as an argument, read fresh by
 * `service.ts`, and the answer is one step. `fy wait` and the rounds only read what this decides.
 *
 * The rule:
 *
 * - A question is asked only while somebody WAITS (`leased`), of a helper (a parent, mode auto, on this machine), idle at its
 *   prompt for {@link OVER_SETTLE_MS} without a break, with nothing of its own going on: no declared wait or long work, no
 *   open question or dialog or draft or spent usage limit (`screen`), no message queued or being typed (`pending`), no live
 *   helper under it, nothing in the background. A fact that cannot be read is `unknown`, and unknown never asks.
 * - The PRESENT TURN IS OVER ({@link presentTurnOver}) only when a turn end was reported and it is later than the newest message
 *   typed into the ferret (the judge's own question aside), later than the newest sign that a turn began, and the registry
 *   shows no `working` since. A turn somebody interrupted sends no report, a daemon that restarted has seen none, and a message
 *   typed since means a new turn is on its way: none of those is asked or over.
 * - ONE QUESTION FOR EACH PIECE OF NEW WORK, never a count of turn ends. A claim (the stored record) is spent when it was the
 *   judge's own and a message that is work (not Ferretry's own: the Warden, the monitor) was typed after it; when it was
 *   refused and the ferret's present idle began after the refusal; or when the answer's end said the harness had something in
 *   the background and a later end came (it was waiting, and that is over now). A claim of the OTHER asker is spent as soon as
 *   the present idle BEGAN after it was handed over: no report is needed, and it survives a restart.
 * - OVER = the claim of the judge's own is delivered, its LAST turn end is later than its hand-over, the present turn is over
 *   and every fact above holds again. However many ends came: a Stop hook that blocks once changes nothing. No report = never
 *   over: the wait goes on. A message typed after that end takes the word away.
 */

/** A fact that may not be readable: only `none` lets the judge ask. */
export type Tri = 'none' | 'some' | 'unknown';

/** What a screen read shows of the pane: nothing in the way, something in the way, or it could not be read. */
export type ScreenFact = 'clear' | 'busy' | 'unknown';

/** One end of a turn this launch reported, on the daemon's clock. */
export interface TurnEnd {
  readonly atMs: number;
  /** Claude's word of that end was `some`: the helper had something in the background. */
  readonly some: boolean;
}

/** What was claimed for a ferret, as the stored record says (`over-asked.json`), in milliseconds. */
export interface AskedFact {
  readonly by: TurnQuestionAsker;
  readonly atMs: number;
  /** The judge's own question only: when Mailbox's receipt said it was typed. */
  readonly deliveredAtMs?: number;
  /** The judge's own question only: when Mailbox refused it, so it was never put. */
  readonly refusedAtMs?: number;
}

export interface OverFacts {
  readonly nowMs: number;
  /** Somebody waits for this ferret right now. */
  readonly leased: boolean;
  /** A live ferret on this machine with a parent and mode `auto`. */
  readonly helper: boolean;
  /** When its registry state became `idle` (the registry's `stateAt`); `undefined` when it is not idle. */
  readonly idleSinceMs: number | undefined;
  /** It declared a wait or long work. */
  readonly declared: boolean;
  readonly screen: ScreenFact;
  /** A message to it is queued, being typed, held or not yet delivered. */
  readonly pending: Tri;
  /** The newest message TYPED into it, the judge's own question aside; `undefined` when none was (or `pending` is unknown). */
  readonly lastHandedAtMs: number | undefined;
  /** The same without messages from Ferretry itself (the Warden, the monitor): the newest NEW WORK. */
  readonly lastWorkAtMs: number | undefined;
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

/** What to do now. `asked` says whether a question is out for the present piece of work (it rides in the wait's answer). */
export type OverStep =
  | { readonly do: 'nothing'; readonly asked: boolean }
  /** Claim the turn, write it down, then hand the question over. */
  | { readonly do: 'ask'; readonly asked: false }
  /** The judge's own question is claimed but its delivery is not known yet: hand it over again (same key) and look at the receipt. */
  | { readonly do: 'resend'; readonly asked: true }
  | { readonly do: 'over'; readonly asked: true; readonly sinceMs: number };

/** When a claim was handed over: the judge's own at its delivery (or refusal), the Warden's at its claim. */
const handedAtMs = (asked: AskedFact): number | undefined =>
  asked.by === 'warden' ? asked.atMs : (asked.deliveredAtMs ?? asked.refusedAtMs);

/**
 * Whether the ferret's present idle began after a claim was handed over: that claim has had its turn. It needs no report of a
 * turn's end, only the registry's own `stateAt`, which a restart keeps. A claim not yet handed over is never spent this way.
 */
export const claimSpentByIdle = (asked: AskedFact, idleSinceMs: number | undefined): boolean => {
  const handed = handedAtMs(asked);
  return handed !== undefined && idleSinceMs !== undefined && idleSinceMs > handed;
};

/** The judge's own claim is spent: new work came, it was refused and an idle began since, or the answer was "something runs". */
const ownClaimSpent = (facts: OverFacts, asked: AskedFact): boolean => {
  if (facts.lastWorkAtMs !== undefined && facts.lastWorkAtMs > asked.atMs) return true;
  if (asked.refusedAtMs !== undefined) return claimSpentByIdle(asked, facts.idleSinceMs);
  const delivered = asked.deliveredAtMs;
  if (delivered === undefined) return false;
  const [answer, later] = facts.ends.filter(end => end.atMs > delivered);
  return answer?.some === true && later !== undefined;
};

/** Every fact that lets a question be asked, or lets an over stand: all of them, read fresh, none unknown. */
export const mayAsk = (facts: OverFacts): boolean =>
  facts.leased &&
  facts.helper &&
  facts.idleSinceMs !== undefined &&
  facts.nowMs - facts.idleSinceMs >= OVER_SETTLE_MS &&
  !facts.declared &&
  facts.screen === 'clear' &&
  facts.pending === 'none' &&
  facts.helpers === 'none' &&
  facts.background === 'none';

/**
 * The END of the present turn was reported, and nothing since says another turn is on its way: it is later than the newest
 * message typed (the judge's own question aside), than the newest sign of a turn that began, and than the registry's `working`.
 */
export const presentTurnOver = (facts: OverFacts): boolean => {
  const last = facts.ends.at(-1);
  return (
    last !== undefined &&
    (facts.beganAtMs === undefined || facts.beganAtMs < last.atMs) &&
    (facts.lastHandedAtMs === undefined || facts.lastHandedAtMs < last.atMs)
  );
};

export function decideOver(facts: OverFacts): OverStep {
  const { asked } = facts;
  const spent =
    asked === undefined ||
    (asked.by === 'over' ? ownClaimSpent(facts, asked) : claimSpentByIdle(asked, facts.idleSinceMs));
  if (spent)
    return mayAsk(facts) && presentTurnOver(facts) ? { do: 'ask', asked: false } : { do: 'nothing', asked: false };
  // Somebody has this piece of work's question. The Warden's is not ours to follow up: nothing is asked, nothing is over.
  if (asked.by !== 'over') return { do: 'nothing', asked: true };
  // Mailbox refused it: it was never put, so there is nothing to answer, nothing to resend and nothing over.
  if (asked.refusedAtMs !== undefined) return { do: 'nothing', asked: false };
  if (asked.deliveredAtMs === undefined)
    return facts.leased ? { do: 'resend', asked: true } : { do: 'nothing', asked: true };
  const last = facts.ends.at(-1);
  if (last === undefined || last.atMs <= asked.deliveredAtMs || !presentTurnOver(facts) || !mayAsk(facts))
    return { do: 'nothing', asked: true };
  return { do: 'over', asked: true, sinceMs: last.atMs };
}
