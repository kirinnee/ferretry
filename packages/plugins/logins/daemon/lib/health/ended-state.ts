/**
 * A login's health as a LEVEL, not an edge (docs: PLAN §1 "Dead is a level"): what is held per login is the sign-in
 * COUNTER and, while the login is ended, which sign-in ended, why and since when. Every effect a consumer applies (a
 * move, a notice, a mark on a ferret) is keyed by `loginId + signIn`, so a pass that re-states the level every time is
 * harmless and a lost event is repaired by the next pass. Pure: no clock, no port.
 */
import type { LoginEndedReason, LoginHealthState } from '../../../contract/index.ts';

export type LoginHealthEntry = LoginHealthState['logins'][string];

/** What ONE read of the login's own record said. `unknown` is a read that could not tell (unreadable, not signed in, no file). */
export type Observation =
  | { readonly kind: 'alive' }
  | { readonly kind: 'ended'; readonly reason: LoginEndedReason }
  | { readonly kind: 'unknown' };

/** What a consumer must be told: this sign-in ended (re-stated while it holds), or is alive again. Idempotent on the key. */
export type Effect =
  | { readonly kind: 'ended'; readonly signIn: number; readonly reason: LoginEndedReason }
  | { readonly kind: 'restored'; readonly signIn: number };

export interface Step {
  readonly entry: LoginHealthEntry;
  /** Whether the entry differs from `prev` (what is worth saving and announcing). */
  readonly changed: boolean;
  readonly effect?: Effect;
}

const FRESH: LoginHealthEntry = { signIn: 0, alive: false };

/**
 * One read applied to what was held.
 * - dead → alive: the counter goes up by one, the ended level is cleared, and `restored` carries the NEW number;
 * - ended (again or still): the level is kept with its original `since`, and `ended` is re-stated;
 * - alive with a counter above 0: `restored` is re-stated (a lost restore is repaired; the mark is a no-op when nothing is parked);
 * - unknown: nothing changes, and an ended level is re-stated.
 */
export function observe(prev: LoginHealthEntry | undefined, observation: Observation, now: number): Step {
  const before = prev ?? FRESH;
  switch (observation.kind) {
    case 'ended': {
      const ended =
        before.ended !== undefined && before.ended.signIn === before.signIn
          ? before.ended
          : { signIn: before.signIn, reason: observation.reason, since: now };
      const entry: LoginHealthEntry = { signIn: before.signIn, alive: false, ended };
      return {
        entry,
        changed: prev === undefined || JSON.stringify(prev) !== JSON.stringify(entry),
        effect: { kind: 'ended', signIn: before.signIn, reason: ended.reason },
      };
    }
    case 'alive': {
      if (before.ended !== undefined) {
        const signIn = before.signIn + 1;
        return { entry: { signIn, alive: true }, changed: true, effect: { kind: 'restored', signIn } };
      }
      const entry: LoginHealthEntry = { signIn: before.signIn, alive: true };
      return {
        entry,
        changed: prev === undefined || prev.alive !== true,
        ...(before.signIn > 0 ? { effect: { kind: 'restored', signIn: before.signIn } as const } : {}),
      };
    }
    case 'unknown':
      return {
        entry: before,
        changed: prev === undefined,
        ...(before.ended === undefined
          ? {}
          : { effect: { kind: 'ended', signIn: before.signIn, reason: before.ended.reason } as const }),
      };
  }
}

/**
 * The person signed the login in (`LoginSignedIn`): the counter goes up and the ended level is cleared at once, so the
 * new sign-in is its own key. A read after it decides whether this sign-in is alive (if not, it ends at the NEW number).
 */
export function signedIn(prev: LoginHealthEntry | undefined): Step {
  const before = prev ?? FRESH;
  const signIn = before.signIn + 1;
  return {
    entry: { signIn, alive: true },
    changed: true,
    ...(before.ended === undefined ? {} : { effect: { kind: 'restored', signIn } as const }),
  };
}

/**
 * The login was REMOVED (its file went away). The counter is monotonic per login id for ever: it is never reset, and a
 * removal moves it up by one, so an id that is removed and added again is a new sign-in with a strictly higher number
 * (an effect keyed by `loginId + signIn` is never mistaken for the old login's). The ended level goes with the login; no
 * effect is sent, because a ferret on a removed login has nothing to resume on.
 */
export function removed(prev: LoginHealthEntry | undefined): Step {
  const before = prev ?? FRESH;
  return { entry: { signIn: before.signIn + 1, alive: false }, changed: true };
}
