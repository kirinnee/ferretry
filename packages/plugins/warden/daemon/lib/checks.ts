/** Shared grace/readiness checks and a pace learned only from normal, observed work. Pure: no clock or IO. */
import { instantMs } from './time.ts';
import type { WardenLivenessLedger } from './types.ts';

export const GRACE_AFTER_LAUNCH_SECONDS = 180;
export const GRACE_AFTER_COMPACTION_SECONDS = 120;
export const MAX_COMPACTION_GRACE_SECONDS = 600;
export const HUNG_FLOOR_SECONDS = 600;
export const HUNG_CEILING_SECONDS = 3600;
export const MAX_PACE_GAP_SECONDS = 1200;
export const MIN_PACE_SAMPLES = 5;
const PACE_WEIGHT = 0.3;
export interface Pace {
  readonly gapSeconds: number;
  readonly samples: number;
}
export interface PaceTrack {
  readonly turn: number;
  readonly lastStrongAt?: string;
  readonly pace?: Pace;
  /** An abnormal look broke the observation: wait for a NEW strong sign before learning another gap. */
  readonly skipThrough?: string;
}
/** All grace stamps use the host monotonic clock. */
export type GraceMarks = { readonly launchedAtMs?: number } & (
  | {
      readonly compactionBeganAtMs?: undefined;
      readonly compactedAtMs?: undefined;
      readonly compactionRunning?: undefined;
    }
  | { readonly compactionBeganAtMs: number; readonly compactionRunning: true; readonly compactedAtMs?: undefined }
  | { readonly compactionBeganAtMs: number; readonly compactionRunning: false; readonly compactedAtMs: number }
);

export function strongStamp(ledger: WardenLivenessLedger): string | undefined {
  let newest: string | undefined,
    newestMs = -Infinity;
  for (const stamp of [ledger.lastTranscriptAt, ledger.lastTokenAdvanceAt, ledger.lastCounterAdvanceAt]) {
    const ms = instantMs(stamp);
    if (stamp === undefined || ms === undefined || ms <= newestMs) continue;
    newest = stamp;
    newestMs = ms;
  }
  return newest;
}
const paceOf = (pace: Pace | undefined): { readonly pace?: Pace } => (pace === undefined ? {} : { pace });

/** Pauses, clock jumps and late/blind looks never teach a gap, including the interval AFTER the pause. */
export function foldPace(
  previous: PaceTrack | undefined,
  ledger: WardenLivenessLedger,
  turn: number,
  normal = true,
): PaceTrack {
  const same = previous?.turn === turn,
    pace = previous?.pace,
    stamp = strongStamp(ledger);
  if (!normal) return { turn, ...paceOf(pace), ...(stamp === undefined ? {} : { skipThrough: stamp }) };
  if (same && previous.skipThrough !== undefined) {
    if (stamp === undefined || Date.parse(stamp) <= Date.parse(previous.skipThrough)) return previous;
    return { turn, lastStrongAt: stamp, ...paceOf(pace) };
  }
  const before = same ? previous.lastStrongAt : undefined,
    nowMs = instantMs(stamp),
    beforeMs = instantMs(before);
  if (stamp === undefined || nowMs === undefined) return same ? previous : { turn, ...paceOf(pace) };
  if (beforeMs === undefined || nowMs <= beforeMs) return { turn, lastStrongAt: before ?? stamp, ...paceOf(pace) };
  const gap = Math.min((nowMs - beforeMs) / 1000, MAX_PACE_GAP_SECONDS);
  const learned: Pace =
    pace === undefined
      ? { gapSeconds: gap, samples: 1 }
      : { gapSeconds: pace.gapSeconds + PACE_WEIGHT * (gap - pace.gapSeconds), samples: pace.samples + 1 };
  return { turn, lastStrongAt: stamp, pace: learned };
}

export function hungAfterSeconds(pace: Pace | undefined): number | undefined {
  if (pace === undefined || pace.samples < MIN_PACE_SAMPLES) return undefined;
  return Math.min(HUNG_CEILING_SECONDS, Math.max(HUNG_FLOOR_SECONDS, 3 * pace.gapSeconds));
}

/** Repeated compaction reports extend the small window only within its ten-minute episode cap. */
export function graceUntilMs(input: GraceMarks & { readonly compactionBeganAtMs: number }): number;
export function graceUntilMs(input: GraceMarks): number | undefined;
export function graceUntilMs(input: GraceMarks): number | undefined {
  const launch = input.launchedAtMs === undefined ? undefined : input.launchedAtMs + GRACE_AFTER_LAUNCH_SECONDS * 1000;
  const compact =
    input.compactionBeganAtMs === undefined
      ? undefined
      : input.compactionRunning
        ? input.compactionBeganAtMs + MAX_COMPACTION_GRACE_SECONDS * 1000
        : Math.min(
            input.compactedAtMs + GRACE_AFTER_COMPACTION_SECONDS * 1000,
            input.compactionBeganAtMs + MAX_COMPACTION_GRACE_SECONDS * 1000,
          );
  if (launch === undefined) return compact;
  return compact === undefined ? launch : Math.max(launch, compact);
}
export function compactionOpen(input: GraceMarks & { readonly nowMs: number }): boolean {
  const end = graceUntilMs({ ...input, launchedAtMs: undefined });
  return end !== undefined && input.nowMs < end;
}

interface ReadyInput {
  readonly turnState?: 'working' | 'your-turn' | 'needs-input';
  readonly prompt?: unknown;
  readonly permissionRequest?: unknown;
  readonly dialog?: unknown;
  readonly compacting?: boolean;
}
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
