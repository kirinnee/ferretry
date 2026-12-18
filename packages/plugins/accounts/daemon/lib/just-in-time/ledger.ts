import type { SignInId } from '../../../contract/routes/index.ts';

/**
 * WHO MAY SIGN IN WHERE, ONCE THE OWNER SAID YES (W1-8, docs/input-requests.md "Just-in-time grant"): a yes covers THAT
 * ferret in THAT browser profile for the sign-ins the card listed, until the ferret stops or {@link GRANT_CAP_MS},
 * whichever is first. In memory: a restart forgets every grant, so a ferret asks again, never the other way round.
 *
 * The grant gates the PROFILE, not a site: while it stands the ferret can use every site already signed in there (an
 * accepted risk, docs/security.md). Time comes in as `now` and nothing here is persisted or read from a clock.
 */

/** A yes lasts at most this long, whatever the ferret does. */
export const GRANT_CAP_MS = 8 * 3_600_000;

export interface JustInTimeGrant {
  readonly ferret: string;
  readonly profile: string;
  /** The chain's root: the card's name. */
  readonly root: SignInId;
  /** The sign-ins the yes covers: the ones the card listed, no others. */
  readonly covers: readonly SignInId[];
  readonly grantedAt: number;
  readonly expiresAt: number;
}

const keyOf = (ferret: string, profile: string, root: SignInId): string => JSON.stringify([ferret, profile, root]);

export class JustInTimeLedger {
  readonly #grants = new Map<string, JustInTimeGrant>();

  /** Records a yes to `covers` for the chain under `root`. A later yes for the same chain replaces the earlier one. */
  grant(
    who: Pick<JustInTimeGrant, 'ferret' | 'profile' | 'root'>,
    covers: readonly SignInId[],
    now: number,
  ): JustInTimeGrant {
    const grant: JustInTimeGrant = { ...who, covers: [...covers], grantedAt: now, expiresAt: now + GRANT_CAP_MS };
    this.#grants.set(keyOf(who.ferret, who.profile, who.root), grant);
    return grant;
  }

  /** Whether a live grant of this ferret in this profile covers this sign-in. */
  covers(ferret: string, profile: string, signIn: SignInId, now: number): boolean {
    return this.list(now).some(
      grant => grant.ferret === ferret && grant.profile === profile && grant.covers.includes(signIn),
    );
  }

  /** The grants still standing, soonest granted first. */
  list(now: number): readonly JustInTimeGrant[] {
    return [...this.#grants.values()]
      .filter(grant => grant.expiresAt > now)
      .toSorted(
        (a, b) =>
          a.grantedAt - b.grantedAt ||
          (keyOf(a.ferret, a.profile, a.root) < keyOf(b.ferret, b.profile, b.root) ? -1 : 1),
      );
  }

  /** The owner took a grant back: one chain's, or every grant of the ferret in the profile. Answers what was removed. */
  revoke(ferret: string, profile: string, root?: SignInId): readonly JustInTimeGrant[] {
    return this.#drop(
      grant => grant.ferret === ferret && grant.profile === profile && (root === undefined || grant.root === root),
    );
  }

  /** The ferret stopped or is gone: every grant of it ends. */
  ferretEnded(ferret: string): readonly JustInTimeGrant[] {
    return this.#drop(grant => grant.ferret === ferret);
  }

  /** Forgets the grants that ran out. Answers them, so their cards can be closed. */
  sweep(now: number): readonly JustInTimeGrant[] {
    return this.#drop(grant => grant.expiresAt <= now);
  }

  #drop(match: (grant: JustInTimeGrant) => boolean): readonly JustInTimeGrant[] {
    const gone = [...this.#grants.entries()].filter(([, grant]) => match(grant));
    for (const [key] of gone) this.#grants.delete(key);
    return gone.map(([, grant]) => grant);
  }
}
