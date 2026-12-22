/**
 * The answer to "renew this login now" (`LoginsApi.renewNow`): one closed word and, when it was refused, one closed reason.
 * No token, no harness output, no path: a caller learns only what came of the attempt (docs/secrets.md: use, never read).
 */
import { z } from 'zod';

/**
 * - `renewed`: the harness's own refresh ran and the login's record moved;
 * - `no_change`: it ran and the record did not move;
 * - `needs_you`: this harness has no refresh that runs without a person (Claude); nothing was tried and the renewal record says so;
 * - `ended`: the login's own record says it ended (or the refresh was refused for good); dead-login handling owns it;
 * - `refused`: nothing was run; `why` says which guard stopped it.
 */
export const RenewNowOutcomeSchema = z.enum(['renewed', 'no_change', 'needs_you', 'ended', 'refused']);
export type RenewNowOutcome = z.infer<typeof RenewNowOutcomeSchema>;

/**
 * - `not_owned`: Ferretry does not keep this login's store (a host-kept or environment login is never renewed here);
 * - `others_live`: a ferret other than the reporter is on a Codex login, or the roster could not be read whole;
 * - `busy`: a refresh or a start holds the login, two refreshes already run, or the login could not be read right now;
 * - `floor`: this login was already renewed on request within the last ten minutes;
 * - `unknown_login`: no such login on this machine.
 */
export const RenewNowWhySchema = z.enum(['not_owned', 'others_live', 'busy', 'floor', 'unknown_login']);
export type RenewNowWhy = z.infer<typeof RenewNowWhySchema>;

export const RenewNowAnswerSchema = z.strictObject({
  outcome: RenewNowOutcomeSchema,
  why: RenewNowWhySchema.optional(),
});
export type RenewNowAnswer = z.infer<typeof RenewNowAnswerSchema>;

/** Who asks: the ferret whose own step failed on the login (it is the one ferret allowed to be live on a Codex login). */
export interface RenewNowOptions {
  readonly reporter: string;
}
