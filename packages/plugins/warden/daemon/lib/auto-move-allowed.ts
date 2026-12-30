/**
 * WHICH CROSS-LOGIN MOVES THE WARDEN MAY MAKE BY ITSELF: between any two logins the owner did not take out (owner decision 29 Dec 2026).
 *
 * `allowAutoMove: false` in a login's file takes it out. A move to another login is made without asking only when BOTH the login the ferret is on
 * and the login it would go to are allowed; any other pair is proposed to the owner (`move-proposal.ts`). The answer is read from the login's row as
 * Logins publishes it, and Logins publishes `true` only for a login that is allowed by a file in effect, so an unreadable file, a login let in again
 * but still held (unconfirmed) and a login Logins did not list are all not allowed here: what cannot be proved is a no.
 *
 * Pure: no IO, no clock, no globals.
 */

import { runtimeNamed } from './auto-move.ts';
import type { FleetRuntimeView, PackFleetFacts } from './foreign-pack.ts';

/** The two logins of a move both marked allowed, by the names the owner knows them by. */
export interface AllowedMove {
  readonly from: string;
  readonly to: string;
}

/** Whether Logins listed this login and its row says it is allowed. Anything else is not. */
const marked = (facts: PackFleetFacts, loginId: string): boolean =>
  facts.credentials.find(credential => credential.id === loginId)?.allowAutoMove === true;

/**
 * The pair of logins a move from the runtime named `source` to `target` runs between, when BOTH are allowed, or
 * `undefined` (propose it). A source that is no runtime here is not allowed: nothing is moved off a login that cannot be told.
 */
export function allowedMove(
  facts: PackFleetFacts,
  source: string,
  target: Pick<FleetRuntimeView, 'credential'>,
): AllowedMove | undefined {
  const own = facts.runtimes.find(runtime => runtimeNamed(runtime, source));
  if (own === undefined) return undefined;
  const from = own.credential.id;
  const to = target.credential.id;
  return marked(facts, from) && marked(facts, to) ? { from, to } : undefined;
}
