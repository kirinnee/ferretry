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
  /** A registry yes never authorizes another registry or an ordinary browser sign-in. */
  readonly registry?: string;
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
  /** One record per yes: the sign-ins that yes ADDED, with its own expiry. A later yes never changes an earlier record. */
  #grants: JustInTimeGrant[] = [];

  /**
   * Records a yes to `covers` for the chain under `root`. Sign-ins an earlier live yes still covers keep THAT yes's
   * expiry; only the newly approved ones get this yes's. Answers the record written (no covers when nothing was new).
   */
  grant(
    who: Pick<JustInTimeGrant, 'ferret' | 'profile' | 'root' | 'registry'>,
    covers: readonly SignInId[],
    now: number,
  ): JustInTimeGrant {
    const fresh = covers.filter(id => !this.covers(who.ferret, who.profile, id, now, who.registry));
    const grant: JustInTimeGrant = { ...who, covers: fresh, grantedAt: now, expiresAt: now + GRANT_CAP_MS };
    if (fresh.length > 0) this.#grants.push(grant);
    return grant;
  }

  /** Whether a live grant of this ferret in this profile covers this sign-in. */
  covers(ferret: string, profile: string, signIn: SignInId, now: number, registry?: string): boolean {
    return this.list(now).some(
      grant =>
        grant.ferret === ferret &&
        grant.profile === profile &&
        grant.registry === registry &&
        grant.covers.includes(signIn),
    );
  }

  /** The grants still standing, soonest granted first. */
  list(now: number): readonly JustInTimeGrant[] {
    return this.#grants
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
    const gone = this.#grants.filter(match);
    this.#grants = this.#grants.filter(grant => !match(grant));
    return gone;
  }
}
