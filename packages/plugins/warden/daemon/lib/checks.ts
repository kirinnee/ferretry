/**
 * THE THREE CHECKS (Warden design: "Three questions"; build piece 24): for every ferret, all the time,
 *
 *   Started?   the launch reached a working prompt — a grace window covers boot, sign-in and compaction
 *   Progress?  work is moving — judged against THIS ferret's own pace, never a flat "no output for 5 minutes"
 *   Ready?     it can take a message now — no menu, dialog, permission ask, limit or compaction
 *
 * A different answer is a different fix: a ferret that is not started is the start's business, one that is making no
 * progress goes up the fix ladder, one that is not ready is HELD (messages wait, the screen's own fix applies). A ferret can make
 * progress and still not be ready (a long build with a dialog open).
 *
 * ═══ EACH FERRET'S OWN PACE ═══
 *
 * "Hung: no progress for 3 times this ferret's normal gap, at least 10 minutes." The normal gap is learned from the ferret itself: the
 * time between two strong life signs (the transcript grew, the token or work counter advanced) of the same turn, as an
 * exponentially weighted average. A ferret that thinks for 15 minutes at a time learns a slow pace and is not called hung at
 * 10; one that has shown too little to learn from has NO learned pace and keeps the fixed settings.
 *
 * Pure: no IO, no clock, no globals.
 */

import { instantMs } from './time.ts';
import type { WardenLivenessLedger } from './types.ts';

/** Grace after a launch: boot and sign-in are never "hung". */
export const GRACE_AFTER_LAUNCH_SECONDS = 180;
/** Grace after a sign-in or a compaction. */
export const GRACE_AFTER_COMPACTION_SECONDS = 120;

/** Hung: this many times the ferret's normal gap … */
export const HUNG_FACTOR = 3;
/** … but never sooner than this … */
export const HUNG_FLOOR_SECONDS = 10 * 60;

/** Gaps needed before a pace is believed. */
export const MIN_PACE_SAMPLES = 5;
/** How much a new gap moves the average. */
const PACE_WEIGHT = 0.3;

/** A ferret's normal gap between strong life signs. */
export interface Pace {
  /** The weighted average gap, seconds. */
  readonly gapSeconds: number;
  /** Gaps it was learned from. */
  readonly samples: number;
}

/** What is remembered of one ferret's pace: its learned gap and the strong life sign the next gap is measured from. */
export interface PaceTrack {
  readonly turn: number;
  /** The newest strong life sign folded in, this turn. */
  readonly lastStrongAt?: string;
  readonly pace?: Pace;
}

/** The newest strong life sign of a ledger: the transcript grew, the token count or a work counter advanced. */
export function strongStamp(ledger: WardenLivenessLedger): string | undefined {
  let newest: string | undefined;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const stamp of [ledger.lastTranscriptAt, ledger.lastTokenAdvanceAt, ledger.lastCounterAdvanceAt]) {
    const ms = instantMs(stamp);
    if (stamp === undefined || ms === undefined || ms <= newestMs) continue;
    newest = stamp;
    newestMs = ms;
  }
  return newest;
}

/**
 * Fold one look's ledger into a ferret's pace. A new strong life sign adds one gap — the time since the previous one OF THE SAME
 * TURN: the idle time between turns is the owner's, never the ferret's pace.
 */
export function foldPace(previous: PaceTrack | undefined, ledger: WardenLivenessLedger, turn: number): PaceTrack {
  const same = previous?.turn === turn;
  const pace = previous?.pace;
  const stamp = strongStamp(ledger);
  const before = same ? previous.lastStrongAt : undefined;
  const nowMs = instantMs(stamp);
  const beforeMs = instantMs(before);
  if (stamp === undefined || nowMs === undefined) return same ? previous : { turn, ...paceOf(pace) };
  if (beforeMs === undefined || nowMs <= beforeMs) return { turn, lastStrongAt: before ?? stamp, ...paceOf(pace) };
  const gap = (nowMs - beforeMs) / 1000;
  const learned: Pace =
    pace === undefined
      ? { gapSeconds: gap, samples: 1 }
      : { gapSeconds: pace.gapSeconds + PACE_WEIGHT * (gap - pace.gapSeconds), samples: pace.samples + 1 };
  return { turn, lastStrongAt: stamp, pace: learned };
}

const paceOf = (pace: Pace | undefined): { readonly pace?: Pace } => (pace === undefined ? {} : { pace });

/**
 * How long without progress makes THIS ferret hung, or `undefined` when its pace is not yet learned (the fixed settings
 * stand): {@link HUNG_FACTOR} times its normal gap, at least {@link HUNG_FLOOR_SECONDS}.
 */
