import { HOUR_MS } from './auto-move-words.ts';
import { sameEpisode, WORKED_THROUGH_MS } from './move-retry.ts';
import { proposalOfKey } from './move-proposal.ts';
import { instantMs, isoFromMs } from './time.ts';
import {
  type LoginEndRecord,
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  type AutoMoveSubject,
  endKey,
  loginYesKey,
  sessionMemory,
  withEnd,
  withSession,
} from './auto-move.ts';

/**
 * A `login_ended` ferret left on its dead login records the `parked` end unless this sign-in's end already has a record
 * that says so: a `done` move or an earlier `parked` stays, and an `intent` that was then held (it did not move this
 * sweep) becomes `parked`, so the login being signed in again resumes it. The first instant stands.
 */
export function parkEnded(subject: AutoMoveSubject, memory: AutoMoveMemory, nowMs: number): AutoMoveMemory {
  if (subject.loginId === undefined) return memory;
  const key = endKey(subject.id, subject.loginId, subject.signIn ?? 0);
  const known = memory.ends?.[key];
  if (known?.phase === 'intent') {
    const { to: _target, ...rest } = known;
    return withEnd(memory, key, { ...rest, phase: 'parked' });
  }
  if (known !== undefined) return memory;
  return withEnd(memory, key, endRecord(subject, 'parked', undefined, nowMs));
}

/** Two readings of one reset time differ by a second or less. */
const sameReset = (one: number | undefined, other: number | undefined): boolean =>
  one !== undefined && other !== undefined && Math.abs(one - other) < 60_000;

/**
 * What is left of the wait for a ferret's jobs. A message is tried on the full login first, so a look can find the ferret at work and at no
 * limit, or (in the moment the message goes in) still at rest and only NEAR it: the wait outlives that for a short while, and goes on only under the SAME limit (its trigger and its known reset). Anything else
 * begins it anew: a job that was started since must have its whole time.
 */
function jobsWaitAfter(
  asked: AutoMoveSessionMemory['asked'],
  subject: AutoMoveSubject | undefined,
  login: string | undefined,
  nowMs: number,
): AutoMoveSessionMemory['asked'] {
  if (asked === undefined || asked.from !== (subject?.agent ?? login)) return undefined;
  const { away, ...wait } = asked;
  if (subject === undefined || (subject.near !== undefined && asked.reset !== undefined)) {
    const since = away ?? nowMs;
    const goesOn = asked.reset !== undefined && nowMs < asked.reset && nowMs - since < WORKED_THROUGH_MS;
    return goesOn ? { ...wait, away: since } : undefined;
  }
  const same = sameReset(asked.reset, subject.resetAt);
  // Never seen at work: only a limit KNOWN to be another one (it came between two looks) ends the wait.
  if (away === undefined) return same || asked.reset === undefined || subject.resetAt === undefined ? asked : undefined;
  return same && asked.trigger === subject.trigger && nowMs - away < WORKED_THROUGH_MS ? wait : undefined;
}

/**
 * A ferret that is no longer a candidate — its limit reset, it was moved, it finished — has no episode left:
 * whatever it was asked or held for is over, so a new limit tomorrow is told about afresh.
 */
