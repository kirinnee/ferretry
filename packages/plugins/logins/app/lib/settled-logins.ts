/**
 * THE LOGINS WHILE ONE OF THEM IS BEING CHECKED. The machine answers "checking" for as long as it asks a provider, also about a
 * sign-in that ended long ago, so a list read in that moment says neither "works" nor "ended". A chat's sign-in card then keeps
 * what was known before: the box a person types a code in stays, and nothing is called signed in that nobody knows about.
 */
import { useEffect } from 'react';
import type { LoginList, LoginView } from '../../contract/index.ts';
import type { HomeLogins } from './home-logins-store.ts';

/** How often a card looks again during a check: one that changes nothing sends no event when it is done. */
const LOOK_AGAIN_MS = 2_000;

export interface SettledLogins {
  /** The list, with the status from before the check for every login that has one. */
  readonly list: LoginList;
  /** The logins that are being checked now. */
  readonly checking: ReadonlySet<string>;
  /** Of those, the ones nothing is known about yet. One signed in since it was last read is known: it works. */
  readonly unsure: ReadonlySet<string>;
}

const KNOWN = new WeakMap<object, Map<string, LoginView>>();

/** `store` is the one the list came from: every card of one computer shares what is known. */
export const settledLogins = (store: object, list: LoginList): SettledLogins => {
  const known = KNOWN.get(store) ?? new Map<string, LoginView>();
  KNOWN.set(store, known);
  const checking = new Set<string>();
  const unsure = new Set<string>();
  const logins = list.logins.map(login => {
    if (login.status.word !== 'checking') {
      known.set(login.id, login);
      return login;
    }
    checking.add(login.id);
    const before = known.get(login.id);
    if (before === undefined) unsure.add(login.id);
    // Signed in since: what was known is about the sign-in before this one.
    if (before === undefined || before.signInCounter !== login.signInCounter) return login;
    return { ...login, status: before.status };
  });
  return { list: { ...list, logins }, checking, unsure };
};

/** Reads the logins again now and then for as long as `checking` holds. */
export function useLookAgain(store: HomeLogins, checking: boolean, everyMs: number = LOOK_AGAIN_MS): void {
  useEffect(() => {
    if (!checking) return;
    const timer = globalThis.setInterval(() => void store.again(), everyMs);
    return () => globalThis.clearInterval(timer);
  }, [checking, everyMs, store]);
}
