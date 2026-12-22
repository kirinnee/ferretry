import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AccountList,
  AccountListSchema,
  type IdentityLink,
  type Place,
  SignInChainSchema,
  SignInTreeSchema,
  SignInTreesViewSchema,
} from '../../../contract/routes/index.ts';
import { signInApprovalRefOfKey } from '../../../contract/sign-in-approval-keys.ts';
import { chainAsk, signInChain, signInTree, signInTrees } from '../../../daemon/lib/identity-graph.ts';

/**
 * THE SIGN-IN TREE PER PROFILE (W1-6), on the pure functions only. The world: Google (root, `google.example`), GitHub
 * signs in with Google, Vercel and Netlify sign in with GitHub, Figma signs in with Google, Plain has its own password.
 */

const AT = '2026-12-18T09:00:00.000Z';
const LATER = '2026-12-18T10:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, signIns: string[]) => ({
  kind: 'login',
  id,
  label: id.toLowerCase(),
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
const list = (accounts: ReturnType<typeof account>[], signIns: ReturnType<typeof signIn>[]): AccountList =>
  AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts,
    signIns: signIns.map(each => {
      const via = each.method.via;
      if (via === undefined) return each;
      const provider = signIns.find(other => other.account === via && other.place.kind === 'site');
      return {
        ...each,
        via: {
          account: { id: via, label: via.toLowerCase() },
          ...(provider === undefined ? {} : { signIn: provider.id }),
        },
      };
    }),
  });
const link = (n: number, identity: string, extra: Partial<IdentityLink> = {}): IdentityLink => ({
  signIn: SI(n),
  identity,
  seenAt: AT,
  how: 'filled',
  ...extra,
});

const WORLD = list(
  [
    account('GOOGLE', [SI(1)]),
    account('GITHUB', [SI(2)]),
    account('VERCEL', [SI(3)]),
    account('NETLIFY', [SI(4)]),
    account('FIGMA', [SI(5)]),
    account('PLAIN', [SI(6)]),
  ],
  [
    signIn(1, 'GOOGLE', site('google.example')),
    signIn(2, 'GITHUB', site('github.example'), 'GOOGLE'),
    signIn(3, 'VERCEL', site('vercel.example'), 'GITHUB'),
    signIn(4, 'NETLIFY', site('netlify.example'), 'GITHUB'),
    signIn(5, 'FIGMA', site('figma.example'), 'GOOGLE'),
    signIn(6, 'PLAIN', site('plain.example')),
  ],
);

const ids = (nodes: readonly { signIn: string }[]): string[] => nodes.map(node => node.signIn);

describe('the sign-in tree of a profile (signInTree)', () => {
  it('should hang each site off the provider it signs in with, one node per sign-in, tagged with its account', () => {
    const tree = signInTree([link(3, 'work'), link(4, 'work'), link(5, 'work')], WORLD, 'work');
    should(SignInTreeSchema.safeParse(tree).success).be.true();
    should(tree.profile).equal('work');
    should(ids(tree.nodes)).eql([SI(1), SI(2), SI(3), SI(4), SI(5)]);
    const parents = Object.fromEntries(tree.nodes.map(node => [node.signIn, node.parent]));
    should(parents).eql({ [SI(1)]: undefined, [SI(2)]: SI(1), [SI(3)]: SI(2), [SI(4)]: SI(2), [SI(5)]: SI(1) });
    should(tree.nodes[0]?.account).eql({ id: 'GOOGLE', label: 'google' });
  });

  it('should show a provider the profile has not signed in yet as a node that needs it', () => {
    const tree = signInTree([link(3, 'work')], WORLD, 'work');
    should(tree.nodes.map(node => [node.signIn, node.signedIn])).eql([
      [SI(1), false],
      [SI(2), false],
      [SI(3), true],
    ]);
  });

  it('should keep two profiles apart and name where a node lives instead', () => {
    const links = [link(1, 'work'), link(1, 'home'), link(2, 'home')];
    should(ids(signInTree(links, WORLD, 'work').nodes)).eql([SI(1)]);
    const home = signInTree(links, WORLD, 'home');
    should(ids(home.nodes)).eql([SI(1), SI(2)]);
    const work = signInTree([link(2, 'home'), link(3, 'work')], WORLD, 'work');
    const github = work.nodes.find(node => node.signIn === SI(2));
    should(github?.elsewhere).eql(['home']);
    should(github?.signedIn).be.false();
  });

  it('should read a sign-out as not signed in until a later sighting clears it', () => {
    const out = signInTree([link(1, 'work', { lastSeenSignedOut: LATER })], WORLD, 'work');
    should(out.nodes[0]?.signedIn).be.false();
    const back = signInTree([link(1, 'work', { seenAt: LATER, lastSeenSignedOut: AT })], WORLD, 'work');
    should(back.nodes[0]?.signedIn).be.true();
  });

  it('should be empty for a profile that holds nothing', () => {
    should(signInTree([link(1, 'home')], WORLD, 'work').nodes).eql([]);
  });
});

