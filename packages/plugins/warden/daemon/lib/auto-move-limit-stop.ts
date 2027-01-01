/**
 * NOBODY CAN TAKE IT: a ferret that is CUT at its login's limit, whose login no other login can replace, is one open stop of the
 * Warden's stops ladder (`contract/stops.ts`): its lead is asked first, then the next above, then the ferret the owner drives,
 * and only then ONE item for the owner, with when the limit resets, what the other logins said and the choices (wait for the
 * reset, move it anyway, stop it). Owner, 2026-12-24: "if cannot move out, propagate to parent etc etc".
 *
 * This file makes that stop and reports it; `auto-move-service.ts` calls it once the episode is known. It decides nothing else:
 * who is asked, for how long and when the owner is due belong to the ladder. A ferret that is only NEAR its limit is not cut and is
 * never reported here (`auto-move-near.ts`).
 *
 * The report comes BEFORE any telling, and when the ladder has it the owner is told nothing of their own (the ladder raises its
 * one item). When no ladder is there (the port is absent), or a report fails, the lead and the owner's quiet list hear it the way
 * they always did (`lead-teller.ts`), so a stop is never left unheard for want of the ladder.
 *
 * ONE SENTENCE, 400 LETTERS: the contract keeps 400 letters of a sentence, so what is cut must never be what matters: the reset
 * comes FIRST, then at most {@link NAMED_LOGINS} other logins by name with what is left of each, and the rest counted. Times are
 * Pacific. A spend limit is called a spend limit: it is the owner's own money setting, not the provider's.
 */
import type { StopInput } from '../../contract/stops.ts';
import { type AutoMoveMemory, type MoveTargetTried, withSession } from './auto-move.ts';
import { isoFromMs, pacificOf, resetKey } from './time.ts';

/** The door's `report` and `settle`: the Warden's own stops use the same one every plugin does. */
export interface LimitStopPort {
  report(stop: StopInput): Promise<{ readonly id: number }>;
  /** The reporter says the stop is over by itself; an unknown or settled key is nothing. */
  settle(key: string, why: string): Promise<void>;
}

/** Why the ferret stands still: the provider's usage limit, or the owner's own spend limit. */
type LimitStopReason = 'usage' | 'spend';

/** What is known about a ferret that is cut and cannot be moved. */
export interface LimitStopFacts {
  readonly ferret: { readonly id: string; readonly name?: string };
  /** The login that hit its limit. */
  readonly login: string;
  readonly reason: LimitStopReason;
  /** Every login looked at and why it cannot take the ferret. */
  readonly tried: readonly MoveTargetTried[];
  /** The move episode: a new limit, or a new sign-in, is a new stop. */
  readonly episode: string;
  readonly nowMs: number;
  /** When the limit resets, if a reading showed it (epoch ms, in the future). */
  readonly resetAt?: number;
  /** The Warden resumes the ferret by itself at the reset: automatic, resuming allowed and nobody holds it (`limitFacts`). */
  readonly resumesItself?: boolean;
}

const LIMIT_STOP_BY = 'warden';

/** How many other logins a sentence names; the rest are counted. */
const NAMED_LOGINS = 3;

/** One key per ferret and episode: reporting it again (every sweep, every restart) changes nothing. */
const limitStopKey = (ferretId: string, episode: string): string =>
  `${LIMIT_STOP_BY}.limit:${ferretId}:${episode.replaceAll(/\s+/gu, '_').slice(0, 120)}`;

/** What is left of one other login, in a few words: the number when there is one, else the kind of refusal. */
function leftOf(why: string): string {
  const percent = /only (\d+)% is left/u.exec(why)?.[1];
  if (percent !== undefined) return `${percent}% left`;
  if (/signed out|sign-in|sign in|not signed|expired|ended/iu.test(why)) return 'signed out';
  if (/disabled|switched off/iu.test(why)) return 'switched off';
  if (/another provider/iu.test(why)) return 'another provider';
  if (/does not list|model/iu.test(why)) return 'lacks the model';
  return 'cannot take it';
}

/** The other logins: the ferret's own login, and one that shares its sign-in, are not "other". */
const otherLogins = (facts: LimitStopFacts): readonly MoveTargetTried[] =>
  facts.tried.filter(
    entry => entry.runtime !== facts.login && !/is the login the ferret is on|shares the login/iu.test(entry.why),
  );

/** `No other login can take it (claude-b 0% left, claude-c signed out, and 2 more).`, or that there is none at all. */
function otherLoginsWords(facts: LimitStopFacts, withLogins = true): string {
  // Without the names (they could not be masked) nothing is claimed about how many logins there are.
  if (!withLogins) return 'No other login can take it.';
  const others = otherLogins(facts);
  if (others.length === 0) return 'There is no other login of this kind.';
  const named = others.slice(0, NAMED_LOGINS).map(entry => `${entry.runtime} ${leftOf(entry.why)}`);
  const more = others.length - named.length;
  return `No other login can take it (${named.join(', ')}${more > 0 ? `, and ${String(more)} more` : ''}).`;
}

