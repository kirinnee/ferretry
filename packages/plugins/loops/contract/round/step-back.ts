/**
 * STEP BACK AFTER ROUND 3 (owner rule, 2026-12-20). When a review loop reaches its 3rd CHANGES verdict with findings in DIFFERENT
 * code paths than the round before, the judge does not start another fix round: it starts a design review (one fresh reviewer reads
 * the whole change and every round's findings and answers `patch` or `redesign`, with the one invariant to enforce). The breaker
 * (`breaker.ts`) asks "is the loop converging?" and stops; this rule asks "is the approach the problem?" and goes on, so it sits
 * beside the breaker and never replaces it: the breaker is read first and a trip wins.
 *
 * "Different code paths" is decided from the findings alone, over the same input the breaker gets (each completed round's needs after
 * the dampener, oldest first, the last entry being the round just judged):
 *  - none of the round's issue ids repeats one from the round before (a repeat is the breaker's `repeat-need`, and a repeated issue
 *    means the same path is still open, whatever else the round brought), AND
 *  - at least one of its needs names a file the round before did not name.
 * A need with no file is no evidence either way. It fires at most ONCE per run: `fired` says the design review was already started.
 * Pure and total: the same rounds always answer the same way.
 */
import type { Finding } from './finding.ts';

/** The CHANGES verdict that starts the step back: the 3rd, or a later one when the first 3 did not qualify. */
export const STEP_BACK_ROUND = 3;

/** What a design reviewer answers. */
export const STEP_BACK_DECISIONS = ['patch', 'redesign'] as const;
export type StepBackChoice = (typeof STEP_BACK_DECISIONS)[number];

/** The one design decision of a run, as it is recorded and told. */
export interface StepBackDecision {
  readonly decision: StepBackChoice;
  /** The ONE invariant to enforce. */
  readonly invariant: string;
  readonly why: string;
}

export interface StepBackInput {
  /** Each completed round's needs after the dampener, oldest first: the breaker's own input. */
  readonly rounds: readonly (readonly Finding[])[];
  /** The design review was already started in this run: the rule never fires twice. */
  readonly fired: boolean;
}

/** Why it fires: the files the judged round names that the round before did not. */
export interface StepBackTrigger {
  readonly newFiles: readonly string[];
}

const issuesOf = (round: readonly Finding[]): ReadonlySet<string> => new Set(round.map(need => need.issue));

const filesOf = (round: readonly Finding[]): ReadonlySet<string> =>
  new Set(round.flatMap(need => (need.file === undefined ? [] : [need.file])));

/** `null` when the loop goes on with another fix round. Total. */
export const evaluateStepBack = (input: StepBackInput): StepBackTrigger | null => {
  const { rounds } = input;
  const last = rounds.at(-1);
  const before = rounds.at(-2);
  if (input.fired || rounds.length < STEP_BACK_ROUND || last === undefined || before === undefined) return null;
  const earlier = issuesOf(before);
  if (last.some(need => earlier.has(need.issue))) return null;
  const known = filesOf(before);
  const newFiles = [...filesOf(last)].filter(file => !known.has(file)).sort();
  return newFiles.length === 0 ? null : { newFiles };
};

/** The line a fixer and every later reviewer starts from: the decision first, then the invariant. */
export const stepBackBrief = (decision: Pick<StepBackDecision, 'decision' | 'invariant'>): string =>
  decision.decision === 'patch'
    ? `patch: keep the approach, enforce ${decision.invariant}`
    : `redesign: rebuild around ${decision.invariant}`;

/** The one line the owner reads on the card (and in the rounds panel). */
export const stepBackLine = (round: number, decision: Pick<StepBackDecision, 'decision' | 'invariant'>): string =>
  `Stepped back after round ${String(round)}: ${decision.decision}, invariant: ${decision.invariant}`;
