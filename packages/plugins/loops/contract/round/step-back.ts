/**
 * WHAT A DESIGN REVIEW OF THE LOOP BEFORE THIS ONE SAID, for reading: after its third failed round one ferret answered "patch" or
 * "redesign", and the task's page still shows it. Nothing writes one any more.
 */

export const STEP_BACK_DECISIONS = ['patch', 'redesign'] as const;
export type StepBackChoice = (typeof STEP_BACK_DECISIONS)[number];

/** The one line the owner reads on the task's page. */
export const stepBackLine = (
  round: number,
  said: { readonly decision: StepBackChoice; readonly invariant: string },
): string => `Stepped back after round ${String(round)}: ${said.decision}, invariant: ${said.invariant}`;