/** The one line: what happened, when it comes back, what the other logins said. */
function limitStopSentence(facts: LimitStopFacts, withLogins = true): string {
  const name = facts.ferret.name ?? 'A ferret';
  const when = facts.resetAt === undefined ? undefined : pacificOf(facts.resetAt);
  const head =
    facts.reason === 'spend'
      ? `${name} stands still: ${facts.login} passed the spend limit the owner set for this computer${when === undefined ? '' : `, new money at ${when}`}.`
      : `${name} stands still: ${facts.login} hit its usage limit${when === undefined ? ', and nobody can say when it is back' : `, back at ${when}`}.`;
  return `${head} ${otherLoginsWords(facts, withLogins)}`;
}

/** The choices, as commands where there is one. */
function limitStopChoices(facts: LimitStopFacts): readonly string[] {
  const { id } = facts.ferret;
  const wait =
    facts.resetAt === undefined
      ? []
      : [
          facts.resumesItself === true
            ? `Wait: it goes on by itself at ${pacificOf(facts.resetAt)}. Answer that you wait.`
            : `Wait until ${pacificOf(facts.resetAt)}, then: fy resume ${id}`,
        ];
  return [
    ...wait,
    `Move it anyway: fy recommend shows what has room, then fy ferret move ${id} -a <runtime>`,
    `Stop it, if its work can wait: fy stop ${id}`,
  ];
}

/** The stop the ladder is handed; the ladder asks the ferret's parents, which it reads from the ferret's own record. */
function limitStop(facts: LimitStopFacts, sentence: string): StopInput {
  return {
    key: limitStopKey(facts.ferret.id, facts.episode),
    kind: 'paused',
    by: LIMIT_STOP_BY,
    at: isoFromMs(facts.nowMs),
    ferrets: [{ id: facts.ferret.id, name: facts.ferret.name ?? '' }],
    sentence,
    canDo: [...limitStopChoices(facts)],
    // No login has room: every lead above the one asked first hears one passive line for this login and episode.
    // The reset to the nearest minute (`resetKey`): two ferrets of one login whose reads of ONE window differ by a second are one episode,
    // so the leads above hear ONE line for them. The stop's own key above keeps the exact episode.
    tellLeads: `limit|${facts.login}|${facts.resetAt === undefined ? facts.episode : `r${resetKey(facts.resetAt)}`}`
      .replaceAll(/\s+/gu, '_')
      .slice(0, 200),
  };
}

/**
 * `reported`: the ladder has it, so the lead must not also be told by the old route. `none`: no ladder, tell as before.
 * `failed`: the report did not go through, so tell as before; the next sweep reports again under the same key.
 */
export type LimitStopOutcome = 'reported' | 'none' | 'failed';

/** Report the stop through the door, masking the sentence first. Total: never throws. */
export async function reportLimitStop(
  port: LimitStopPort | undefined,
  facts: LimitStopFacts,
  mask?: (text: string) => Promise<string>,
): Promise<LimitStopOutcome> {
  if (port === undefined) return 'none';
  try {
    const sentence = limitStopSentence(facts);
    // Text that cannot be masked is dropped, never sent raw: the sentence then says only what is known without the logins.
    const safe = mask === undefined ? sentence : await mask(sentence).catch(() => undefined);
    await port.report(limitStop(facts, safe ?? limitStopSentence(facts, false)));
    return 'reported';
  } catch {
    return 'failed';
  }
}

/** What is known about a ferret whose login ENDED and that no login can take: it stays where it is until the login is signed in again. */
export interface EndedStopFacts {
  readonly ferret: { readonly id: string; readonly name?: string };
  /** The ended login, as the ferret's session names it. */
  readonly login: string;
  /** The login's id and the sign-in counter: one episode, shared by every ferret of that login (the chain line is one for them all). */
  readonly loginId: string;
  readonly signIn: number;
  readonly tried: readonly MoveTargetTried[];
  readonly nowMs: number;
}

/** One key per ferret and end ({@link LoginEndRecord}'s own key): reporting it again changes nothing. */
const endedStopKey = (endKey: string): string =>
  `${LIMIT_STOP_BY}.ended:${endKey}`.replaceAll(/\s+/gu, '_').slice(0, 200);

/**
 * A ferret on an ENDED login that no login can take is one open stop of the ladder, as at a full login (its parent asked, every lead
 * above told once, then the owner). The owner's one item is Logins' "needs signing in again", so the stop raises none of its own
 * (`ownerHasItem`). It ends when the ferret moved, runs again, is gone or its login is signed in again (`settleEndedStops`). Total.
 */
