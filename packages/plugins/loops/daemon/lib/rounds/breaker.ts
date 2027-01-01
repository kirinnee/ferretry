/**
 * WHAT A BREAKER TRIP SAYS (E11; pure). The rule that decides a trip is Part C's `evaluateBreaker`; this file only turns its answer
 * into one sentence that keeps EVERY reason, each once and in the rule's own order, the deadline first when it is there: a trip for the
 * round cap and the deadline together must still name the deadline (C r2-gpt, C r2 #7). A trip moves no task and asks nobody: the lead
 * hears it and decides.
 */
import { BREAKER_MESSAGES, type BreakerReason, type BreakerTrip } from '../../../contract/index.ts';

/** Kept in the stored row alone: an older build reads it there. */
type TripStage = 'stalled' | 'failed';

export interface TripOutcome {
  readonly stage: TripStage;
  /** Every reason once, the deadline first when it is one. */
  readonly reasons: readonly BreakerReason[];
  /** What the task's history and the lead's message say, in one place. */
  readonly text: string;
}

/** The trip in words. Total on a parsed trip. */
export const tripOutcome = (trip: BreakerTrip): TripOutcome => {
  const unique = [...new Set(trip.reasons)];
  const reasons = unique.includes('deadline-passed')
    ? ['deadline-passed' as const, ...unique.filter(reason => reason !== 'deadline-passed')]
    : unique;
  return {
    stage: reasons[0] === 'deadline-passed' ? 'failed' : 'stalled',
    reasons,
    text: `${reasons.map(reason => BREAKER_MESSAGES[reason]).join(' ')} (${reasons.join(', ')})`,
  };
};

/** When a trip happened, in words: a trip before any round opened (a deadline that passed first) is "before its first round", never "after round 0". */
export const stoppedWhen = (round: number): string =>
  round === 0 ? 'before its first round' : `after round ${String(round)}`;
