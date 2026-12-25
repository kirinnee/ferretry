/**
 * WHAT A STEP OF THE RUNNER SAYS WHEN IT STOOD STILL ON PURPOSE. A step that did its work, ended the run or was overtaken answers
 * `undefined`; a step that WAITS names why, so a reader of the runner (the tick, a test, the failing-step count) can tell a wait from
 * work and from a failure. Only a wait that is not an end is named here, and only the ones the runner has today.
 */

/** Why a step waits: the lead's records are not all read yet, the gate or a ceiling holds a start, or a start was refused. */
export type WaitReason = 'lead-unknown' | 'gate-shut' | 'machine-full' | 'project-full' | 'start-refused';

export type StepOutcome = { readonly kind: 'waits'; readonly reason: WaitReason } | undefined;

export const waits = (reason: WaitReason): StepOutcome => ({ kind: 'waits', reason });
