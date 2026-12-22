import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AccountList,
  AccountListSchema,
  IdentityLinksDocumentSchema,
  type Place,
} from '../../../contract/routes/index.ts';
import { IdentityObserver, noticedEdges } from '../../../daemon/lib/identity-observer.ts';
import { withEdges } from '../../../daemon/lib/identity-links.ts';

/**
 * NOTICING EDGES (W-124 U6), on the rule and on the observer's memory: a saved fill followed by a page that moved on, and
 * a round trip through the provider's login host. Accounts and hosts are synthetic. Every record is checked for a value.
 */

const AT = '2026-11-27T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, signIns: string[]) => ({
  kind: 'login',
  id,
  label: id,
  fields: { password: true },
  factors: [],
  signIns,
  createdAt: AT,
  updatedAt: AT,
});
const signIn = (n: number, accountId: string, place: Place, via?: string) => ({
  id: SI(n),
  account: accountId,
  place,
  method: via === undefined ? { kind: 'password' } : { kind: 'google', via },
  createdAt: AT,
  updatedAt: AT,
});
const WORLD: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [account('IDP_A', [SI(1)]), account('SITE_S', [SI(2)]), account('PLAIN', [SI(3)])],
  signIns: [
    signIn(1, 'IDP_A', site('idp.test')),
    signIn(2, 'SITE_S', site('site.test'), 'IDP_A'),
    signIn(3, 'PLAIN', site('plain.test')),
  ],
});
const START = Date.parse(AT);
const notice = (identity: string, trail: string[], moved = false, page = `${identity}-pg-1`, ms = START) => ({
  page,
  lifetime: 'lifetime-1',
  identity,
  host: trail.at(-1) as string,
  trail,
  moved,
  at: new Date(ms).toISOString(),
});
const fill = (account = 'PLAIN', page = 'work-pg-1', host = 'plain.test', ms = START) => ({
  kind: 'filled' as const,
  account: account as never,
  page,
  lifetime: 'lifetime-1',
  host,
  at: new Date(ms).toISOString(),
});
const run = (n: ReturnType<typeof notice>, fills: ReturnType<typeof fill>[] = []) =>
  noticedEdges({ notice: n, fills, list: WORLD } as Parameters<typeof noticedEdges>[0]);

describe('a page-bound successful delivery, then a page that moved on', () => {
  it('should record only the sign-in at the exact delivery host', () => {
    const f = fill();
    const out = run(notice('work', ['plain.test', 'home.test'], true), [f]);
    should(out.edges).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
    should(out.spent).eql([f]);
  });
  it('should record it when the address changed on the same host', () => {
    should(run(notice('work', ['plain.test'], true), [fill()]).edges).eql([
      { signIn: SI(3), identity: 'work', how: 'filled' },
    ]);
  });
  it('should refuse another identity and another page in the same identity', () => {
    should(run(notice('home', ['plain.test', 'home.test'], true), [fill()]).edges).eql([]);
    should(run(notice('work', ['plain.test', 'home.test'], true, 'work-pg-2'), [fill()]).edges).eql([]);
  });
  it('should require movement after delivery, the delivery host in the trail and a matching sign-in', () => {
    should(run(notice('work', ['plain.test']), [fill()]).edges).eql([]);
    should(run(notice('work', ['other.test', 'home.test'], true), [fill()]).edges).eql([]);
    should(run(notice('work', ['plain.test'], true), [fill('PLAIN', 'work-pg-1', 'other.test')]).edges).eql([]);
    should(run(notice('work', ['plain.test'], true, 'work-pg-1', START - 1), [fill()]).edges).eql([]);
    should(run(notice('work', ['plain.test'], true, 'work-pg-1', START + 300_001), [fill()]).edges).eql([]);
  });
  it('should never infer a provider edge, even from a fresh exact-provider fill and a round trip', () => {
    const n = notice('work', ['site.test', 'idp.test', 'site.test'], true);
    should(run(n).edges).eql([]);
    should(run(n, [fill('IDP_A', 'work-pg-1', 'idp.test')]).edges).eql([
      { signIn: SI(1), identity: 'work', how: 'filled' },
    ]);
  });
});

