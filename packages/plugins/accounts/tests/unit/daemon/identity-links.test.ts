import { describe, it } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import should from 'should';
import {
  IdentityLinksDocumentSchema,
  type IdentityLinksDocument,
  MAX_IDENTITY_LINK_PROPOSALS,
  MAX_IDENTITY_LINKS,
} from '../../../contract/routes/index.ts';
import { StateIdentityLinksStore } from '../../../daemon/adapters/state-identity-links-store.ts';
import {
  IdentityLinkError,
  IdentityLinks,
  identityLinkRows,
  withEdges,
  withoutEdge,
  withProposal,
} from '../../../daemon/lib/identity-links.ts';

/** The graph's edges at rest, and a ferret's "S lives in I" held for the owner: never an edge, never a value. */

const AT = '2026-11-27T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const EMPTY: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
const proposal = (n: number, identity: string) => ({
  signIn: SI(n) as never,
  identity,
  why: 'the login page is here',
  proposedAt: AT as never,
});

class MemoryState {
  value: unknown = undefined;
  failure: string | undefined;
  async read(_file: StateFileDef) {
    return this.failure === undefined
      ? ({ ok: true, value: this.value } as const)
      : ({ ok: false, error: { sentence: this.failure } } as const);
  }
  async write(_file: StateFileDef, body: unknown) {
    this.value = body;
  }
}

const world = (signIns: readonly number[] = [1, 2]) => {
  const state = new MemoryState();
  const links = new IdentityLinks({
    store: new StateIdentityLinksStore(state as never, {} as StateFileDef),
    accounts: { listing: async () => ({ signIns: signIns.map(n => ({ id: SI(n) as never })) }) },
    clock: { now: () => AT },
    redact: async text => text.replaceAll('hunter2', '[redacted]'),
  });
  return { state, links };
};

/** What a promise that must fail failed with; a promise that does not fail fails the test. */
const rejection = async (work: Promise<unknown>): Promise<Error> => {
  const outcome = await work.then(
    () => undefined,
    (error: unknown) => error as Error,
  );
  if (outcome === undefined) throw new Error('expected a refusal, but it went through');
  return outcome;
};

describe('the graph document', () => {
  it('should read as empty only from a home that never recorded an edge, and raise on a damaged file', async () => {
    const { state, links } = world();
    should(await links.links()).eql([]);

    state.failure = 'the file is damaged';
    should((await rejection(links.links())).message).equal('the file is damaged');
    state.failure = undefined;
    state.value = { links: [{ nonsense: true }] };
    should((await rejection(links.links())).message).not.containEql('nonsense');
  });

  it('should refuse an identity key that could leave the profile folder, a field it does not know, and a value', () => {
    const edge = { signIn: SI(1), identity: 'work', seenAt: AT, how: 'filled' };
    const parse = (link: object) => IdentityLinksDocumentSchema.safeParse({ format: 1, links: [link], proposals: [] });
    should(parse(edge).success).equal(true);
    for (const identity of ['../etc', 'Work', 'a/b', '']) should(parse({ ...edge, identity }).success).equal(false);
    should(parse({ ...edge, how: 'guessed' }).success).equal(false);
    should(parse({ ...edge, cookie: 'x' }).success).equal(false);
  });
});