export async function reportEndedStop(
  port: LimitStopPort | undefined,
  facts: EndedStopFacts,
  endKey: string,
  mask?: (text: string) => Promise<string>,
): Promise<LimitStopOutcome> {
  if (port === undefined) return 'none';
  try {
    const name = facts.ferret.name ?? 'A ferret';
    const asLimit: LimitStopFacts = { ...facts, reason: 'usage', episode: endKey };
    const build = (withLogins: boolean): string =>
      `${name} stands still: its login ${facts.login} ended and needs signing in again. ${otherLoginsWords(asLimit, withLogins)}`;
    const safe = mask === undefined ? build(true) : await mask(build(true)).catch(() => undefined);
    await port.report({
      key: endedStopKey(endKey),
      kind: 'paused',
      by: LIMIT_STOP_BY,
      at: isoFromMs(facts.nowMs),
      ferrets: [{ id: facts.ferret.id, name: facts.ferret.name ?? '' }],
      sentence: safe ?? build(false),
      canDo: [
        `Sign ${facts.login} in again (the item "needs signing in again" shows how): the ferret then goes on by itself`,
        `Move it anyway: fy recommend shows what has room, then fy ferret move ${facts.ferret.id} -a <runtime>`,
        `Stop it, if its work can wait: fy stop ${facts.ferret.id}`,
      ],
      tellLeads: `ended|${facts.loginId}|${String(facts.signIn)}`.replaceAll(/\s+/gu, '_').slice(0, 200),
      ownerHasItem: true,
    });
    return 'reported';
  } catch {
    return 'failed';
  }
}

/**
 * Tell the ladder that an ended login's episode is over for a ferret: it moved, runs again (its login signed in again), or is gone,
 * so its record of the end is no longer `parked`. A key the ladder never had is nothing to it. Total.
 */
export async function settleEndedStops(
  port: LimitStopPort | undefined,
  before: AutoMoveMemory,
  after: AutoMoveMemory,
): Promise<void> {
  if (port === undefined) return;
  for (const [key, end] of Object.entries(before.ends ?? {})) {
    if (end.phase !== 'parked' || after.ends?.[key]?.phase === 'parked') continue;
    await port
      .settle(endedStopKey(key), 'its login episode is over: it was moved, signed in again, stopped or is gone')
      .catch(() => undefined);
  }
}

/**
 * The ferret has been moved on by the Warden itself: its open stop (the episode the ledger still holds) is over NOW, not at the next
 * sweep, which may be minutes away. A settle that fails changes nothing: the next sweep finds the episode ended and settles again. Total.
 */
export async function settleLimitStopOf(
  port: LimitStopPort | undefined,
  memory: AutoMoveMemory,
  sessionId: string,
  why = 'its limit is over: it was moved on',
): Promise<void> {
  const key = memory.sessions[sessionId]?.failedMoves?.key;
  if (port === undefined || key === undefined) return;
  await port.settle(limitStopKey(sessionId, key), why).catch(() => undefined);
}

/** The episodes this sweep ended: a ferret whose limit episode was in the ledger before the sweep and is not the same one after it. */
function endedLimitStops(
  before: AutoMoveMemory,
  after: AutoMoveMemory,
): readonly { readonly id: string; readonly key: string }[] {
  return Object.entries(before.sessions).flatMap(([id, session]) => {
    const key = session.failedMoves?.key;
    return key === undefined || after.sessions[id]?.failedMoves?.key === key
      ? []
      : [{ id, key: limitStopKey(id, key) }];
  });
}

/**
 * Tell the ladder that the limit is over (the ferret was moved, resumed, stopped or gone): without it the stop would climb to the
 * owner for a ferret that is working again. A key the ladder never had is nothing to it. A settle that FAILS (the ladder is off or
 * cannot write) keeps the ferret's episode in the ledger, so the next sweep finds it ended again and settles again: the memory that
 * is returned is the sweep's own, with those episodes put back. Total.
 */
export async function settleLimitStops(
  port: LimitStopPort | undefined,
  before: AutoMoveMemory,
  after: AutoMoveMemory,
): Promise<AutoMoveMemory> {
  if (port === undefined) return after;
  let kept = after;
  for (const { id, key } of endedLimitStops(before, after)) {
    const settled = await port
      .settle(key, 'its limit is over: it was moved, resumed, stopped or is gone')
      .then(() => true)
      .catch(() => false);
    const old = before.sessions[id];
    // Only the episode goes back: the moves counted and the jobs told of in this sweep stand.
    if (!settled && old?.failedMoves !== undefined)
      kept = withSession(kept, id, entry => ({ ...entry, failedMoves: old.failedMoves }));
  }
  return kept;
}
