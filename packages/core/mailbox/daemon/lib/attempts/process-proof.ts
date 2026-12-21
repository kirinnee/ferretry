import { epochMs, type Instant } from '@ferretry/std';

/** An idle, ready look proved this candidate's own words absent from the named process's composer and queue. */
export interface ProcessFence {
  readonly processIdentity: string;
  readonly at: Instant;
}

export interface ProcessCandidate {
  readonly processIdentity?: string;
  readonly handedAt?: Instant;
  readonly idleFences?: readonly ProcessFence[];
  readonly processId?: string;
  readonly sourceClosedAfter?: number;
}

export interface ProcessRecord {
  readonly processIdentity?: string;
  /** The record's OWN time, never the time it was read or copied into another file. */
  readonly at?: Instant;
  readonly processId?: string;
  readonly position?: number;
}

/** Different launches may inherit queued words. Only a prior positive idle border separates their later records. */
export function compatibleProcess(candidate: ProcessCandidate, record: ProcessRecord): boolean {
  if (record.at === undefined) return candidate.processIdentity === undefined && record.processIdentity === undefined;
  const at = epochMs(record.at);
  if (!Number.isFinite(at)) return false;
  if (
    candidate.handedAt !== undefined &&
    (!Number.isFinite(epochMs(candidate.handedAt)) || at < epochMs(candidate.handedAt))
  )
    return false;
  if (
    candidate.processIdentity !== undefined &&
    candidate.processIdentity === record.processIdentity &&
    candidate.processId !== undefined &&
    candidate.processId === record.processId &&
    candidate.sourceClosedAfter !== undefined &&
    record.position !== undefined &&
    record.position > candidate.sourceClosedAfter
  )
    return false;
  if (
    candidate.processIdentity === undefined ||
    record.processIdentity === undefined ||
    candidate.processIdentity === record.processIdentity
  )
    return true;
  const fence = candidate.idleFences?.find(item => item.processIdentity === record.processIdentity);
  return fence === undefined || !Number.isFinite(epochMs(fence.at)) || at <= epochMs(fence.at);
}

/** The first border for a process wins. A bounded history fails closed for any further process, never guesses. */
export function withIdleFence(
  fences: readonly ProcessFence[] | undefined,
  fence: ProcessFence,
): readonly ProcessFence[] | undefined {
  if (!Number.isFinite(epochMs(fence.at))) return fences;
  if (fences?.some(item => item.processIdentity === fence.processIdentity)) return fences;
  if ((fences?.length ?? 0) >= 32) return fences!;
  return [...(fences ?? []), fence];
}