describe('the chain one login runs (signInChain)', () => {
  const need = (links: IdentityLink[], host: string) => {
    const result = signInChain(links, WORLD, 'work', host);
    if (!result.ok) throw new Error(result.refusal.message);
    should(SignInChainSchema.safeParse(result.chain).success).be.true();
    return result.chain;
  };

  it('should order the chain root first with the site last, and need every node when nothing is signed in', () => {
    const chain = need([], 'vercel.example');
    should(ids(chain.nodes)).eql([SI(1), SI(2), SI(3)]);
    should(chain.root).equal(SI(1));
    should(chain.target).equal(SI(3));
    should(chain.needs).eql([SI(1), SI(2), SI(3)]);
  });

  it('should skip a signed-in node and everything above it: only the missing links run', () => {
    should(need([link(2, 'work')], 'vercel.example').needs).eql([SI(3)]);
    should(need([link(1, 'work')], 'vercel.example').needs).eql([SI(2), SI(3)]);
    should(need([link(3, 'work')], 'vercel.example').needs).eql([]);
  });

  it('should be one node with one need for a site with its own password', () => {
    const chain = need([], 'plain.example');
    should(ids(chain.nodes)).eql([SI(6)]);
    should(chain.root).equal(SI(6));
    should(chain.needs).eql([SI(6)]);
  });

  it('should refuse a host nobody signs in at', () => {
    const result = signInChain([], WORLD, 'work', 'nowhere.example');
    should(result.ok).be.false();
    should(!result.ok && result.refusal.code).equal('unknown-site');
  });

  it('should refuse a host two accounts hold when none is the one live here, and take the live one when there is one', () => {
    const world = list(
      [account('GOOGLE', [SI(1)]), account('ONE', [SI(7)]), account('TWO', [SI(8)])],
      [
        signIn(1, 'GOOGLE', site('google.example')),
        signIn(7, 'ONE', site('shared.example')),
        signIn(8, 'TWO', site('shared.example')),
      ],
    );
    const refused = signInChain([], world, 'work', 'shared.example');
    should(!refused.ok && refused.refusal.code).equal('ambiguous-account');
    should(!refused.ok && refused.refusal.message)
      .containEql('one')
      .and.containEql('two');
    const taken = signInChain([link(8, 'work')], world, 'work', 'shared.example');
    should(taken.ok && taken.chain.target).equal(SI(8));
  });

  it('should refuse a circle of via links with words naming both accounts, never loop', () => {
    const circle = list(
      [account('A', [SI(1)]), account('B', [SI(2)])],
      [signIn(1, 'A', site('a.example'), 'B'), signIn(2, 'B', site('b.example'), 'A')],
    );
    const result = signInChain([], circle, 'work', 'a.example');
    should(!result.ok && result.refusal.code).equal('cycle');
    should(!result.ok && result.refusal.message)
      .containEql('circle')
      .and.containEql('a')
      .and.containEql('b');
    should(signInTree([link(1, 'work')], circle, 'work').nodes.length).be.belowOrEqual(2);
  });

  it('should refuse a provider that has no sign-in of its own', () => {
    const world = list(
      [account('GOOGLE', []), account('GITHUB', [SI(2)])],
      [signIn(2, 'GITHUB', site('github.example'), 'GOOGLE')],
    );
    const result = signInChain([], world, 'work', 'github.example');
    should(!result.ok && result.refusal.code).equal('no-provider');
  });

  it('should NOT refuse because of an edge in another profile alone: it stays information, and nothing is needed from it', () => {
    // GitHub is live here, Google has an edge only in home, Netlify needs a sign-in here: Google is not needed.
    const result = signInChain([link(2, 'work'), link(1, 'home')], WORLD, 'work', 'netlify.example');
    should(result.ok && result.chain.needs).eql([SI(4)]);
    const github = signInTree([link(2, 'work'), link(1, 'home')], WORLD, 'work').nodes.find(
      node => node.signIn === SI(1),
    );
    should(github?.elsewhere).eql(['home']);
  });

  it('should refuse other-profile only for a real one-account-per-site conflict: a needed node at a site with ANOTHER account live here', () => {
    const world = list(
      [account('GOOGLE', [SI(1)]), account('GOOGLE2', [SI(9)]), account('GITHUB', [SI(2)])],
      [
        signIn(1, 'GOOGLE', site('accounts.google.example')),
        signIn(9, 'GOOGLE2', site('accounts.google.example')),
        signIn(2, 'GITHUB', site('github.example'), 'GOOGLE'),
      ],
    );
    const result = signInChain([link(9, 'work')], world, 'work', 'github.example');
    should(!result.ok && result.refusal.code).equal('other-profile');
    const message = !result.ok ? result.refusal.message : '';
    should(message).containEql('google').and.containEql('google2').and.containEql('work');
    // the same account live in another profile is not a conflict, and a live node here ends the walk before it
    should(signInChain([link(9, 'home')], world, 'work', 'github.example').ok).be.true();
    should(signInChain([link(9, 'work'), link(2, 'work')], world, 'work', 'github.example').ok).be.true();
  });

  it('should refuse in words a chain longer than the schema allows, never build an object its own schema rejects', () => {
    const accounts = Array.from({ length: 12 }, (_, n) => account(`A${n}`, [SI(n + 1)]));
    const signIns = accounts.map((_, n) =>
      signIn(n + 1, `A${n}`, site(`a${n}.example`), n + 1 < accounts.length ? `A${n + 1}` : undefined),
    );
    const long = list(accounts, signIns);
    const result = signInChain([], long, 'work', 'a0.example');
    should(!result.ok && result.refusal.code).equal('too-long');
    // nine nodes is the most one chain holds
    const nine = signInChain([], long, 'work', 'a3.example');
    should(nine.ok && SignInChainSchema.safeParse(nine.chain).success).be.true();
  });

  it('should list the whole loop in the cycle message, not only two accounts', () => {
    const circle = list(
      [account('A', [SI(1)]), account('B', [SI(2)]), account('C', [SI(3)])],
      [
        signIn(1, 'A', site('a.example'), 'B'),
        signIn(2, 'B', site('b.example'), 'C'),
        signIn(3, 'C', site('c.example'), 'A'),
      ],
    );
    const result = signInChain([], circle, 'work', 'a.example');
    should(!result.ok && result.refusal.code).equal('cycle');
    should(!result.ok && result.refusal.message).containEql(
      'a signs in through b signs in through c signs in through a',
    );
  });

  it('should NOT refuse a provider held elsewhere when nothing here depends on it: it is one more sign-in to run', () => {
    should(need([link(1, 'home'), link(2, 'home')], 'vercel.example').needs).eql([SI(1), SI(2), SI(3)]);
  });
});

