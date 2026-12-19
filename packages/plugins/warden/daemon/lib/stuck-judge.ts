/**
 * The model step of the stuck ladder (Surfaces S2): ONE yes/no question, asked only when the cheap reflex says
 * "nudge" but its signals are mixed (`workCountersMoved`) — the ferret did work this turn and then went quiet, which
 * the counters alone cannot tell from thinking hard.
 *
 *   stuck → the next step (today a nudge; S3 makes it the interrupt)    working → leave it
 *   unsure, or a call that failed → leave it                           no Jev key (or no budget) → no call at all
 *
 * A ferret that worked and is quiet is never nudged or frozen on a guess: with no model to ask, the reflex acts
 * only on `frozen`, which needs a long silence with no strong life-sign at all.
 *
 * Pure: it builds what is asked and reads what came back. The call itself, the cap and the redaction are the
 * sweep's (`WardenSweep.askStuck`).
 */

import type { JevJudgement, TriageSnapshot } from './jev.ts';
import type { ReflexAssessment } from './liveness.ts';
import type { WardenLivenessLedger } from './types.ts';

/** What the model said about a quiet ferret, or why nobody asked. */
export type StuckVerdict = 'stuck' | 'working' | 'unsure' | 'unavailable';

/** The one question. Its two answers are written as what each would mean for the ferret. */
export const STUCK_QUESTION = {
  id: 'stuck',
  question:
    'The coding agent has made no visible progress for several minutes, though it did some work earlier in this turn. Is it stuck?',
  yes: 'Stuck: it has stopped, is waiting on something that will not come, or is repeating itself, and needs a nudge.',
  no: 'Working: it is in the middle of work that takes time (thinking, a long command, a build) and should be left alone.',
} as const;

/** What the sweep hands over about one quiet ferret. */
export interface StuckLook {
  readonly sessionId: string;
  readonly assessment: ReflexAssessment;
  readonly ledger: WardenLivenessLedger;
  readonly nowMs: number;
  /** The masked screen, when the look could read it. */
  readonly pane?: string;
}

const minutesAgo = (at: string | undefined, nowMs: number): number | undefined => {
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isFinite(ms) ? Math.max(0, Math.floor((nowMs - ms) / 60_000)) : undefined;
};

/** What the model is shown: durations and counts only, plus the screen's tail. The sweep redacts it before it leaves. */
export function stuckSnapshot(look: StuckLook): TriageSnapshot {
  const ledger = look.ledger;
  const ages: Readonly<Record<string, number | undefined>> = {
    minutesSinceCounterAdvance: minutesAgo(ledger.lastCounterAdvanceAt, look.nowMs),
    minutesSinceTokenAdvance: minutesAgo(ledger.lastTokenAdvanceAt, look.nowMs),
    minutesSinceSubprocess: minutesAgo(ledger.lastSubprocessAt, look.nowMs),
    minutesSinceTranscriptGrew: minutesAgo(ledger.lastTranscriptAt, look.nowMs),
    minutesSinceScreenChanged: minutesAgo(ledger.lastPaneChangeAt, look.nowMs),
  };
  const facts: Record<string, number> = {
    minutesQuiet: Math.floor(look.assessment.quietSeconds / 60),
    minutesWithoutStrongSign: Math.floor(look.assessment.strongQuietSeconds / 60),
  };
  for (const [key, value] of Object.entries(ages)) if (value !== undefined) facts[key] = value;
  return {
    anomaly: 'reflex_quiet',
    summary: 'No output, counter, token or command activity for several minutes, after earlier activity this turn.',
    facts,
    recentTurns: [],
    ...(look.pane === undefined ? {} : { paneTail: look.pane }),
  };
}

/**
 * The verdict out of the model's answer. Only a yes or a no at or above `threshold` moves anything; a missing key is
 * `unavailable` (nothing was spent or sent), and every other failure — a timeout, a refusal, a garbled reply — is
 * `unsure`, which leaves the ferret alone.
 */
export function stuckVerdict(judgement: JevJudgement, threshold: number): StuckVerdict {
  if (judgement.failure?.code === 'not_set') return 'unavailable';
  const answer = judgement.failure === undefined ? judgement.answers[STUCK_QUESTION.id] : undefined;
  if (answer === undefined || answer.confidence < threshold) return 'unsure';
  return answer.answer === 'yes' ? 'stuck' : 'working';
}
