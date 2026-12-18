import type { BrowserSignInLease } from '@ferretry/plugin-browsers/contract';

/**
 * ONE LOGIN AT A TIME PER BROWSER PROFILE (owner ruling 17 Dec, https://ferretry-secrets.pages.dev/sign-in/).
 *
 * A profile is one browser's shared logins, so two ferrets signing in at once could race each other (one's redirect
 * lands in the other's half-done chain, a code typed twice, a session replaced). The second sign-in on a profile WAITS
 * its turn, in order, then finds the profile already signed in. It never runs at the same time as the first.
 *
 * KEYED BY the profile identity Browsers reports for a ferret's own page (`BrowserProfileScopePort.profileOf`). A page with
 * no profile (incognito, throwaway, closed, foreign) has none: no lock, nothing to share, so it never waits.
 *
 * BOUNDED, SAYING WHY. A wait that outlasts `waitMs` ends with a refusal that names the cause; a holder that never lets go
 * is released after `holdMs`, so one stuck sign-in cannot lock the profile for good. In memory only: a restart ends every
 * sign-in, so there is nothing to recover.
 */
export interface ProfileLoginLockPorts {
  /** Browsers' answer for a ferret's page; `undefined` for a page with no shared profile. */
  readonly profileOf: (ferret: string, page: string) => Promise<string | undefined>;
  /** Calls `fire` once after `ms` and returns what cancels it. */
  readonly after: (ms: number, fire: () => void) => () => void;
  readonly waitMs: number;
  readonly holdMs: number;
}

interface Waiter {
  readonly turn: (lease: BrowserSignInLease) => void;
}

/** The sign-ins queued behind the one holding a profile, first in first out. */
type Held = Waiter[];

export class ProfileLoginLock {
  readonly #held = new Map<string, Held>();

  constructor(private readonly ports: ProfileLoginLockPorts) {}

  /** The lease for one sign-in of `ferret` on `page`: at once when its profile is free, after the ones ahead otherwise. */
  async begin(ask: { readonly ferret: string; readonly page: string }): Promise<BrowserSignInLease> {
    const profile = await this.ports.profileOf(ask.ferret, ask.page).catch(() => undefined);
    if (profile === undefined) return { release: () => undefined };
    if (!this.#held.has(profile)) return this.#take(profile);
    return await new Promise<BrowserSignInLease>(resolve => {
      const waiters = this.#held.get(profile) as Held;
      const stop = this.ports.after(this.ports.waitMs, () => {
        const at = waiters.indexOf(waiter);
        if (at < 0) return;
        waiters.splice(at, 1);
        resolve({
          refused: `Another sign-in on this browser profile has been running for over ${String(Math.round(this.ports.waitMs / 1000))} seconds, and only one login runs at a time per profile. Nothing was typed. Wait, then try again.`,
        });
      });
      const waiter: Waiter = {
        turn: lease => {
          stop();
          resolve(lease);
        },
      };
      waiters.push(waiter);
    });
  }

  #take(profile: string, waiting: Held = []): BrowserSignInLease {
    let released = false;
    const cancel = this.ports.after(this.ports.holdMs, () => release());
    const release = (): void => {
      if (released) return;
      released = true;
      cancel();
      const next = waiting.shift();
      this.#held.delete(profile);
      if (next !== undefined) next.turn(this.#take(profile, waiting));
    };
    this.#held.set(profile, waiting);
    return { release };
  }
}