describe('the one approval for a chain (chainAsk)', () => {
  const chainOf = (links: IdentityLink[], host: string) => {
    const result = signInChain(links, WORLD, 'work', host);
    if (!result.ok) throw new Error(result.refusal.message);
    return result.chain;
  };

  it('should key the ask by the ROOT and cover every node that must run, root first', () => {
    const ask = chainAsk(chainOf([], 'vercel.example'));
    should(ask?.root).equal(SI(1));
    should(ask?.covers).eql([SI(1), SI(2), SI(3)]);
    should(ask?.key).equal(`accounts.sign-in-chain:work:${SI(1)}`);
    should(signInApprovalRefOfKey(ask?.key)).eql({ kind: 'sign-in-chain', profile: 'work', root: SI(1) });
  });

  it('should give sibling sites on one tree the SAME key: children never raise their own', () => {
    const vercel = chainAsk(chainOf([], 'vercel.example'));
    const netlify = chainAsk(chainOf([], 'netlify.example'));
    const figma = chainAsk(chainOf([], 'figma.example'));
    should(netlify?.key).equal(vercel?.key);
    should(figma?.key).equal(vercel?.key);
  });

  it('should raise ONE ask when the root expired, however many sites hang off it', () => {
    const expired = [1, 2, 3, 4, 5].map(n => link(n, 'work', { lastSeenSignedOut: LATER }));
    const keys = ['vercel.example', 'netlify.example', 'figma.example', 'github.example'].map(
      host => chainAsk(chainOf(expired, host))?.key,
    );
    should(new Set(keys).size).equal(1);
    should(keys[0]).equal(`accounts.sign-in-chain:work:${SI(1)}`);
  });

  it('should key a different profile separately and a different root separately', () => {
    const work = chainAsk(chainOf([], 'vercel.example'));
    const other = signInChain([], WORLD, 'home', 'vercel.example');
    should(other.ok && chainAsk(other.chain)?.key).not.equal(work?.key);
    should(chainAsk(chainOf([], 'plain.example'))?.key).not.equal(work?.key);
  });

  it('should ask nothing when the site is already signed in', () => {
    should(chainAsk(chainOf([link(3, 'work')], 'vercel.example'))).be.undefined();
  });
});

describe('every profile’s tree (signInTrees)', () => {
  it('should draw one tree per profile that holds a sign-in, in profile key order, and skip a sign-in the listing lacks', () => {
    const links = [link(3, 'work'), link(1, 'home'), link(99, 'ghost')];
    const trees = signInTrees(links, WORLD);
    should(trees.map(tree => tree.profile)).eql(['home', 'work']);
    should(trees.every(tree => SignInTreesViewSchema.safeParse({ v: 1, trees: [tree] }).success)).be.true();
    should(ids(trees[1]?.nodes ?? [])).eql([SI(1), SI(2), SI(3)]);
  });

  it('should answer no trees when nothing is linked', () => {
    should(signInTrees([], WORLD)).eql([]);
  });
});
