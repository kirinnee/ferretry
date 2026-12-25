/**
 * What the owner reads with his yes to a make task's spec: the real stops of rounds. ONE text,
 * read by the agenda ask and by the task page beside its Approve button. The numbers are the loops contract's own (its round cap and
 * its missed-round limit; a test pairs them). No deadline is named: nothing can give a task one yet. The minutes a builder or
 * reviewer gets are a project setting, so none is said.
 */
export const ROUNDS_STOPS = 'Rounds stop after 6 rounds, or after 2 that did not finish.';

/** The code of the line that no rounds build a waiting plan ("Loop: no …", or built by its merge): nothing beside its Approve names their stops. */
export const NO_LOOP_REASON = 'no-loop';

/** What stands beside the Approve of a plan: {@link ROUNDS_STOPS} for a make task that rounds build, where Loops is on. */
export const stopsBesideApprove = (
  kind: string | undefined,
  reasons: readonly { readonly code: string }[],
  loopsOn: boolean,
): string | undefined =>
  loopsOn && kind === 'make' && !reasons.some(reason => reason.code === NO_LOOP_REASON) ? ROUNDS_STOPS : undefined;