describe('the observer', () => {
  const build = () => {
    const clock = { ms: START };
    const recorded: unknown[] = [];
    const links = {
      links: async () => [{ signIn: SI(1), identity: 'work', seenAt: AT, how: 'filled' }],
      record: async (edges: readonly unknown[]) => {
        recorded.push(...edges);
        return [];
      },
    };
    const observer = new IdentityObserver({
      links,
      accounts: { list: async () => WORLD },
      nowMs: () => clock.ms,
    });
    return { observer, recorded, clock };
  };
  it('should keep replacement evidence separate from delayed notices, deliveries and closes of an ended lifetime', async () => {
    const { observer, recorded } = build();
    await observer.noticed(fill());
    await observer.noticed({ page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'work', closed: true, at: AT });
    const replacement = { ...notice('work', ['plain.test'], true), lifetime: 'lifetime-2' };
    // Even a late post-write callback for the old page cannot be spent by the replacement.
    await observer.noticed(fill());
    await observer.noticed(replacement);
    should(recorded).eql([]);
    await observer.noticed({ ...fill(), lifetime: 'lifetime-2' });
    // A stale delivery and close cannot replace or erase the replacement's own fill.
    await observer.noticed(fill());
    await observer.noticed({ page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'work', closed: true, at: AT });
    await observer.noticed(replacement);
    should(recorded).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
  });

  it('should discard a closed worker page’s delivery before the same identity reuses its page id', async () => {
    const { observer, recorded, clock } = build();
    await observer.noticed(fill());
    await observer.noticed({ page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'work', closed: true, at: AT });
    clock.ms += 1_000;
    await observer.noticed(notice('work', ['plain.test'], false, 'work-pg-1', clock.ms));
    await observer.noticed(notice('work', ['plain.test', 'home.test'], true, 'work-pg-1', clock.ms));
    should(recorded).eql([]);
    // A new successful delivery into the replacement page can still be learned.
    await observer.noticed(fill('PLAIN', 'work-pg-1', 'plain.test', clock.ms));
    await observer.noticed(notice('work', ['plain.test', 'home.test'], true, 'work-pg-1', clock.ms));
    should(recorded).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
  });
  it('should cancel an in-flight notice on close, without spending a replacement page’s delivery', async () => {
    const recorded: unknown[] = [];
    const read = Promise.withResolvers<void>();
    const observer = new IdentityObserver({
      links: { record: async edges => (recorded.push(...edges), []) },
      accounts: {
        list: async () => {
          await read.promise;
          return WORLD;
        },
      },
      nowMs: () => START,
    });
    await observer.noticed(fill());
    const old = observer.noticed(notice('work', ['plain.test'], true));
    await observer.noticed({ page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'work', closed: true, at: AT });
    await observer.noticed(fill());
    read.resolve();
    await old;
    should(recorded).eql([]);
    await observer.noticed(notice('work', ['plain.test'], true));
    should(recorded).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
  });
  it('should bind a delayed saved fill to its work page despite another identity’s old host trail', async () => {
    const { observer, recorded, clock } = build();
    await observer.noticed(notice('home', ['plain.test']));
    clock.ms += 10 * 60_000;
    await observer.noticed(notice('work', ['plain.test'], false, 'work-pg-1', clock.ms));
    clock.ms += 6 * 60_000;
    await observer.noticed(fill('PLAIN', 'work-pg-1', 'plain.test', clock.ms));
    await observer.noticed(notice('home', ['plain.test', 'x.test'], true, 'home-pg-1', clock.ms));
    await observer.noticed(notice('work', ['plain.test', 'x.test'], true, 'work-pg-2', clock.ms));
    should(recorded).eql([]);
    await observer.noticed(notice('work', ['plain.test', 'x.test'], true, 'work-pg-1', clock.ms));
    should(recorded).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
    await observer.noticed(notice('work', ['plain.test', 'x.test'], true, 'work-pg-1', clock.ms));
    should(recorded).have.length(1);
  });
  it('should expire a delivery, and refuse a stale or future report', async () => {
    const { observer, recorded, clock } = build();
    await observer.noticed(fill());
    clock.ms += 300_001;
    await observer.noticed(notice('work', ['plain.test'], true));
    await observer.noticed(notice('work', ['plain.test'], true, 'work-pg-1', clock.ms));
    await observer.noticed(fill('PLAIN', 'work-pg-1', 'plain.test', clock.ms + 1));
    await observer.noticed(notice('work', ['plain.test'], true, 'work-pg-1', clock.ms + 1));
    should(recorded).eql([]);
  });
  it('should keep simultaneous same-host deliveries in their own identities without picking between them', async () => {
    const { observer, recorded } = build();
    await observer.noticed(fill());
    await observer.noticed(fill('PLAIN', 'home-pg-1'));
    await observer.noticed(notice('home', ['plain.test', 'home.test'], true));
    await observer.noticed(notice('work', ['plain.test', 'home.test'], true));
    should(recorded).eql([
      { signIn: SI(3), identity: 'home', how: 'filled' },
      { signIn: SI(3), identity: 'work', how: 'filled' },
    ]);
  });
  it('should keep the latest delivered account on a page, never infer the earlier account', async () => {
    const { observer, recorded } = build();
    await observer.noticed(fill());
    await observer.noticed(fill('IDP_A', 'work-pg-1', 'idp.test'));
    await observer.noticed(notice('work', ['plain.test', 'idp.test', 'home.test'], true));
    should(recorded).eql([{ signIn: SI(1), identity: 'work', how: 'filled' }]);
  });
  it('should refuse unknown pages, mismatched identities and secret-bearing reports with a fixed sentence', async () => {
    const { observer } = build();
    for (const bad of [
      { ...notice('work', ['plain.test']), path: '/token/SECRET-123' },
      { ...notice('work', ['plain.test']), page: 'home-pg-1' },
      { ...notice('work', ['plain.test']), page: 'app' },
      { ...fill(), value: 'SECRET-123' },
      { ...fill(), page: 'app' },
      { ...fill(), host: 'plain.test/login?code=SECRET-123' },
      { page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'home', closed: true, at: AT },
      { page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'work', closed: true, at: AT, value: 'SECRET-123' },
    ]) {
      const error = await observer.noticed(bad).catch((e: Error) => e);
      should((error as Error).message).equal('that is not a page notice Accounts reads');
    }
  });
  it('should learn nothing from a provider visit with an identity-wide graph edge', async () => {
    const { observer, recorded } = build();
    await observer.noticed(notice('work', ['site.test', 'idp.test', 'site.test'], true));
    should(recorded).eql([]);
  });
});

