/** What a round's words mean (findings, rulings, the plan of a review): pure, no I/O. The loop that starts ferrets is separate. */
export * from './breaker.ts';
export * from './classify.ts';
export * from './dampener.ts';
export * from './finding.ts';
export * from './identity.ts';
export * from './review-plan.ts';
export * from './ruling.ts';
export * from './sha.ts';
export * from './step-back.ts';
export * from '../round-detail.ts';
export * from '../round-run.ts';
export {
  CI_NAMESPACE,
  GOAL_ID,
  LOCAL_NAMESPACE,
  checkName,
  readMakeSpec,
  type BuiltCheck,
  type MakeSpecChecks,
  type SpecGoal,
} from '@ferretry/plugin-board/contract';
export * from '../rounds.ts';
