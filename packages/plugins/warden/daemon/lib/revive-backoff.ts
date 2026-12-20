/**
 * Revive retries: how long a ferret that keeps dying waits before each revive, and when it goes to another login.
 *
 * THE RULE (design: lifecycle "Harness crashed", how-it-works "The fix ladder", limits "Gave up restarting a crashed
 * ferret"). A ferret that dies is brought back after a wait that doubles with each death in a row — 10 s, 20 s, 40 s … up to
 * 5 minutes — and a quiet 10 minutes starts it over. The THIRD death in a row on one login is not revived in place: the
 * ferret is moved to another login (the move itself is `auto-move`'s guard, never decided here). One clean revive — no death
 * for a quiet stretch — turns the count off, and so does a move: the count belongs to ONE login.
 *
 * The streak is kept on its own ({@link ReviveStreak}: the login and the revives made on it), apart from the rolling-hour history
 * the cap reads (`recent`, which spans logins): a ferret revived on A, moved to B and dead again on B starts B's count at one.
 *
 * Pure: no IO, no clock, no globals.
 */

import { instantMs } from './time.ts';

/** The wait before the first revive of a streak; each next one doubles. */
export const REVIVE_WAIT_FIRST_MS = 10_000;

/** The longest wait before any revive. */
export const REVIVE_WAIT_CEILING_MS = 5 * 60_000;

/** No death for this long ends a streak: the next death starts at the first wait again. */
export const REVIVE_QUIET_RESET_MS = 10 * 60_000;

/** The death that goes to another login rather than being revived in place: the third in a row on one login. */
export const REVIVE_MOVE_AT_CRASH = 3;

/** How many revives of one streak are kept: far more than the move needs, so the document stays small. */
export const REVIVE_STREAK_KEPT = 10;

/** The revives of ONE login that follow each other (oldest first). `login` is absent for a ferret whose record names none. */
export interface ReviveStreak {
  readonly login?: string;
  readonly times: readonly string[];
}

/** What the Warden remembers of one ferret's revives, as far as the streak reads it. */
export interface ReviveStreakRecord {
  readonly streak?: ReviveStreak;
}

/** The streak after a revive at `at` on `login`: the same login carries on, another login starts over at one. */
export function withRevive(previous: ReviveStreak | undefined, login: string | undefined, at: string): ReviveStreak {
  const same = previous !== undefined && previous.login === login;
  return {
    ...(login === undefined ? {} : { login }),
    times: [...(same ? previous.times : []), at].slice(-REVIVE_STREAK_KEPT),
  };
}

/** How long a ferret waits before its `attempt`-th revive in a streak (1 is the first): 10 s, 20 s, 40 s … 5 min. */
export function reviveWaitMs(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt < 1) return 0;
  return Math.min(REVIVE_WAIT_CEILING_MS, REVIVE_WAIT_FIRST_MS * 2 ** (Math.min(Math.floor(attempt), 30) - 1));
}

/**
 * How many times the ferret was revived in the streak this death (at `diedMs`) ends: walking back from the death, a revive
 * counts while no quiet stretch lies between it and the next one. A ferret on another login than the streak's starts a
 * streak of its own (none recorded reads as none: the login is part of the identity).
 */
export function reviveStreak(
  record: ReviveStreakRecord | undefined,
  login: string | undefined,
  diedMs: number,
): number {
  const streak = record?.streak;
  if (streak === undefined || streak.login !== login) return 0;
  const revives = streak.times
    .map(at => instantMs(at))
    .filter((ms): ms is number => ms !== undefined && ms < diedMs)
    .toSorted((left, right) => right - left);
  let count = 0;
  let next = diedMs;
  for (const at of revives) {
    if (next - at > REVIVE_QUIET_RESET_MS) break;
    count++;
    next = at;
  }
  return count;
}

/** What a death does next. */
export type ReviveStep =
  /** Not yet: it is due at `dueMs`. Nothing is recorded, so the next sweep asks again. */
  | { readonly kind: 'wait'; readonly dueMs: number }
  /** Start it again where it was. */
  | { readonly kind: 'revive'; readonly crash: number }
  /** Its third crash on this login in a row: another login, not this one. */
  | { readonly kind: 'move'; readonly crash: number };

/**
 * What the death at `diedMs` does at `nowMs`: wait out the backoff, revive in place, or move. `crash` counts this death in its
 * streak (1 for the first). The wait is measured from the death, and a move waits like any other revive.
 */
export function reviveStep(
  record: ReviveStreakRecord | undefined,
  login: string | undefined,
  diedMs: number,
  nowMs: number,
): ReviveStep {
  const crash = reviveStreak(record, login, diedMs) + 1;
  const dueMs = diedMs + reviveWaitMs(crash);
  if (nowMs < dueMs) return { kind: 'wait', dueMs };
  return crash >= REVIVE_MOVE_AT_CRASH && login !== undefined ? { kind: 'move', crash } : { kind: 'revive', crash };
}