describe('a ferret saying "S lives in I"', () => {
  it('should hold it as a pending proposal and never as an edge the graph reads', async () => {
    const { state, links } = world();

    should(await links.propose({ signIn: SI(1) as never, identity: 'work', why: 'it is here' })).equal('pending');

    should(await links.links()).eql([]);
    should((state.value as IdentityLinksDocument).proposals).eql([
      { signIn: SI(1), identity: 'work', why: 'it is here', proposedAt: AT },
    ]);
  });

  it('should keep one pending proposal per sign-in and identity, and say known when the graph already has the edge', () => {
    const once = withProposal(EMPTY, proposal(1, 'work'));
    const twice = withProposal(once.document, { ...proposal(1, 'work'), why: 'again' });
    should(twice.document.proposals).have.length(1);
    should(twice.document.proposals[0]?.why).equal('again');
    should(withProposal(once.document, proposal(1, 'home')).document.proposals).have.length(2);

    const held = {
      ...EMPTY,
      links: [{ signIn: SI(1) as never, identity: 'work', seenAt: AT as never, how: 'owner' as const }],
    };
    should(withProposal(held, proposal(1, 'work'))).eql({ document: held, filed: 'known' });
  });

  it('should cap the waiting proposals and refuse a sign-in that does not exist, in words', async () => {
    let document = EMPTY;
    for (let n = 0; n < MAX_IDENTITY_LINK_PROPOSALS; n += 1)
      document = withProposal(document, proposal(n + 1, 'work')).document;
    should(() => withProposal(document, proposal(999, 'work'))).throw(IdentityLinkError);

    const { links } = world([1]);
    const refused = await rejection(links.propose({ signIn: SI(7) as never, identity: 'work', why: 'x' }));
    should(refused).be.instanceOf(IdentityLinkError).and.have.property('code', 'not_found');
  });

  it('should redact the ferret’s reason before it rests, and keep it to one line', async () => {
    const { state, links } = world();
    await links.propose({ signIn: SI(1) as never, identity: 'work', why: 'password hunter2\nis on this page' });
    const why = (state.value as IdentityLinksDocument).proposals[0]?.why;
    should(why).equal('password [redacted] is on this page');
  });

  it('should not lose a proposal when two arrive together', async () => {
    const { state, links } = world();
    await Promise.all([
      links.propose({ signIn: SI(1) as never, identity: 'work', why: 'a' }),
      links.propose({ signIn: SI(2) as never, identity: 'home', why: 'b' }),
    ]);
    should((state.value as IdentityLinksDocument).proposals).have.length(2);
  });
});

describe('noticed edges', () => {
  const full = (how: 'filled' | 'owner') =>
    IdentityLinksDocumentSchema.parse({
      format: 1,
      links: Array.from({ length: MAX_IDENTITY_LINKS }, (_, index) => ({
        signIn: SI(index + 10),
        identity: 'work',
        seenAt: `2026-11-27T09:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`,
        how,
      })),
      proposals: [],
    });
  const fresh = { signIn: SI(1) as never, identity: 'home', how: 'filled' as const };

  it('should drop the oldest edge that is not the owner’s when the graph is full', () => {
    const next = withEdges(full('filled'), [fresh], AT as never);
    should(next.links.length).equal(MAX_IDENTITY_LINKS);
    should(next.links.some(link => link.signIn === SI(10))).equal(false);
    should(next.links.some(link => link.signIn === fresh.signIn)).equal(true);
  });

  it('should never drop the owner’s word to make room', () => {
    const next = withEdges(full('owner'), [fresh], AT as never);
    should(next.links.length).equal(MAX_IDENTITY_LINKS);
    should(next.links.some(link => link.signIn === fresh.signIn)).equal(false);
  });

  it('should write what was noticed through the store, and write nothing for nothing', async () => {
    const { state, links } = world();
    await links.record([]);
    should(state.value).equal(undefined);
    await links.record([{ signIn: SI(1) as never, identity: 'work', how: 'filled' }]);
    should((await links.links()).map(link => [link.signIn, link.identity, link.how])).eql([[SI(1), 'work', 'filled']]);
  });
});

