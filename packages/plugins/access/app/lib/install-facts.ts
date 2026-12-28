/**
 * The one command of the Connect page and the `/start` stepper that is Ferretry's own, not an installer's.
 *
 * The install lines themselves (per computer and build) are `installPlan` in `@ferretry/std`, which INSTALLATION.md pins through
 * `scripts/validate/cli-contracts.sh`: a paraphrase would be a command that has never been tested.
 */

/** Mints the single-use code (2 minutes, once) this browser redeems. */
export const PAIR_COMMAND = 'fy pair';
