import type { z } from 'zod';
import type { MoveFailure } from '@ferretry/core-ferrets/contract';
import { autoMoveHoldKey, sessionMemory, withSession, type AutoMoveMemory, type AutoMoveSubject } from './auto-move.ts';
import type { MoveKeep, WardenAutoMovePorts } from './auto-move-service.ts';
import type { FailedMovesSchema } from './move-retry-state.ts';
import { sweepIntervalMs } from './config.ts';
import type { WardenConfig } from './protocol.ts';

type FailedMoves = z.infer<typeof FailedMovesSchema>;

/** Keep Ferrets' typed preflight result across the Warden's throwing move port. */
export class MovePreflightRefusal extends Error {
  constructor(
    readonly refusal: MoveFailure,
    /** The live pane had been let go when it was refused: the ferret may stand still, which somebody must hear of. */
    readonly paneLetGo = false,
  ) {
    super(refusal.reason);
  }
}

/**
 * The code Ferrets gives a move its harness refuses BEFORE anything is stopped, because the conversation cannot be resumed on the other
 * login (it ran a helper, it is over the copy bound, it cannot be found, or its account cannot be read; `move-login.ts`). The same
 * request is refused again at every try, so the Warden says so, offers no move command and does not ask for one to be tried again.
 */
const UNRESUMABLE = 'unresumable';

/**
 * The words Ferrets starts the refusal with when the harness's check itself broke (`move-login.ts`): it gives the same code then, but
 * nothing is known, so it is NOT for good and the old words and the command stay. A copy of a sentence, until the code says it.
 */
const COULD_NOT_CHECK = 'Ferretry could not check';

/**
 * A refusal of the Claude harness that passes with time: a helper (a background Agent) the conversation started may still be running,
 * or a helper's transcript changed while it was read. The same move works once the helper has finished (or the file is still), so it
 * is NOT for good: the command and the retry stay. A copy of the harness's two phrases (`claude-code` account.ts), until the code says it.
 */
const PASSES_WITH_TIME = /may still be running|changed or could not be read while it was being copied/u;

/** A move refused for good: trying it again, or a command that is the same request, is refused again. */
export const moveNeverSucceeds = (error: unknown): boolean =>
  error instanceof MovePreflightRefusal &&
  error.refusal.code === UNRESUMABLE &&
  !error.refusal.reason.startsWith(COULD_NOT_CHECK) &&
  !PASSES_WITH_TIME.test(error.refusal.reason);

/** These refusals can clear on a later look without changing the request. Unknown crashes remain failures. */
export const retryableMoveRefusal = (error: unknown): boolean =>
  error instanceof MovePreflightRefusal &&
  (['keep_changed', 'unusable', 'refused', 'unavailable', 'unknown_agent'].includes(error.refusal.code) ||
    (error.refusal.code === UNRESUMABLE && PASSES_WITH_TIME.test(error.refusal.reason)));

/** The typed refusals that are about the login the move was going to. Every other one keeps its own rule. */
const ABOUT_THE_TARGET = ['failed', 'unavailable', 'unknown_agent', 'keep_changed'];

/** A failed move that another login may well take: it threw, its relaunch failed, or the target could not serve it. */
export const anotherLoginMayTakeIt = (error: unknown): boolean =>
  !(error instanceof MovePreflightRefusal) || ABOUT_THE_TARGET.includes(error.refusal.code);

/**
 * What tells this limit or sign-in from a later one of the same ferret and login: the reset time, the sign-in, or — when
 * the limit gave no reset time — nothing stable, so the episode's own first instant is persisted with its first failure.
 */
const stableEpisode = (subject: AutoMoveSubject): string | undefined =>
  subject.trigger === 'login_ended'
    ? `e${String(subject.signIn ?? 0)}`
    : subject.resetAt === undefined
      ? undefined
      : `r${String(subject.resetAt)}`;

const episodeStem = (subject: Pick<AutoMoveSubject, 'trigger' | 'agent'>): string =>
  `${subject.trigger}|${subject.agent}|`;

