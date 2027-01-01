/**
 * WHICH CROSS-LOGIN MOVES THE WARDEN MAY MAKE BY ITSELF: between any two logins the owner did not take out (owner decision 29 Dec 2026).
 *
 * `allowAutoMove: false` in a login's file takes it out. A move to another login is made without asking only when BOTH the login the ferret is on
 * and the login it would go to are allowed AND both go to the same place (the same address, or both to their maker): a login that goes through the
 * gateway of a company and one that does not never swap a ferret unasked, unless the owner wrote the yes out on both. Any other pair is proposed to the
 * owner (`move-proposal.ts`). The answer is read from the login's row as
 * Logins publishes it, and Logins publishes `true` only for a login that is allowed by a file in effect, so an unreadable file, a login let in again
 * but still held (unconfirmed) and a login Logins did not list are all not allowed here: what cannot be proved is a no.
 *
 * Pure: no IO, no clock, no globals.
 */

import { runtimeNamed } from './auto-move.ts';
import type { FleetCredentialView, FleetRuntimeView, PackFleetFacts } from './foreign-pack.ts';

/** The two logins of a move both marked allowed, by the names the owner knows them by. */
export interface AllowedMove {
  readonly from: string;
  readonly to: string;
}

/** Why a pair is only proposed although nobody took either login out: the hour after the notice still runs, or they go to different addresses. */
export type AskedWhy =
  | { readonly code: 'hour'; readonly from?: number }
  | { readonly code: 'address' }
  /** A login of the pair is taken out of automatic moves (`allowAutoMove: false`): the one reason that is the owner's own switch. */
  | { readonly code: 'off' }
  /** Every login is under the room the settings ask for: none is taken by itself, and the owner may still pick one (the card lists what is left). */
  | { readonly code: 'room' };

const rowOf = (facts: PackFleetFacts, loginId: string): FleetCredentialView | undefined =>
  facts.credentials.find(credential => credential.id === loginId);

/** Both to their maker, or both to one and the same address; or the owner said yes to both in words. */
const samePlace = (one: FleetCredentialView, other: FleetCredentialView): boolean =>
  (one.moveSaid === true && other.moveSaid === true) ||
  (one.goesTo?.unknown !== true && other.goesTo?.unknown !== true && one.goesTo?.address === other.goesTo?.address);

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
  const from = rowOf(facts, own.credential.id);
  const to = rowOf(facts, target.credential.id);
  // The terminal's own sign-in is never a place a ferret goes to: not by itself, and not in a question.
  return from?.allowAutoMove === true && to?.allowAutoMove === true && to.store !== 'host' && samePlace(from, to)
    ? { from: from.id, to: to.id }
    : undefined;
}

/** Why {@link allowedMove} names no pair here, where the switch of both logins is on; `undefined` where one is off or nothing is known of it. */
export function askedWhy(
  facts: PackFleetFacts,
  source: string,
  target: Pick<FleetRuntimeView, 'credential'>,
): AskedWhy | undefined {
  const own = facts.runtimes.find(runtime => runtimeNamed(runtime, source));
  const from = own === undefined ? undefined : rowOf(facts, own.credential.id);
  const to = rowOf(facts, target.credential.id);
  if (from === undefined || to === undefined) return undefined;
  if (![from, to].every(login => login.allowAutoMove === true || login.movesLater === true)) return undefined;
  if (!samePlace(from, to)) return { code: 'address' };
  if (from.movesLater !== true && to.movesLater !== true) return undefined;
  return { code: 'hour', ...(facts.movesFrom === undefined ? {} : { from: facts.movesFrom }) };
}

/**
 * Whether the reason a pair is only proposed is the owner's own switch: a login of it (the one the ferret is on, or the one it would go to) is taken
 * out of automatic moves. That is the real reason whatever else is true of the pair (an old number, say), so the question says it first.
 */
export function offWhy(
  facts: PackFleetFacts,
  source: string,
  target: Pick<FleetRuntimeView, 'credential'>,
): AskedWhy | undefined {
  const own = facts.runtimes.find(runtime => runtimeNamed(runtime, source));
  const from = own === undefined ? undefined : rowOf(facts, own.credential.id);
  const to = rowOf(facts, target.credential.id);
  if (from === undefined || to === undefined) return undefined;
  return [from, to].some(login => login.allowAutoMove !== true && login.movesLater !== true)
    ? { code: 'off' }
    : undefined;
}