describe('what is kept (withEdges)', () => {
  const EMPTY = IdentityLinksDocumentSchema.parse({ format: 1, links: [], proposals: [] });

  it('should hold keys, ids and times only, and move an edge up but never down', () => {
    const first = withEdges(EMPTY, [{ signIn: SI(2) as never, identity: 'work', how: 'filled' }], AT as never);
    const later = '2026-11-27T10:00:00.000Z';
    const second = withEdges(
      first,
      [{ signIn: SI(2) as never, identity: 'work', how: 'provider-round-trip' }],
      later as never,
    );
    const third = withEdges(second, [{ signIn: SI(2) as never, identity: 'work', how: 'filled' }], later as never);
    should(third.links).eql([{ signIn: SI(2), identity: 'work', seenAt: later, how: 'provider-round-trip' }]);
    should(Object.keys(third.links[0] as object).sort()).eql(['how', 'identity', 'seenAt', 'signIn']);
  });

  it("should keep the owner's word, and drop the proposal an edge answers", () => {
    const owner = IdentityLinksDocumentSchema.parse({
      format: 1,
      links: [{ signIn: SI(2), identity: 'work', seenAt: AT, how: 'owner' }],
      proposals: [{ signIn: SI(3), identity: 'work', why: 'x', proposedAt: AT }],
    });
    const next = withEdges(
      owner,
      [
        { signIn: SI(2) as never, identity: 'work', how: 'provider-round-trip' },
        { signIn: SI(3) as never, identity: 'work', how: 'filled' },
      ],
      AT as never,
    );
    should(next.links.find(link => link.signIn === SI(2))?.how).equal('owner');
    should(next.proposals).eql([]);
  });
});

