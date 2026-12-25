/**
 * THE FIX LADDER'S BUDGETS (Warden design: "The fix ladder"; build piece 7).
 *
 *   Nudge → Resume → Restart → (Move: Unit E's) → Stop + tell the lead
 *
 * Cheap and safe first, and every step has a budget:
 *
 *   nudge    2 tries per episode: a second line only when the first never reached the ferret
 *   resume   1 per episode: Escape, then the resume words
 *   restart  at most 3 in 30 minutes — late on purpose, because a restart can lose context
 *   stop     what is left when the budgets are spent; the lead is told in one line
 *
 * "Waits between tries grow: 10 s, 20 s, 40 s, up to 5 min. A quiet 10 minutes resets them." A try here is an act that was
 * refused by the live gate or did not take, so a ferret that cannot be acted on now is looked at again soon, then less often,
 * and never hammered.
 *
 * Pure: no IO, no clock, no globals.
 */

/**
 * What the ladder's gate says when the MACHINE holds an act, not anything about the ferret. Such a refusal sent nothing and learnt
 * nothing, so it counts as no try and spends no delay: the act is looked at again at the next look (see `heldByMachine`).
 */
export const MACHINE_HELD = {
  overloaded: 'the machine is overloaded',
  startsHeld: 'the machine holds starts or its reading is unavailable',
  daemonBusy: 'the daemon itself is late or out of memory',
} as const;

/** Whether a gate refusal is the machine's hold (so no try is counted and no delay is spent). */
export function heldByMachine(reason: string | undefined): boolean {
  return reason !== undefined && (Object.values(MACHINE_HELD) as string[]).includes(reason);
}

/** Nudges tried in one episode. */
export const NUDGE_BUDGET = 2;
/** Restarts of one ferret within {@link RESTART_WINDOW_MS}. */
export const RESTART_BUDGET = 3;
export const RESTART_WINDOW_MS = 30 * 60_000;

/** The first wait, doubled by each try after it. */
const WAIT_FIRST_MS = 10_000;
/** No wait is longer than this. */
const WAIT_CAP_MS = 5 * 60_000;
/** A ferret left alone this long starts its waits again. */
export const QUIET_RESET_MS = 10 * 60_000;

/** How many tries were made at a ferret, and when the newest one was. */
export interface Tries {
  readonly count: number;
  readonly lastAtMs: number;
}

/** The wait after the `count`-th try: 10 s, 20 s, 40 s … up to 5 min. */
// read-scoped: none — arithmetic over retry counts; returns milliseconds and reads no text
export function waitAfterTries(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(WAIT_CAP_MS, WAIT_FIRST_MS * 2 ** Math.min(Math.floor(count) - 1, 16));
}

/** Count one more try. Tries from before a quiet {@link QUIET_RESET_MS} are forgotten: the wait starts again; action budgets are retained. */
export function recordTry(previous: Tries | undefined, nowMs: number): Tries {
  if (previous === undefined || nowMs - previous.lastAtMs >= QUIET_RESET_MS) return { count: 1, lastAtMs: nowMs };
  return { count: previous.count + 1, lastAtMs: nowMs };
}

/** How long a ferret must still be left alone, or 0. */
// read-scoped: none — arithmetic over retry counts and clock instants; returns milliseconds and reads no text
export function waitLeftMs(tries: Tries | undefined, nowMs: number): number {
  if (tries === undefined || nowMs - tries.lastAtMs >= QUIET_RESET_MS) return 0;
  return Math.max(0, Math.min(tries.lastAtMs, nowMs) + waitAfterTries(tries.count) - nowMs);
}

/** The restarts that still count: those within the last {@link RESTART_WINDOW_MS}. A stamp that cannot be read is kept as counted. */
export function restartsInWindow(stamps: readonly string[] | undefined, nowMs: number): readonly string[] {
  return (stamps ?? []).filter(stamp => {
    const ms = Date.parse(stamp);
    return !Number.isFinite(ms) || nowMs - ms < RESTART_WINDOW_MS;
  });
}

/** Whether one more restart is within the budget. */
export const restartAllowed = (stamps: readonly string[] | undefined, nowMs: number): boolean =>
  restartsInWindow(stamps, nowMs).length < RESTART_BUDGET;

/** The restarts after one more at `nowMs`; the stamps outside the window are dropped. */
export const withRestart = (stamps: readonly string[] | undefined, nowMs: number): readonly string[] => [
  ...restartsInWindow(stamps, nowMs),
  new Date(nowMs).toISOString(),
];

/** Freeze a future stamp at the first observed "now"; callers persist this before waiting or acting. */
export const clampRetry = (tries: Tries, nowMs: number): Tries => ({
  ...tries,
  lastAtMs: Math.min(tries.lastAtMs, nowMs),
});
export const clampRestarts = (stamps: readonly string[], nowMs: number): readonly string[] =>
  stamps.map(stamp => {
    const at = Date.parse(stamp);
    return Number.isFinite(at) && at > nowMs ? new Date(nowMs).toISOString() : stamp;
  });
