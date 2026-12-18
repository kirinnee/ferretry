/**
 * WHICH CROSS-LOGIN MOVES THE WARDEN MAY MAKE BY ITSELF (owner decision 17 Dec: "Move by itself, but only between
 * logins I mark as allowed").
 *
 * A login carries one owner-set mark, `allowAutoMove` in its file. A move to another login is made without asking only
 * when BOTH the login the ferret is on and the login it would go to carry it; any other pair is proposed to the owner
 * (`move-proposal.ts`), exactly as before. The mark is read from the login's row as Logins publishes it, and Logins
 * publishes `true` only for a file that is in effect and marked, so an unreadable file, a held (unconfirmed) loosening and
 * a login Logins did not list all read as unmarked here: a mark that cannot be proved is no mark.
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

/** Whether Logins listed this login and its row says the owner marked it. Anything else is unmarked. */
const marked = (facts: PackFleetFacts, loginId: string): boolean =>
  facts.credentials.find(credential => credential.id === loginId)?.allowAutoMove === true;

/**
 * The pair of logins a move from the runtime named `source` to `target` runs between, when the owner marked BOTH, or
 * `undefined` (propose it). A source that is no runtime here is unmarked: nothing is moved off a login that cannot be told.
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
