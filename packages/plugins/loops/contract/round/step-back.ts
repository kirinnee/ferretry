/**
 * STEP BACK AFTER ROUND 3 (owner rule, 2026-12-20). When a review loop reaches its 3rd CHANGES verdict with findings in DIFFERENT
 * code paths than the round before, the judge does not start another fix round: it starts a design review (one fresh reviewer reads
 * the whole change and every round's findings and answers `patch` or `redesign`, with the one invariant to enforce). The breaker
 * (`breaker.ts`) asks "is the loop converging?" and stops; this rule asks "is the approach the problem?" and goes on, so it sits
 * beside the breaker and never replaces it: the breaker is read first and a trip wins.
 *
 * "Different code paths" is decided from the OPEN-NEEDS SNAPSHOTS of two judgements: what the judge saw open when it gave the round
 * before its CHANGES verdict, and what it sees open now (the runner stores each snapshot with the judgement, `round_judged`). It
 * is NOT read from the breaker's history of newly reported findings: an issue that stays open across rounds is still open in both
 * snapshots, and it keeps the rule quiet however many newer issues come and go beside it.
 *  - none of the current open issues is an issue the previous snapshot already held (a carried issue means the same path is still
 *    open: the breaker's `repeat-need` is that, and a round that reuses ONE id and also brings new needs in new files does not
 *    fire), AND
 *  - at least one current need names a file the previous snapshot's needs did not. A need with no file is no evidence either way.
 * It fires when the judgement is the 3rd (or a later) CHANGES verdict, and at most ONCE per run: `fired` says the design review was
 * already started. Pure and total: the same snapshots always answer the same way.
 */

/** The CHANGES verdict that starts the step back: the 3rd, or a later one when the first 3 did not qualify. */
export const STEP_BACK_ROUND = 3;

/** What each open need is reduced to for the comparison: its issue and, when it has one, its file. */
export interface NeedMark {
  readonly issue: string;
  readonly file?: string;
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

export interface StepBackInput {
  /** The open-needs snapshots of the judgements BEFORE this one that gave a CHANGES verdict, oldest first. */
  readonly previous: readonly (readonly NeedMark[])[];
  /** What is open now, at the judgement being given. */
  readonly current: readonly NeedMark[];
  /** The design review was already started in this run: the rule never fires twice. */
  readonly fired: boolean;
}

/** Why it fires: the files the current needs name that the previous snapshot did not. */
export interface StepBackTrigger {
  readonly newFiles: readonly string[];
}

const filesOf = (needs: readonly NeedMark[]): ReadonlySet<string> =>
  new Set(needs.flatMap(need => (need.file === undefined ? [] : [need.file])));

/** The files `current` names that `before` did not, sorted. */
export const newFilesOf = (before: readonly NeedMark[], current: readonly NeedMark[]): readonly string[] => {
  const known = filesOf(before);
  return [...filesOf(current)].filter(file => !known.has(file)).sort();
};

/** `null` when the loop goes on with another fix round. Total. */
export const evaluateStepBack = (input: StepBackInput): StepBackTrigger | null => {
  const before = input.previous.at(-1);
  if (input.fired || input.previous.length + 1 < STEP_BACK_ROUND || before === undefined) return null;
  const carried = new Set(before.map(need => need.issue));
  if (input.current.some(need => carried.has(need.issue))) return null;
  const newFiles = newFilesOf(before, input.current);
  return newFiles.length === 0 ? null : { newFiles };
};

/** The line a fixer and every later reviewer starts from: the decision first, then the invariant. */
export const stepBackBrief = (decision: Pick<StepBackDecision, 'decision' | 'invariant'>): string =>
  decision.decision === 'patch'
    ? `patch: keep the approach, enforce ${decision.invariant}`
    : `redesign: rebuild around ${decision.invariant}`;

/** The one line the owner reads on the task (and in the rounds panel). */
export const stepBackLine = (round: number, decision: Pick<StepBackDecision, 'decision' | 'invariant'>): string =>
  `Stepped back after round ${String(round)}: ${decision.decision}, invariant: ${decision.invariant}`;
