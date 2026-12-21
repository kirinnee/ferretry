/**
 * What `shares.json` forgets. A share that is no longer live is kept for 30 days after it STOPPED so the owner's list
 * still shows it; after that only the audit events remember it. Every join walks every stored share in constant time, so
 * the list must not grow for ever.
 *
 * When a share stopped is its own fact, never a guess from its last use: a code with no time limit can sit idle for months
 * and then take its final exchange or be ended, and judging it by that old use would forget it in the same breath, before
 * the join in flight could find it and before the owner could see it.
 *
 * Pure: the same document back when nothing is old enough, so a caller can tell whether anything changed.
 */
import type { SharesDocument, StoredShare } from './document.ts';
import { shareState } from './admission.ts';

export const SHARE_KEEP_MS = 30 * 24 * 60 * 60 * 1_000;

/** When a share that is not live stopped: its recorded end, else the time it ran out, else (an old file) its making. */
export function endTime(share: StoredShare): number {
  return Date.parse(share.endedAt ?? share.expiresAt ?? share.createdAt);
}

export function pruneShares(document: SharesDocument, now: number): SharesDocument {
  const kept = document.shares.filter(
    share => shareState(share, now) === 'live' || endTime(share) > now - SHARE_KEEP_MS,
  );
  return kept.length === document.shares.length ? document : { ...document, shares: kept };
}