export function settle(
  memory: AutoMoveMemory,
  subjects: readonly AutoMoveSubject[],
  keepEnded: boolean,
  loginOf: ReadonlyMap<string, string | undefined>,
  nowMs: number,
): AutoMoveMemory {
  const current = new Map(subjects.map(subject => [subject.id, subject]));
  let next = memory;
  for (const [id, session] of Object.entries(memory.sessions)) {
    const subject = current.get(id);
    const asked = jobsWaitAfter(session.asked, subject, loginOf.get(id), nowMs);
    const atWorkStill =
      session.atWork !== undefined &&
      subject !== undefined &&
      session.atWork.key.startsWith(`${subject.trigger}|${subject.agent}|`);
    // Logins that could not be read say nothing about an ended login: what was held for one stands until they can.
    const heldStill =
      session.held !== undefined &&
      ((keepEnded && session.held.startsWith('login_ended|')) ||
        (subject !== undefined && session.held.startsWith(`${subject.trigger}|${subject.agent}|`)));
    // The logins that failed it stand as long as it is still a candidate in the SAME episode (same limit reset or sign-in).
    const failedStill =
      session.failedMoves !== undefined &&
      (subject === undefined
        ? keepEnded && session.failedMoves.key.startsWith('login_ended|')
        : sameEpisode(session.failedMoves, subject));
    // Only a live-confirmed departure clears this cache; Asks preserves the owner's No across stays.
    const proposedStill =
      session.proposed !== undefined &&
      (!loginOf.has(id) || loginOf.get(id) === undefined || loginOf.get(id) === session.proposed.from);
    // The card drawn after a move that landed and failed stands while the ferret still stands on the login it landed on.
    const landedStill =
      session.landed !== undefined &&
      (!loginOf.has(id) || loginOf.get(id) === undefined || loginOf.get(id) === session.landed.on);
    // Its resume at that reset stands while it still sits on that same reset (a lagging read), and ends with it.
    const resumedStill =
      session.resumed !== undefined && subject?.resetAt !== undefined && isoFromMs(subject.resetAt) === session.resumed;
    // Its wait is over when it is no longer parked on a limit, or on a later one.
    const waitingStill =
      session.waiting !== undefined && subject?.resetAt !== undefined && isoFromMs(subject.resetAt) === session.waiting;
    if (
      asked === session.asked &&
      atWorkStill === (session.atWork !== undefined) &&
      heldStill === (session.held !== undefined) &&
      failedStill === (session.failedMoves !== undefined) &&
      proposedStill === (session.proposed !== undefined) &&
      landedStill === (session.landed !== undefined) &&
      resumedStill === (session.resumed !== undefined) &&
      waitingStill === (session.waiting !== undefined)
    )
      continue;
    // A sweep with nothing to move is not the end of a refused try's pause: only its time is.
    const retryStill = session.retry !== undefined && nowMs < session.retry.after;
    next = withSession(next, id, entry => {
      // Named here is what can be OVER; whatever else is remembered of the ferret stays (its moves, its stay, the jobs it must still hear of).
      // The count of launches that could not be read begins anew with every mark that ends.
      const {
        asked: _asked,
        atWork,
        held,
        failedMoves,
        proposed,
        landed,
        resumed,
        waiting,
        retry,
        launchReadHold: _count,
        ...stays
      } = entry;
      return {
        ...stays,
        ...(asked === undefined ? {} : { asked }),
        ...(atWorkStill && atWork !== undefined ? { atWork } : {}),
        ...(heldStill && held !== undefined ? { held } : {}),
        ...(failedStill && failedMoves !== undefined ? { failedMoves } : {}),
        ...(proposedStill && proposed !== undefined ? { proposed } : {}),
        ...(landedStill && landed !== undefined ? { landed } : {}),
        ...(resumedStill && resumed !== undefined ? { resumed } : {}),
        ...(waitingStill && waiting !== undefined ? { waiting } : {}),
        ...(retryStill && retry !== undefined ? { retry } : {}),
      };
    });
  }
  for (const [id, from] of loginOf) {
    if (from !== undefined) next = observeStay(next, id, from, nowMs);
  }
  return next;
}

export function observeStay(memory: AutoMoveMemory, id: string, from: string, nowMs: number): AutoMoveMemory {
  const entry = sessionMemory(memory, id);
  if (entry.stay?.from === from) return memory;
  const changed = entry.stay !== undefined || (entry.proposed !== undefined && entry.proposed.from !== from);
  const { proposed, vetoTold: _told, ...rest } = entry;
  return withSession(memory, id, () => ({
    ...rest,
    stay: { from, since: isoFromMs(changed ? nowMs : 0) },
    ...(!changed && proposed !== undefined ? { proposed } : {}),
  }));
}

/** What tells this limit, sign-in or budget stop from a later one of the same ferret (the proposal's key carries it). */
export function episodeOf(subject: AutoMoveSubject, nowMs: number): string {
  if (subject.trigger === 'login_ended') return `e${String(subject.signIn ?? 0)}`;
  return subject.resetAt === undefined ? `h${String(Math.floor(nowMs / HOUR_MS))}` : `r${String(subject.resetAt)}`;
}

