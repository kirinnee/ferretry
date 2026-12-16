/**
 * WHEN A TASK IS DONE, per kind (`work-model.md` "Nouns").
 *
 * - find-out: `answered`, `inconclusive` or `fanned-out` (an inconclusive find-out is a finished find-out, not a failure).
 * - make: `built` (the checks pass) and, when the spec has a proof check, `proven` too. Done is not always a merge.
 * - act: every step has its check passed.
 * - watch: the window passed, or somebody stopped it.
 *
 * WHY a typed state per kind: a make task cannot be "answered", so the type refuses to say it.
 */
import type { WorkKind } from './kinds.ts';

export const MAKE_MILESTONES = ['built', 'proven'] as const;
export type MakeMilestone = (typeof MAKE_MILESTONES)[number];

export interface MakeProgress {
  readonly built: boolean;
  readonly proven: boolean;
  /** The spec has a `Proven check`. Without one, `built` is the end. */
  readonly hasProvenCheck: boolean;
}

export interface ProgressByKind {
  readonly 'find-out': { readonly outcome: 'open' | 'answered' | 'inconclusive' | 'fanned-out' };
  readonly make: MakeProgress;
  readonly act: { readonly steps: readonly { readonly checked: boolean }[] };
  readonly watch: { readonly window: 'running' | 'passed' | 'stopped' };
}

/**
 * The milestone a make task has reached, or `null`. `proven` counts only on top of `built` and only when there is a proof
 * check to pass: a proof with nothing built, or with no proof check, is a mistaken record and does not count.
 */
export const makeMilestone = (progress: MakeProgress): MakeMilestone | null => {
  if (!progress.built) return null;
  return progress.hasProvenCheck && progress.proven ? 'proven' : 'built';
};

type DoneRules = { readonly [K in WorkKind]: (state: ProgressByKind[K]) => boolean };

const DONE: DoneRules = {
  'find-out': state => state.outcome !== 'open',
  make: state => (state.hasProvenCheck ? makeMilestone(state) === 'proven' : makeMilestone(state) !== null),
  // An act with no steps is not done: there is nothing that was checked.
  act: state => state.steps.length > 0 && state.steps.every(step => step.checked),
  watch: state => state.window !== 'running',
};

/** Whether the task is done, by the rule of its kind. */
export const isDone = <K extends WorkKind>(kind: K, state: ProgressByKind[K]): boolean =>
  (DONE[kind] as (state: ProgressByKind[K]) => boolean)(state);
