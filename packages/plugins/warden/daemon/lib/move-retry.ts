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
  constructor(readonly refusal: MoveFailure) {
    super(refusal.reason);
  }
}

/** These refusals can clear on a later look without changing the request. Unknown crashes remain failures. */
export const retryableMoveRefusal = (error: unknown): boolean =>
  error instanceof MovePreflightRefusal &&
  ['keep_changed', 'unusable', 'refused', 'unavailable', 'unknown_agent'].includes(error.refusal.code);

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

/** Whether a stored episode key is THIS episode of the subject (a reset-less one is the one standing since its first instant). */
export const sameEpisode = (key: string, subject: AutoMoveSubject): boolean => {
  const stable = stableEpisode(subject);
  return stable === undefined ? key.startsWith(`${episodeStem(subject)}since:`) : key === episodeStem(subject) + stable;
};

/** The record of this episode: `undefined` when the ferret has none yet, or it is of an earlier one. */
const episodeOf = (memory: AutoMoveMemory, subject: AutoMoveSubject): FailedMoves | undefined => {
  const failed = sessionMemory(memory, subject.id).failedMoves;
  return failed !== undefined && sameEpisode(failed.key, subject) ? failed : undefined;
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

/** The logins a move off this login failed onto in this episode, the oldest failure first. */
export function failedTargets(memory: AutoMoveMemory, subject: AutoMoveSubject): readonly string[] {
  return episodeOf(memory, subject)?.to ?? [];
}

/**
 * The ready logins in the order to try them: one that has not failed this ferret first, in the order given; then the
 * ones that have, the longest ago first. Nothing is ever dropped, so a passing outage is tried again.
 */
export function untriedFirst<T extends { readonly wrapper: string }>(
  ready: readonly T[],
  failed: readonly string[],
): readonly T[] {
  return ready.toSorted((left, right) => failed.indexOf(left.wrapper) - failed.indexOf(right.wrapper));
}

/** The longest pause between two tries of one ferret's move. */
const MAX_PAUSE_MS = 60 * 60_000;

/** Remember a failed target and pause: the sweep interval, doubled for every further failure, an hour at most. */
export function failedOnto(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  target: string,
  nowMs: number,
  config: WardenConfig,
): AutoMoveMemory {
  const same = episodeOf(memory, subject);
  const key = keyOf(memory, subject, nowMs);
  const count = (same?.count ?? 0) + 1;
  const base = sweepIntervalMs(config);
  const pause = Math.max(base, Math.min(MAX_PAUSE_MS, base * 2 ** Math.min(count - 1, 20)));
  return withSession(memory, subject.id, entry => ({
    ...entry,
    held: autoMoveHoldKey(subject, 'retry'),
    failedMoves: { ...same, key, to: [...(same?.to.filter(tried => tried !== target) ?? []), target], count },
    retry: { key: autoMoveHoldKey(subject, 'retry'), after: nowMs + pause, to: target },
  }));
}

const flagged = (memory: AutoMoveMemory, subject: AutoMoveSubject, flag: 'told' | 'reported'): boolean =>
  episodeOf(memory, subject)?.[flag] === true;

/** Whether the owner already heard, this episode, that no login is left (by either failure path). */
export const exhaustedTold = (memory: AutoMoveMemory, subject: AutoMoveSubject): boolean =>
  flagged(memory, subject, 'told');

/** Whether the lead was already handed this episode's one report (the lead call confirmed it). */
export const exhaustedReported = (memory: AutoMoveMemory, subject: AutoMoveSubject): boolean =>
  flagged(memory, subject, 'reported');

/**
 * Remember, in a ledger write, that this episode exists, or that its owner was told / its lead handed the report. The
 * episode's key (and, with no reset time, its first instant) is fixed by the first write that holds it.
 */
export function markExhausted(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  flag: 'told' | 'reported' | undefined,
  nowMs: number,
): AutoMoveMemory {
  const same = episodeOf(memory, subject);
  const key = keyOf(memory, subject, nowMs);
  return withSession(memory, subject.id, entry => ({
    ...entry,
    failedMoves: { ...(same ?? { key, to: [], count: 0 }), ...(flag === undefined ? {} : { [flag]: true }) },
  }));
}

export function retryPending(memory: AutoMoveMemory, subject: AutoMoveSubject, nowMs: number): boolean {
  const retry = sessionMemory(memory, subject.id).retry;
  return retry?.key === autoMoveHoldKey(subject, 'retry') && nowMs < retry.after;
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
