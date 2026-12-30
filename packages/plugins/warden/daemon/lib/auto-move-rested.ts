/**
 * A RESTED LOGIN AS A TARGET. The short token of a login (Claude's, some hours after its last use) has ended. Ferretry reads what is left on a
 * login with that token and renews none for it, so of a login nobody has used for a while there is no fresh number, only the last one. The tool
 * renews the sign-in by itself when a ferret starts there. So the last number decides, in this order:
 *
 *   1. a login with a fresh number;
 *   2. a rested login whose last number showed room: a window that has reset since counts as empty;
 *   3. AT A LIMIT ONLY, a rested login of which no number was ever read. The ferret can do nothing where it is.
 *
 * The last number can be too low (the same account may be used on another computer). The first answer there brings the true one, and a ferret
 * that finds the login full goes on by the same rule, inside the moves one hour allows.
 *
 * One ferret goes there first ({@link RestedTries}): whether the sign-in can be renewed is known only when a ferret has started on it.
 *
 * No IO, no clock, no globals.
 */
import { noFreshReading } from './auto-move.ts';
import { quotaOf, type FleetRuntimeView, type PackFleetFacts } from './foreign-pack.ts';

/**
 * The most that can be left on a RESTED login (its short token ended, the one that renews it is there), in percent of its fullest window;
 * `never-read` where no number was ever read. `undefined`: it is not rested, has a fresh number, has ended, or is known to be full.
 */
export function restedLeft(runtime: FleetRuntimeView, facts: PackFleetFacts): number | 'never-read' | undefined {
  const login = facts.credentials.find(row => row.id === runtime.credential.id);
  if (login?.status.word !== 'refresh_due' || login.ended !== undefined) return undefined;
  const quota = quotaOf(login, facts.now, facts.paneLimits?.get(login.id), facts.staleAfterMs);
  return quota.state === 'unknown' ? (quota.atMostLeftPercent ?? 'never-read') : undefined;
}

/** Why a login has too little to go by for a move at a limit: no fresh number, and it is not a rested one. */
export const nothingToGoBy = (runtime: FleetRuntimeView, facts: PackFleetFacts): string | undefined =>
  restedLeft(runtime, facts) === undefined ? noFreshReading(runtime, facts) : undefined;

/** The best of these logins for a ferret at its limit: the first of the three kinds above that has one, all of that kind. */
export function bestKnown(runtimes: readonly FleetRuntimeView[], facts: PackFleetFacts): readonly FleetRuntimeView[] {
  const fresh = runtimes.filter(runtime => noFreshReading(runtime, facts) === undefined);
  if (fresh.length > 0) return fresh;
  const rested = runtimes.filter(runtime => typeof restedLeft(runtime, facts) === 'number');
  return rested.length > 0 ? rested : runtimes.filter(runtime => restedLeft(runtime, facts) === 'never-read');
}

/** How long the first ferret on a rested login has it to itself: its start and first turn, minutes on a busy computer. */
const FIRST_ALONE_MS = 5 * 60_000;
/** Counted from its start: how long nobody else is sent to a login that was not renewed by it. */
const KEPT_AWAY_MS = 60 * 60_000;

/**
 * The rested logins a ferret was sent to. The tool renews the sign-in when it starts, and the login is no rested one any more; one that still
 * is could not be worked on. So nobody else is sent there before, and for an hour not at all. A restart of the daemon forgets it: one more
 * ferret tries.
 */
export class RestedTries {
  readonly #sent = new Map<string, number>();

  sent(login: string, nowMs: number): void {
    this.#sent.set(login, nowMs);
  }

  /** `trying`: the first ferret there may still renew it. `failed`: it did not. `undefined`: a ferret may go there. */
  of(runtime: FleetRuntimeView, facts: PackFleetFacts, nowMs: number): 'trying' | 'failed' | undefined {
    const at = this.#sent.get(runtime.credential.id);
    if (at === undefined || nowMs - at >= KEPT_AWAY_MS || restedLeft(runtime, facts) === undefined) return undefined;
    return nowMs - at < FIRST_ALONE_MS ? 'trying' : 'failed';
  }
}