/** The reset time a stored record stands on: the one its key names, else the one it saw first. */
const recordReset = (record: Pick<FailedMoves, 'key' | 'reset'>): number | undefined => {
  const named = /\|r(\d+)$/.exec(record.key)?.[1];
  return named === undefined ? record.reset : Number(named);
};

/**
 * Two readings of one limit's reset time differ by seconds or a minute from one look to the next; a reset further away than this is another limit
 * (the next window), which is told of again.
 */
const RESET_JITTER_MS = 5 * 60_000;

/**
 * Whether a stored record is THIS episode of the subject. A sign-in is its own number. A limit is one episode from the
 * moment it began: learning its reset time (or losing sight of it) does not end it — only a DIFFERENT known reset does.
 */
export const sameEpisode = (record: Pick<FailedMoves, 'key' | 'reset'>, subject: AutoMoveSubject): boolean => {
  if (!record.key.startsWith(episodeStem(subject))) return false;
  if (subject.trigger === 'login_ended') return record.key === episodeStem(subject) + stableEpisode(subject);
  const known = recordReset(record);
  return known === undefined || subject.resetAt === undefined || Math.abs(known - subject.resetAt) <= RESET_JITTER_MS;
};

/** A record that began without a reset time keeps the first one it sees, so a later DIFFERENT one is told apart. */
const withReset = (record: FailedMoves, subject: AutoMoveSubject): FailedMoves =>
  record.reset !== undefined || subject.resetAt === undefined || recordReset(record) !== undefined
    ? record
    : { ...record, reset: subject.resetAt };

/** The record of this episode: `undefined` when the ferret has none yet, or it is of an earlier one. */
const episodeOf = (memory: AutoMoveMemory, subject: AutoMoveSubject): FailedMoves | undefined => {
  const failed = sessionMemory(memory, subject.id).failedMoves;
  return failed !== undefined && sameEpisode(failed, subject) ? failed : undefined;
};

/** The key of this episode's record: the standing one, else the one the first write persists (never computed at report time). */
const keyOf = (memory: AutoMoveMemory, subject: AutoMoveSubject, nowMs: number): string =>
  episodeOf(memory, subject)?.key ?? episodeStem(subject) + (stableEpisode(subject) ?? `since:${String(nowMs)}`);

/** The episode's key as stored, for the lead's report; `undefined` until the ledger holds the episode. */
export const episodeKeyOf = (memory: AutoMoveMemory, subject: AutoMoveSubject): string | undefined =>
  episodeOf(memory, subject)?.key;

/** Whether the ledger already holds this episode's record. */
export const hasEpisode = (memory: AutoMoveMemory, subject: AutoMoveSubject): boolean =>
  episodeOf(memory, subject) !== undefined;

/**
 * The episode learns its reset time the moment a sweep sees it, BEFORE any guard (an owner's open card, the hourly cap,
 * a pause) can return for the ferret: a record that began without one keeps the first it sees, so a DIFFERENT later reset
 * is told apart whatever held the ferret in between. A ferret with no record of this episode has nothing to learn into.
 */
export function learnReset(memory: AutoMoveMemory, subject: AutoMoveSubject): AutoMoveMemory {
  if (subject.trigger === 'login_ended') return memory;
  const same = episodeOf(memory, subject);
  if (same === undefined) return memory;
  const learned = withReset(same, subject);
  return learned === same ? memory : withSession(memory, subject.id, entry => ({ ...entry, failedMoves: learned }));
}

/** The logins (their credential ids) a move off this login failed onto in this episode, the oldest failure first. */
export function failedTargets(memory: AutoMoveMemory, subject: AutoMoveSubject): readonly string[] {
  return episodeOf(memory, subject)?.logins ?? [];
}

type Login = { readonly wrapper: string; readonly credential: { readonly id: string } };

/** Where this login stands in the failures: its place, or -1 for one that has not failed. Only its own credential id counts: a wrapper spelled like another login's id is not that login. */
const failedAt = (failed: readonly string[], runtime: Login): number =>
  failed.findIndex(tried => tried === runtime.credential.id);

