/**
 * WHAT AN EARLIER BUILD'S DESIGN REVIEW LEFT (owner decision 2026-12-28: the loop no longer steps back, and nobody is asked for a design
 * review). A decision a run already holds stays readable: it briefs the fixer and the reviewers of that run and shows in its panel.
 */

/** What the rule reads of the open needs at ONE judgement: the issues and the files they name, each listed once. */
export interface NeedMarks {
  readonly issues: readonly string[];
  readonly files: readonly string[];
}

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

/** The line a fixer and every later reviewer starts from: the decision first, then the invariant. */
export const stepBackBrief = (decision: Pick<StepBackDecision, 'decision' | 'invariant'>): string =>
  decision.decision === 'patch'
    ? `patch: keep the approach, enforce ${decision.invariant}`
    : `redesign: rebuild around ${decision.invariant}`;

/** The one line the owner reads on the task (and in the rounds panel). */
export const stepBackLine = (round: number, decision: Pick<StepBackDecision, 'decision' | 'invariant'>): string =>
  `Stepped back after round ${String(round)}: ${decision.decision}, invariant: ${decision.invariant}`;
