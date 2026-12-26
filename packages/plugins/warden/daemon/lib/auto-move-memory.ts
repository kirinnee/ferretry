import { HOUR_MS } from './auto-move-words.ts';
import { sameEpisode } from './move-retry.ts';
import { proposalOfKey } from './move-proposal.ts';
import { instantMs, isoFromMs } from './time.ts';
import {
  type LoginEndRecord,
  type AutoMoveMemory,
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
    const askedStill = session.asked !== undefined && subject !== undefined && session.asked.from === subject.agent;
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
    // Its resume at that reset stands while it still sits on that same reset (a lagging read), and ends with it.
    const resumedStill =
      session.resumed !== undefined && subject?.resetAt !== undefined && isoFromMs(subject.resetAt) === session.resumed;
    // Its wait is over when it is no longer parked on a limit, or on a later one.
    const waitingStill =
      session.waiting !== undefined && subject?.resetAt !== undefined && isoFromMs(subject.resetAt) === session.waiting;
    if (
      askedStill === (session.asked !== undefined) &&
      heldStill === (session.held !== undefined) &&
      failedStill === (session.failedMoves !== undefined) &&
      proposedStill === (session.proposed !== undefined) &&
      resumedStill === (session.resumed !== undefined) &&
      waitingStill === (session.waiting !== undefined)
    )
      continue;
    // A sweep with nothing to move is not the end of a refused try's pause: only its time is.
    const retryStill = session.retry !== undefined && nowMs < session.retry.after;
    next = withSession(next, id, entry => ({
      moves: entry.moves,
      ...(entry.stay === undefined ? {} : { stay: entry.stay }),
      ...(entry.vetoTold === undefined ? {} : { vetoTold: entry.vetoTold }),
      ...(askedStill && entry.asked !== undefined ? { asked: entry.asked } : {}),
      ...(heldStill && entry.held !== undefined ? { held: entry.held } : {}),
      ...(failedStill && entry.failedMoves !== undefined ? { failedMoves: entry.failedMoves } : {}),
      ...(proposedStill && entry.proposed !== undefined ? { proposed: entry.proposed } : {}),
      ...(resumedStill && entry.resumed !== undefined ? { resumed: entry.resumed } : {}),
      ...(waitingStill && entry.waiting !== undefined ? { waiting: entry.waiting } : {}),
      ...(retryStill && entry.retry !== undefined ? { retry: entry.retry } : {}),
    }));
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
 * Whether the owner's Yes of THIS end of the login lets a ferret move although it still holds an OLDER No. A No is tied to its own end
 * (the login and its sign-in number, read from the raise key of the row that holds it): a No of an earlier end counts for nothing in a later
 * one, and a Yes counts only for the end it was given for. Goes by the end, never by the clock. It never passes: a No of THIS end (the
 * ferret's own row, or the login's `loginNo`), a No that names no END of this login (a question about a usage limit, a budget or a verdict, or
 * no raise key: it cannot be tied to an end), a Yes for another target, or
 * no Yes at all. `to` absent: the Yes names the target.
 */
export function yesOverOlderNo(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  no: { readonly raiseKey?: string },
  to?: string,
): boolean {
  if (subject.trigger !== 'login_ended') return false;
  const here = episodeOf(subject, 0);
  const key = loginYesKey(subject.agent, here);
  const yes = memory.loginYes?.[key];
  if (yes === undefined || (to !== undefined && yes.to !== to)) return false;
  if (memory.loginNo?.[key] !== undefined) return false;
  const given = proposalOfKey(no.raiseKey);
  // Only a No to a question about an ENDED login of this login can be an older end's: a No to a limit, a budget or a verdict says "stay" for
  // another reason and names no end. Both ends are read by the one helper that tells ends apart.
  return (
    given !== undefined &&
    given.trigger === 'login_ended' &&
    given.from === subject.agent &&
    loginYesKey(given.from, given.episode) !== key
  );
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
    if (id === subject.id || asked === undefined || asked.from !== subject.agent) continue;
    if (asked.rejected !== true) {
      if (stillThere.has(id)) return 'open';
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