/** Whether a move onto this runtime already failed this episode: by its LOGIN, however many wrappers reach it. */
export const hasFailed = (failed: readonly string[], runtime: Login): boolean => failedAt(failed, runtime) >= 0;

/**
 * The ready logins in the order to try them: one that has not failed this ferret first, in the order given; then the
 * ones that have, the longest ago first. Nothing is ever dropped, so a passing outage is tried again.
 */
export function untriedFirst<T extends Login>(ready: readonly T[], failed: readonly string[]): readonly T[] {
  return ready.toSorted((left, right) => failedAt(failed, left) - failedAt(failed, right));
}

/** The longest pause between two tries of one ferret's move. */
const MAX_PAUSE_MS = 60 * 60_000;

/** Remember a failed target and pause: the sweep interval, doubled for every further failure, an hour at most. */
export function failedOnto(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  /** The runtime the move failed onto: the LOGIN is remembered, so two wrappers of one login are one failure. */
  target: Login,
  nowMs: number,
  config: WardenConfig,
): AutoMoveMemory {
  const same = episodeOf(memory, subject);
  const login = target.credential.id;
  const key = keyOf(memory, subject, nowMs);
  const count = (same?.count ?? 0) + 1;
  const base = sweepIntervalMs(config);
  const pause = Math.max(base, Math.min(MAX_PAUSE_MS, base * 2 ** Math.min(count - 1, 20)));
  return withSession(memory, subject.id, entry => ({
    ...entry,
    held: autoMoveHoldKey(subject, 'retry'),
    failedMoves: withReset(
      {
        ...same,
        key,
        logins: [...(same?.logins.filter(tried => tried !== login) ?? []), login],
        count,
      },
      subject,
    ),
    retry: { key: autoMoveHoldKey(subject, 'retry'), after: nowMs + pause, to: target.wrapper },
  }));
}

/**
 * Remember, in a ledger write, that this episode exists. The episode's key (and, with no reset time, its first instant)
 * is fixed by the first write that holds it. Nothing here remembers who was told: the owner's notice is one keyed raise.
 */
export function recordEpisode(memory: AutoMoveMemory, subject: AutoMoveSubject, nowMs: number): AutoMoveMemory {
  const same = episodeOf(memory, subject);
  const key = keyOf(memory, subject, nowMs);
  return withSession(memory, subject.id, entry => ({
    ...entry,
    failedMoves: withReset(same ?? { key, logins: [], count: 0 }, subject),
  }));
}

/** How long a ferret may be found at work and its jobs' wait still go on: a message to a full login meets the limit there in moments. */
export const WORKED_THROUGH_MS = 3 * 60_000;

/** For how long a ferret may be at work on a full login before its refused move is a failure like any other: a turn there meets the limit in moments. */
const AT_WORK_MS = 10 * 60_000;
/** Two such refusals further apart than this are of two turns: more than the longest time between two looks. */
const AT_WORK_GAP_MS = 20 * 60_000;

/**
 * A move at the limit that was refused because a turn of the ferret was running (a message is tried on the full login first): that is "not
 * now" and no failure. `undefined` where it is one: another reason, or a turn that has run too long, so that a stuck one is not kept silent.
 * The wait for its jobs goes on as it was BEFORE the try, for the first moments: while a turn runs no job is proved to be left behind, so
 * the look saw none and took the wait for over.
 */
export function refusedAtWork(
  memory: AutoMoveMemory,
  before: AutoMoveMemory,
  subject: AutoMoveSubject,
  nowMs: number,
  error: unknown,
): AutoMoveMemory | undefined {
  if (!(error instanceof MovePreflightRefusal) || error.refusal.atWork !== true || error.paneLetGo) return undefined;
  const key = autoMoveHoldKey(subject, 'at_work');
  const { atWork, asked } = sessionMemory(before, subject.id);
  const since = atWork?.key === key && nowMs - atWork.last < AT_WORK_GAP_MS ? atWork.since : nowMs;
  if (nowMs - since >= AT_WORK_MS) return undefined;
  return withSession(memory, subject.id, entry => ({
    ...entry,
    ...(asked === undefined || nowMs - since >= WORKED_THROUGH_MS ? {} : { asked }),
    atWork: { key, since, last: nowMs },
  }));
}

