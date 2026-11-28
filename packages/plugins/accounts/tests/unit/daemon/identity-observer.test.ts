import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AccountList,
  AccountListSchema,
  type IdentityLink,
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
const PROVIDERS = { google: ['idp.test'] };
const notice = (identity: string, trail: string[], moved = false) => ({
  identity,
  host: trail.at(-1) as string,
  trail,
  moved,
  at: AT,
});
const fill = (account: string, atMs = 0) => ({ account: account as never, atMs });
const run = (
  over: Partial<Parameters<typeof noticedEdges>[0]> & { notice: ReturnType<typeof notice> },
): ReturnType<typeof noticedEdges> =>
  noticedEdges({
    fills: [],
    list: WORLD,
    links: [],
    taken: new Set(),
    providerHosts: PROVIDERS,
    ...over,
  } as Parameters<typeof noticedEdges>[0]);

describe('a saved fill, then a page that moved on (filled)', () => {
  it('should record the sign-in in the identity when the page left its login host', () => {
    const out = run({ notice: notice('work', ['plain.test', 'home.test']), fills: [fill('PLAIN')] });
    should(out.edges).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
    should(out.spent).eql([fill('PLAIN')]);
  });

  it('should record it when the address changed on the same host', () => {
    should(run({ notice: notice('work', ['plain.test'], true), fills: [fill('PLAIN')] }).edges).eql([
      { signIn: SI(3), identity: 'work', how: 'filled' },
    ]);
  });

  it('should record nothing while the page is still on the login unmoved, or when nothing was filled', () => {
    should(run({ notice: notice('work', ['plain.test']), fills: [fill('PLAIN')] }).edges).eql([]);
    should(run({ notice: notice('work', ['plain.test', 'home.test']) }).edges).eql([]);
  });

  it('should record nothing for an account whose sign-in is on another host', () => {
    should(run({ notice: notice('work', ['other.test', 'home.test']), fills: [fill('PLAIN')] }).edges).eql([]);
  });

  it('should never pick between two identities that showed the same host', () => {
    const out = run({
      notice: notice('work', ['plain.test', 'home.test']),
      fills: [fill('PLAIN')],
      taken: new Set(['plain.test']),
    });
    should(out.edges).eql([]);
  });
});

describe('a round trip through the provider (provider-round-trip)', () => {
  const trail = ['site.test', 'idp.test', 'site.test'];
  const live: IdentityLink = { signIn: SI(1) as never, identity: 'work', seenAt: AT as never, how: 'filled' };

  it('should record the site sign-in when the provider account is live in that identity', () => {
    should(run({ notice: notice('work', trail), links: [live] }).edges).eql([
      { signIn: SI(2), identity: 'work', how: 'provider-round-trip' },
    ]);
  });

  it('should count the provider account filled in the same report as live', () => {
    const out = run({ notice: notice('work', trail), fills: [fill('IDP_A')] });
    should(out.edges.map(edge => [edge.signIn, edge.how])).eql([
      [SI(1), 'filled'],
      [SI(2), 'provider-round-trip'],
    ]);
  });

  it('should record nothing when the provider account is live only in another identity', () => {
    should(run({ notice: notice('home', trail), links: [live] }).edges).eql([]);
  });

  it('should record nothing when the middle host is not the provider login host, or the page never came back', () => {
    should(run({ notice: notice('work', ['site.test', 'elsewhere.test', 'site.test']), links: [live] }).edges).eql([]);
    should(run({ notice: notice('work', ['site.test', 'idp.test']), links: [live] }).edges).eql([]);
  });
});

describe('the observer', () => {
  const build = (clock = { ms: 0 }, links: IdentityLink[] = []) => {
    const recorded: unknown[] = [];
    const observer = new IdentityObserver({
      links: {
        links: async () => links,
        record: async edges => {
          recorded.push(...edges);
        },
      },
      accounts: { list: async () => WORLD },
      nowMs: () => clock.ms,
      providerHosts: PROVIDERS,
    });
    return { observer, recorded, clock };
  };

  it('should turn a fill and a later report into one edge, and spend the fill', async () => {
    const { observer, recorded } = build();
    observer.filled('PLAIN' as never);
    await observer.noticed(notice('work', ['plain.test', 'home.test']));
    await observer.noticed(notice('work', ['plain.test', 'home.test']));
    should(recorded).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
  });

  it('should forget a fill the page did not move on from within the window', async () => {
    const { observer, recorded, clock } = build();
    observer.filled('PLAIN' as never);
    clock.ms = 6 * 60_000;
    await observer.noticed(notice('work', ['plain.test', 'home.test']));
    should(recorded).eql([]);
  });

  it('should refuse the host another identity showed, then record once that identity is quiet', async () => {
    const { observer, recorded, clock } = build();
    await observer.noticed(notice('home', ['plain.test']));
    observer.filled('PLAIN' as never);
    await observer.noticed(notice('work', ['plain.test', 'x.test']));
    should(recorded).eql([]);
    clock.ms = 6 * 60_000;
    observer.filled('PLAIN' as never);
    await observer.noticed(notice('work', ['plain.test', 'x.test']));
    should(recorded).eql([{ signIn: SI(3), identity: 'work', how: 'filled' }]);
  });

  it('should refuse a report that is not a notice, with a sentence that names none of it', async () => {
    const { observer } = build();
    const bad = { ...notice('work', ['a.test']), path: '/token/SECRET-123' };
    const error = await observer.noticed(bad).catch((e: Error) => e);
    should((error as Error).message).equal('that is not a page notice Accounts reads');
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
