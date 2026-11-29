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
 * Durable owner order wins over observation order. Without that order, a tied approval cannot clear a decline.
 * An undated cancellation holds until an approval answered strictly after it was learned; `released` lifts all holds.
 */
export function standingOf(records: readonly SpendDecision[], ferret: string, request: string): Standing {
  const stem = requestStem(ferret, request);
  const latest = new Map<string, SpendDecision>();
  const declines: SpendDecision[] = [];
  const approvals: SpendDecision[] = [];
  for (const record of records) {
    if (record.ferret !== ferret) continue;
    if (record.decision === 'released') {
      declines.length = 0;
      approvals.length = 0;
      latest.clear();
    } else if (record.entry.startsWith(stem)) {
      latest.set(record.entry, record);
      if (record.decision === 'declined') declines.push(record);
      if (record.decision === 'approved') approvals.push(record);
    }
  }
  const undecided = [...latest.values()].some(
    record => record.decision === 'pending' || (record.recovery !== undefined && record.decision !== 'declined'),
  );
  const held = declines.some(decline => !approvals.some(approval => answeredAfter(approval, decline)));
  return { held, undecided };
}

function answeredAfter(approval: SpendDecision, decline: SpendDecision): boolean {
  if (approval.answerSequence !== undefined && decline.answerSequence !== undefined)
    return approval.answerSequence > decline.answerSequence;
  const barrier = decline.answeredAt ?? decline.learnedAt;
  return (
    approval.answeredAt !== undefined && barrier !== undefined && Date.parse(approval.answeredAt) > Date.parse(barrier)
  );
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