describe('whether a page was seen signed in (the proof a sign-back-in is logged on)', () => {
  const build = () => {
    const clock = { ms: START };
    const observer = new IdentityObserver({
      links: { record: async () => [] },
      accounts: { list: async () => WORLD },
      nowMs: () => clock.ms,
    });
    return { observer, clock };
  };
  const ask = { page: 'work-pg-1', identity: 'work', host: 'plain.test', since: START };

  it('should say signed in only once a saved login was delivered into the page and the page moved on there', async () => {
    const { observer } = build();
    should(observer.signedIn(ask)).equal(false);
    await observer.noticed(notice('work', ['plain.test'], true));
    should(observer.signedIn(ask)).equal(false);
    await observer.noticed(fill());
    should(observer.signedIn(ask)).equal(false);
    await observer.noticed(notice('work', ['plain.test'], true));
    should(observer.signedIn(ask)).equal(true);
  });

  it('should not say it for another page, identity or host, after the window, or after the page closed', async () => {
    const { observer, clock } = build();
    await observer.noticed(fill());
    await observer.noticed(notice('work', ['plain.test'], true));

    should(observer.signedIn({ ...ask, page: 'work-pg-2' })).equal(false);
    should(observer.signedIn({ ...ask, identity: 'home' })).equal(false);
    should(observer.signedIn({ ...ask, host: 'site.test' })).equal(false);
    clock.ms = START + 5 * 60_000 + 1;
    should(observer.signedIn(ask)).equal(false);
    clock.ms = START;
    should(observer.signedIn(ask)).equal(true);
    await observer.noticed({ page: 'work-pg-1', lifetime: 'lifetime-1', identity: 'work', closed: true, at: AT });
    should(observer.signedIn(ask)).equal(false);
  });

  it('should cover the site a provider sign-in ends at: typed at the provider, the same page later lands on the site', async () => {
    const { observer } = build();
    const site = { ...ask, host: 'site.test' };
    await observer.noticed(fill());
    // Moving on at the provider marks it; the site is not covered until the page lands there.
    await observer.noticed(notice('work', ['plain.test'], true));
    should(observer.signedIn(site)).equal(false);
    await observer.noticed(notice('work', ['plain.test', 'site.test'], true));
    should(observer.signedIn(site)).equal(true);
    should(observer.signedIn(ask)).equal(true);
    // A login wall at the site forgets the whole mark.
    observer.walled({ page: 'work-pg-1', identity: 'work', host: 'site.test' });
    should(observer.signedIn(site)).equal(false);
  });

  it('should never make a mark from a landing alone, nor extend one to another page or lifetime', async () => {
    const { observer } = build();
    const site = { ...ask, host: 'site.test' };
    await observer.noticed(notice('work', ['plain.test', 'site.test'], true));
    should(observer.signedIn(site)).equal(false);
    await observer.noticed(fill());
    await observer.noticed(notice('work', ['plain.test'], true));
    await observer.noticed({ ...notice('work', ['plain.test', 'site.test'], true), lifetime: 'lifetime-2' });
    should(observer.signedIn(site)).equal(false);
    await observer.noticed(notice('home', ['plain.test', 'site.test'], true));
    should(observer.signedIn(site)).equal(false);
  });

  it('should count only a mark made at or after the asker began, never one from before', async () => {
    const { observer, clock } = build();
    await observer.noticed(fill());
    await observer.noticed(notice('work', ['plain.test'], true));
    should(observer.signedIn({ ...ask, since: START })).equal(true);
    clock.ms = START + 1_000;
    should(observer.signedIn({ ...ask, since: START + 1_000 })).equal(false);
    should(observer.signedIn({ ...ask, since: START })).equal(true);
  });

  it('should forget the mark when a login wall shows on that page, and only for that page, identity and host', async () => {
    const { observer } = build();
    await observer.noticed(fill());
    await observer.noticed(notice('work', ['plain.test'], true));
    observer.walled({ page: 'work-pg-2', identity: 'work', host: 'plain.test' });
    observer.walled({ page: 'work-pg-1', identity: 'home', host: 'plain.test' });
    observer.walled({ page: 'work-pg-1', identity: 'work', host: 'site.test' });
    should(observer.signedIn(ask)).equal(true);
    observer.walled({ page: 'work-pg-1', identity: 'work', host: 'plain.test' });
    should(observer.signedIn(ask)).equal(false);
  });
});