export function hungAfterSeconds(pace: Pace | undefined): number | undefined {
  if (pace === undefined || pace.samples < MIN_PACE_SAMPLES) return undefined;
  return Math.max(HUNG_FLOOR_SECONDS, HUNG_FACTOR * pace.gapSeconds);
}

// ── Started ─────────────────────────────────────────────────────────────────────────────────────

export interface StartedInput {
  readonly nowMs: number;
  /** When the launch was announced, when this run knows it. */
  readonly launchedAtMs?: number;
  /** When a sign-in or compaction was last announced. */
  readonly compactedAtMs?: number;
  /** Whether the ferret has shown any life sign since it was launched (the first turn began). */
  readonly firstSign: boolean;
}

/** `grace`: inside the window, nothing counts against it. `started`: it works. `not-started`: the window passed and it never began. */
export type StartedCheck =
  | { readonly state: 'grace'; readonly untilMs: number }
  | { readonly state: 'started' }
  | { readonly state: 'not-started' };

/** The end of the grace window a launch and a compaction leave, or `undefined` when neither is known. */
export function graceUntilMs(input: Pick<StartedInput, 'launchedAtMs' | 'compactedAtMs'>): number | undefined {
  const ends = [
    input.launchedAtMs === undefined ? undefined : input.launchedAtMs + GRACE_AFTER_LAUNCH_SECONDS * 1000,
    input.compactedAtMs === undefined ? undefined : input.compactedAtMs + GRACE_AFTER_COMPACTION_SECONDS * 1000,
  ].filter((end): end is number => end !== undefined);
  return ends.length === 0 ? undefined : Math.max(...ends);
}

/**
 * Started? A ferret is in grace until the later of its launch and compaction windows ends; after it, one that has shown no
 * life sign at all never started. A ferret whose launch this run never heard of has no window, and a life sign settles it.
 */
export function startedCheck(input: StartedInput): StartedCheck {
  const until = graceUntilMs(input);
  if (until !== undefined && input.nowMs < until) return { state: 'grace', untilMs: until };
  return input.firstSign ? { state: 'started' } : { state: 'not-started' };
}

// ── Ready ───────────────────────────────────────────────────────────────────────────────────────

export interface ReadyInput {
  readonly turnState?: 'working' | 'your-turn' | 'needs-input';
  /** Something its pane asks the person at the keyboard: a command prompt, a menu. */
  readonly prompt?: unknown;
  readonly permissionRequest?: unknown;
  readonly dialog?: unknown;
  /** A compaction is under way (its grace window has not ended). */
  readonly compacting?: boolean;
}

/** Why a ferret cannot take a message now, or `undefined` when it can. */
export function notReadyReason(input: ReadyInput): string | undefined {
  if (input.compacting === true) return 'it is compacting its conversation';
  if (
    input.turnState === 'needs-input' ||
    input.permissionRequest !== undefined ||
    input.dialog !== undefined ||
    input.prompt !== undefined
  )
    return 'it is waiting on a prompt, a dialog or a permission';
  return undefined;
}

/** The three answers about one ferret, for the sweep and the views. */
export interface FerretChecks {
  readonly started: StartedCheck;
  /** Seconds since its freshest strong life sign (`undefined`: none seen), and how long without one makes it hung (`undefined`: fixed settings). */
  readonly progress: { readonly quietSeconds?: number; readonly hungAfterSeconds?: number; readonly hung: boolean };
  readonly ready: { readonly ready: boolean; readonly reason?: string };
}

/** All three checks of one ferret from what the monitor holds of it. */
export function ferretChecks(
  started: StartedInput,
  ledger: WardenLivenessLedger | undefined,
  pace: Pace | undefined,
  ready: ReadyInput,
): FerretChecks {
  const stamp = ledger === undefined ? undefined : strongStamp(ledger);
  const stampMs = instantMs(stamp);
  const quietSeconds = stampMs === undefined ? undefined : Math.max(0, (started.nowMs - stampMs) / 1000);
  const limit = hungAfterSeconds(pace);
  const why = notReadyReason({ ...ready, compacting: ready.compacting ?? compactionOpen(started) });
  return {
    started: startedCheck({ ...started, firstSign: started.firstSign || stamp !== undefined }),
    progress: {
      ...(quietSeconds === undefined ? {} : { quietSeconds }),
      ...(limit === undefined ? {} : { hungAfterSeconds: limit }),
      hung: quietSeconds !== undefined && limit !== undefined && quietSeconds >= limit,
    },
    ready: why === undefined ? { ready: true } : { ready: false, reason: why },
  };
}

/** Whether a compaction's grace window is still open. */
export function compactionOpen(input: Pick<StartedInput, 'nowMs' | 'compactedAtMs'>): boolean {
  return input.compactedAtMs !== undefined && input.nowMs < input.compactedAtMs + GRACE_AFTER_COMPACTION_SECONDS * 1000;
}
