import { createHash } from 'node:crypto';
import type { SpendDecision } from '../../contract/index.ts';

/** What every ask entry of one ferret's one request starts with, whatever its receipt count or its price. */
export const requestStem = (ferret: string, request: string): string =>
  `${request}-${createHash('sha256').update(ferret).digest('hex').slice(0, 16)}-`;

/** Where one ferret's one request stands with the owner, read from the decision journal alone. */
export interface Standing {
  /** The owner's latest word on this request is a rejection or a cancel: it asks again at ANY price until approved. */
  readonly held: boolean;
  /** An ask for it was raised and no answer has been read yet: a rejection may be waiting on the board. */
  readonly undecided: boolean;
}

/**
 * The journal is append-only and in order, so the LATEST word wins: a decline holds, a later approval lifts it, and
 * `released` (the ferret ended) lifts every hold that ferret had. A different ferret or request never matches the stem.
 */
export function standingOf(records: readonly SpendDecision[], ferret: string, request: string): Standing {
  const stem = requestStem(ferret, request);
  const latest = new Map<string, SpendDecision>();
  let held = false;
  for (const record of records) {
    if (record.ferret !== ferret) continue;
    if (record.decision === 'released') {
      held = false;
      latest.clear();
    } else if (record.entry.startsWith(stem)) {
      latest.set(record.entry, record);
      if (record.decision === 'declined') held = true;
      else if (record.decision === 'approved') held = false;
    }
  }
  const undecided = [...latest.values()].some(
    record => record.decision === 'pending' || (record.recovery !== undefined && record.decision !== 'declined'),
  );
  return { held, undecided };
}

/** Whether a ferret has declined asks that no release has lifted yet. */
export function holdsAny(records: readonly SpendDecision[], ferret: string): boolean {
  let any = false;
  for (const record of records) {
    if (record.ferret !== ferret) continue;
    if (record.decision === 'released') any = false;
    else if (record.decision === 'declined') any = true;
  }
  return any;
}