describe('forgetting a link', () => {
  const link = (n: number, identity: string, how: 'filled' | 'owner' = 'filled') => ({
    signIn: SI(n) as never,
    identity,
    seenAt: AT as never,
    how,
  });
  const DOC: IdentityLinksDocument = {
    format: 1,
    links: [link(1, 'work'), link(1, 'home'), link(2, 'work', 'owner')],
    proposals: [proposal(1, 'work')],
  };

  it('should take exactly one edge, whoever knew it, and nothing else of the document', () => {
    const taken = withoutEdge(DOC, SI(1) as never, 'work', AT as never);
    should(taken.removed).be.true();
    should(taken.document.links.map(each => [each.signIn, each.identity])).eql([
      [SI(1), 'home'],
      [SI(2), 'work'],
    ]);
    should(taken.document.proposals).eql(DOC.proposals);
    should(withoutEdge(DOC, SI(2) as never, 'work', AT as never).removed).be.true();
  });

  it('should say nothing was taken, and hand the same document back, for an edge that is not there', () => {
    const none = withoutEdge(DOC, SI(3) as never, 'work', AT as never);
    should(none.removed).be.false();
    should(none.document).equal(DOC);
  });

  it('should write the forgotten edge through the store and write nothing for an edge that is not there', async () => {
    const w = world();
    w.state.value = DOC;
    should(await w.links.forget(SI(1) as never, 'home')).be.true();
    should((await w.links.links()).map(each => [each.signIn, each.identity])).eql([
      [SI(1), 'work'],
      [SI(2), 'work'],
    ]);
    const written = w.state.value;
    should(await w.links.forget(SI(1) as never, 'home')).be.false();
    should(w.state.value).equal(written);
  });

  it('should not lose a forget that arrives with a record', async () => {
    const w = world();
    w.state.value = DOC;
    await Promise.all([
      w.links.forget(SI(1) as never, 'work'),
      w.links.record([{ signIn: SI(2) as never, identity: 'home', how: 'filled' }]),
      w.links.forget(SI(1) as never, 'home'),
    ]);
    should((await w.links.links()).map(each => [each.signIn, each.identity])).eql([
      [SI(2), 'work'],
      [SI(2), 'home'],
    ]);
  });
});

describe('the links as the owner reads them', () => {
  const place = (host: string) => ({ kind: 'site', domains: [host], match: [] }) as never;
  const list = {
    accounts: [
      { id: 'GITHUB', label: 'GitHub' },
      { id: 'GOOGLE', label: 'Google alice' },
    ],
    signIns: [
      {
        id: SI(1),
        account: 'GITHUB',
        place: place('github.com'),
        via: { account: { id: 'GOOGLE', label: 'Google alice' } },
      },
      { id: SI(2), account: 'GOOGLE', place: place('accounts.google.com') },
      { id: SI(3), account: 'GONE', place: place('orphan.test') },
    ],
  } as never;
  const edge = (n: number, identity: string, extra: object = {}) =>
    ({ signIn: SI(n), identity, seenAt: AT, how: 'filled', ...extra }) as never;

  it('should join each edge to its account, place and provider, by identity then sign-in, with no value', () => {
    const rows = identityLinkRows(
      [edge(2, 'work'), edge(1, 'work', { lastSeenSignedOut: '2026-11-27T10:00:00.000Z' }), edge(1, 'home')],
      list,
    );
    should(rows.map(row => [row.identity, row.signIn])).eql([
      ['home', SI(1)],
      ['work', SI(1)],
      ['work', SI(2)],
    ]);
    should(rows[1]).eql({
      signIn: SI(1),
      account: { id: 'GITHUB', label: 'GitHub' },
      place: place('github.com'),
      identity: 'work',
      seenAt: AT,
      how: 'filled',
      lastSeenSignedOut: '2026-11-27T10:00:00.000Z',
      via: { id: 'GOOGLE', label: 'Google alice' },
    });
    should('via' in (rows[2] as object)).be.false();
    should('lastSeenSignedOut' in (rows[2] as object)).be.false();
  });

  it('should leave out an edge whose sign-in or account is gone, and keep every other', () => {
    const rows = identityLinkRows([edge(9, 'work'), edge(3, 'work'), edge(2, 'work')], list);
    should(rows.map(row => row.signIn)).eql([SI(2)]);
  });
});