/** The pause of a refused move BEFORE the limit: its own key, so it never keeps the limit's rule (or an owner's Yes) waiting. */
const NEAR_RETRY = 'near_retry';

export function retryPending(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  nowMs: number,
  approved = false,
): boolean {
  const retry = sessionMemory(memory, subject.id).retry;
  if (retry === undefined || nowMs >= retry.after) return false;
  return (
    retry.key === autoMoveHoldKey(subject, 'retry') ||
    (subject.near !== undefined && !approved && retry.key === autoMoveHoldKey(subject, NEAR_RETRY))
  );
}

/**
 * Whether a refused move before the limit is nobody's business: Ferrets refused it before it touched anything, and no other login
 * would change that (a helper of the ferret's still runs, say). Nothing is wrong with the ferret, it works on where it is.
 */
export const refusedUntouched = (error: unknown): error is MovePreflightRefusal =>
  error instanceof MovePreflightRefusal && !error.paneLetGo && !anotherLoginMayTakeIt(error);

/** Its pause: a look, or an hour when the same move is refused for good. Nothing else is remembered, so the limit's rule finds no trace. */
export function nearRetryLater(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  nowMs: number,
  config: WardenConfig,
  error: unknown,
): AutoMoveMemory {
  const pause = moveNeverSucceeds(error) ? MAX_PAUSE_MS : sweepIntervalMs(config);
  return withSession(memory, subject.id, entry => ({
    ...entry,
    retry: { key: autoMoveHoldKey(subject, NEAR_RETRY), after: nowMs + pause },
  }));
}

export function retryLater(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  nowMs: number,
  config: WardenConfig,
  /** An approved move's pause is about the login the owner approved: their Yes to another login does not wait. */
  to?: string,
): AutoMoveMemory {
  return withSession(memory, subject.id, entry => ({
    ...entry,
    held: autoMoveHoldKey(subject, 'retry'),
    retry: {
      key: autoMoveHoldKey(subject, 'retry'),
      after: nowMs + sweepIntervalMs(config),
      ...(to === undefined ? {} : { to }),
    },
  }));
}

/** A failed launch read is retryable; three consecutive looks tell the lead (or the owner's quiet list) once. */
export async function readMoveLaunch(
  ports: Pick<WardenAutoMovePorts, 'launchOf' | 'lead'>,
  subject: AutoMoveSubject,
  memory: AutoMoveMemory,
  nowMs: number,
): Promise<{ readonly launch?: MoveKeep; readonly memory: AutoMoveMemory }> {
  const launch = await ports.launchOf(subject.id).catch(() => undefined);
  const previous = sessionMemory(memory, subject.id).launchReadHold;
  if (launch !== undefined) {
    if (previous === undefined) return { launch, memory };
    return { launch, memory: withSession(memory, subject.id, ({ launchReadHold: _hold, ...entry }) => entry) };
  }
  const key = autoMoveHoldKey(subject, 'launch_unread');
  const hold =
    previous?.key === key
      ? { ...previous, looks: Math.min(3, previous.looks + 1) }
      : { key, looks: 1, since: nowMs, told: false };
  if (hold.looks >= 3 && !hold.told && ports.lead !== undefined) {
    const result = await ports
      .lead({
        sessionId: subject.id,
        causeKey: key + ':' + hold.since,
        cause: {
          kind: 'cannot_move',
          from: subject.agent,
          because: 'its login needs a move',
          why: {
            code: 'unexpected',
            reason:
              'Its current model and effort could not be read for three checks. It stays where it is; the Warden checks again.',
          },
        },
      })
      .catch(() => undefined);
    hold.told = result !== undefined && result !== 'unsent';
  }
  return { memory: withSession(memory, subject.id, entry => ({ ...entry, launchReadHold: hold })) };
}