/**
 * Whether the owner's Yes of THIS end of the login lets a ferret move although it still holds an OLDER No. The Yes to the one question for an
 * ended login promises to move ALL of its ferrets, so an earlier No gives way:
 * - a No about an END of this login (the raise key of the row that holds it names the login's end) goes by the END, never by the clock:
 *   an earlier end's No gives way, a No of THIS end never does (the ferret's own row, or the login's `loginNo`);
 * - a No of another kind (a usage limit, a budget, a verdict) names no end, and can be given AFTER the Yes (its question may stand open when
 *   the login ends): it gives way only when its `rejectedAt` is readable and strictly before the Yes of this end; the same time, a later one
 *   or no time at all holds it.
 * A No that names no login or another login (it cannot be checked), a Yes for another target, or no Yes at all never pass. `to` absent: the
 * Yes names the target.
 */
export function yesOverOlderNo(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  no: { readonly raiseKey?: string; readonly rejectedAt?: string },
  to?: string,
): boolean {
  if (subject.trigger !== 'login_ended') return false;
  const key = loginYesKey(subject.agent, episodeOf(subject, 0));
  const yes = memory.loginYes?.[key];
  if (yes === undefined || (to !== undefined && yes.to !== to)) return false;
  if (memory.loginNo?.[key] !== undefined) return false;
  const given = proposalOfKey(no.raiseKey);
  if (given === undefined || given.from !== subject.agent) return false;
  if (given.trigger === 'login_ended') return loginYesKey(given.from, given.episode) !== key;
  const saidAt = instantMs(no.rejectedAt);
  const yesAt = instantMs(yes.at);
  return saidAt !== undefined && yesAt !== undefined && saidAt < yesAt;
}

/** A return to the same login within an hour/reset must not replay that earlier stay's Asks raise key. */
export function proposalEpisode(memory: AutoMoveMemory, id: string, episode: string): string {
  const since = instantMs(sessionMemory(memory, id).stay?.since) ?? 0;
  return since === 0 ? episode : `${episode}-s${since}`;
}

/** One quiet Activity explanation per limit/reset, independent of the wall-clock hour. */
export const vetoEpisode = (subject: AutoMoveSubject): string =>
  `${subject.trigger}|${subject.agent}|${subject.resetAt ?? subject.signIn ?? 'limit'}`;

/** The owner was already asked off this login: time never clears an open question or an owner veto. */
export const proposedFrom = (memory: AutoMoveMemory, subject: Pick<AutoMoveSubject, 'id' | 'agent'>): boolean =>
  sessionMemory(memory, subject.id).proposed?.from === subject.agent;

/**
 * Whether the owner already holds a question about ANOTHER ferret that stands on the login this one stands on, and so why this
 * ferret is asked nothing: an OPEN question holds while it is open; a No holds only for the limit it was given for (the reset it names), so
 * it never silences the login for a later limit, and never for longer than that limit lasts. An open question about a ferret that no
 * longer sits at a limit of this login (stopped, resumed, moved) is moot: it mutes nobody (`stillThere`: the ferrets this look found at a limit).
 */
export function questionAboutLogin(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  nowMs: number,
  stillThere: ReadonlySet<string>,
): 'open' | 'no' | undefined {
  let found: 'open' | 'no' | undefined;
  for (const [id, entry] of Object.entries(memory.sessions)) {
    const asked = entry.proposed;
    // A card drawn from where a ferret stands after a move that failed belongs to the login the LIMIT is on (`limitLogin`), and stands as long as it is open.
    if (id === subject.id || asked === undefined || (asked.limitLogin ?? asked.from) !== subject.agent) continue;
    if (asked.rejected !== true) {
      if (stillThere.has(id) || asked.limitLogin !== undefined) return 'open';
      continue;
    }
    const episode = proposalOfKey(asked.raiseKey)?.episode;
    if (episode?.startsWith(episodeOf(subject, nowMs)) === true) found = 'no';
  }
  return found;
}

export const sameMemory = (left: AutoMoveMemory, right: AutoMoveMemory): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

export function endRecord(
  subject: AutoMoveSubject,
  phase: LoginEndRecord['phase'],
  to: string | undefined,
  nowMs: number,
): LoginEndRecord {
  return {
    ferret: subject.id,
    login: subject.loginId ?? '',
    signIn: subject.signIn ?? 0,
    agent: subject.agent,
    phase,
    ...(to === undefined ? {} : { to }),
    at: isoFromMs(nowMs),
  };
}