describe('forgotten capacity and deliberate relinks', () => {
  it('should refuse a new forget at the cap without losing any older forgetting', async () => {
    const w = world();
    const held = Array.from({ length: MAX_IDENTITY_LINKS }, (_, n) => ({
      signIn: SI(n + 10),
      identity: 'work',
      forgottenAt: AT,
    }));
    const document = IdentityLinksDocumentSchema.parse({
      ...EMPTY,
      links: [{ signIn: SI(1), identity: 'home', seenAt: AT, how: 'filled' }],
      forgotten: held,
    });
    w.state.value = document;
    const refused = await rejection(w.links.forget(SI(1) as never, 'home'));
    should(refused).be.instanceOf(IdentityLinkError).and.have.property('code', 'capacity');
    should(refused.message).containEql('forgotten-link list is full');
    should(w.state.value).equal(document);
    should((await w.links.forgotten()).length).equal(MAX_IDENTITY_LINKS);
    should(withEdges(document, [{ signIn: SI(10) as never, identity: 'work', how: 'filled' }], AT as never).links).eql(
      document.links,
    );
    // Replacing the same held pair takes no extra capacity.
    const duplicate = {
      ...document,
      links: [{ signIn: SI(10) as never, identity: 'work', seenAt: AT as never, how: 'owner' as const }],
    };
    should(withoutEdge(duplicate, SI(10) as never, 'work', AT as never).document.forgotten).have.length(
      MAX_IDENTITY_LINKS,
    );
  });

  it('should keep a pair forgotten when all slots belong to the owner, then admit it by evicting a noticed edge', async () => {
    const w = world();
    const held = { signIn: SI(1) as never, identity: 'home', forgottenAt: AT as never };
    const document = IdentityLinksDocumentSchema.parse({
      ...EMPTY,
      forgotten: [held],
      links: Array.from({ length: MAX_IDENTITY_LINKS }, (_, n) => ({
        signIn: SI(n + 10),
        identity: 'work',
        seenAt: AT,
        how: 'owner',
      })),
    });
    w.state.value = document;
    should((await rejection(w.links.relink(held.signIn, held.identity, AT))).message).containEql('stays forgotten');
    should(w.state.value).equal(document);
    w.state.value = {
      ...document,
      links: document.links.map((each, n) => (n === 0 ? { ...each, how: 'filled' } : each)),
    };
    should(await w.links.relink(held.signIn, held.identity, AT)).be.true();
    const edges = await w.links.links();
    should(edges.length).equal(MAX_IDENTITY_LINKS);
    should(edges.some(each => each.signIn === SI(10))).be.false();
    should(edges.at(-1)).match({ signIn: SI(1), identity: 'home', how: 'owner' });
    should(await w.links.forgotten()).eql([]);
    const written = w.state.value;
    should(await w.links.relink(held.signIn, held.identity, AT)).be.false();
    should(w.state.value).equal(written);
  });

  it('should keep proposals bounded after redaction and report nothing forgotten in an empty graph', async () => {
    const w = world();
    should(await w.links.forgotten()).eql([]);
    await w.links.propose({ signIn: SI(1) as never, identity: 'home', why: 'x'.repeat(1000) });
    should((w.state.value as IdentityLinksDocument).proposals[0]?.why).have.length(300);
  });
});

describe('noticing a known or proposed pair', () => {
  it('should refresh a known edge without weakening proof, and remove only proposals that became edges', () => {
    const known = { signIn: SI(1) as never, identity: 'work', seenAt: AT as never, how: 'filled' as const };
    const held = { signIn: SI(2) as never, identity: 'home', forgottenAt: AT as never };
    const document = {
      ...EMPTY,
      links: [known],
      forgotten: [held],
      proposals: [proposal(1, 'work'), proposal(2, 'home'), proposal(1, 'home')],
    };
    const next = withEdges(
      document,
      [
        { signIn: SI(1) as never, identity: 'work', how: 'provider-round-trip' },
        { signIn: SI(2) as never, identity: 'home', how: 'filled' },
      ],
      AT as never,
    );
    should(next.links[0]?.how).equal('provider-round-trip');
    should(next.proposals.map(each => [each.signIn, each.identity])).eql([
      [SI(2), 'home'],
      [SI(1), 'home'],
    ]);
    should(
      withEdges(next, [{ signIn: SI(1) as never, identity: 'work', how: 'filled' }], AT as never).links[0]?.how,
    ).equal('provider-round-trip');
  });
});
