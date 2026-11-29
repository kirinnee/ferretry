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
 * The owner's answer time decides their latest word, even when answers are learned out of order or after restart.
 * Legacy records and recovery cancels keep journal order; `released` lifts every hold the ferret had.
 */
export function standingOf(records: readonly SpendDecision[], ferret: string, request: string): Standing {
  const stem = requestStem(ferret, request);
  const latest = new Map<string, SpendDecision>();
  let held = false;
  let answeredAt: number | undefined;
  for (const record of records) {
    if (record.ferret !== ferret) continue;
    if (record.decision === 'released') {
      held = false;
      answeredAt = undefined;
      latest.clear();
    } else if (record.entry.startsWith(stem)) {
      latest.set(record.entry, record);
      if (record.decision === 'declined' || record.decision === 'approved') {
        const at = record.answeredAt === undefined ? undefined : Date.parse(record.answeredAt);
        if (at !== undefined && answeredAt !== undefined && at < answeredAt) continue;
        answeredAt = at;
        held = record.decision === 'declined';
      }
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
