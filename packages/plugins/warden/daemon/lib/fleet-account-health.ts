import type { WardenAccountHealth } from './failover.ts';
import { quotaOf, type PackFleetFacts } from './foreign-pack.ts';

/**
 * The health of every runtime the sweep may investigate on, read from the SAME fleet facts the auto-move judges a login by
 * (`WardenFleetFacts`): one reading of a login's quota, so the move and the failover can never disagree about whether it has room.
 *
 * Only what the facts PROVE is said. A runtime whose login is unknown is left out; a login with no fresh number says nothing about
 * its limit (`atLimit` stays absent, so it is never read as "confirmed healthy" and no demotion is lifted on it); a login that
 * needs signing in or has ended is not authenticated. A failing read is the caller's to turn into "no evidence".
 */
export function fleetAccountHealth(facts: PackFleetFacts): readonly WardenAccountHealth[] {
  return facts.runtimes.flatMap(runtime => {
    const login = facts.credentials.find(credential => credential.id === runtime.credential.id);
    if (login === undefined) return [];
    const quota = quotaOf(login, facts.now, facts.paneLimits?.get(login.id), facts.staleAfterMs);
    const signedOut = (login.status.word ?? runtime.credential.status) === 'needs_sign_in' || login.ended !== undefined;
    return [
      {
        agent: runtime.name,
        ...(signedOut ? { authOk: false } : {}),
        ...(quota.state === 'unknown' ? {} : { atLimit: quota.state === 'exhausted' }),
      },
    ];
  });
}
