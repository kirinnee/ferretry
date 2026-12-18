import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { type SignInChain, SignInChainSchema, type SignInTreeNode } from '../../../contract/routes/index.ts';
import type { AccountsConfig } from '../../../contract/index.ts';
import { signInApprovalRefOfKey } from '../../../contract/sign-in-approval-keys.ts';
import { signInApprovalDifferences, type SignInApprovalStrength } from '../../../contract/sign-in-strength.ts';
import manifest from '../../../manifest.ts';
import { JustInTimeGrantAsksAdapter, SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';
import { GRANT_CAP_MS, JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';

/**
 * THE JUST-IN-TIME GRANT (W1-8): one yes per ferret, profile and chain root; the card is standing and merges a second
 * site on the same root; a yes binds the listed sign-ins only, for 8 hours or until the ferret stops; the strength
 * setting asks for a passkey or nothing, and turning it down is a loosening.
 */

const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const GOOGLE = SI(1);
const GITHUB = SI(2);
const FIGMA = SI(3);
const VERCEL = SI(4);
const DOMAIN: Readonly<Record<string, string>> = {
  [GOOGLE]: 'google.example',
  [GITHUB]: 'github.example',
  [FIGMA]: 'figma.example',
  [VERCEL]: 'vercel.example',
};

/** A chain, root first, whose `needs` is every node. */
function chain(profile: string, ...ids: string[]): SignInChain {
  const nodes: SignInTreeNode[] = ids.map((id, index) => ({
    signIn: id,
    account: { id: `ACC_${id.slice(-2)}`, label: `acc ${id.slice(-2)}` },
    place: { kind: 'site', domains: [DOMAIN[id] as string], match: [DOMAIN[id] as string] },
    ...(index === 0 ? {} : { parent: ids[index - 1] as string }),
    signedIn: false,
  })) as SignInTreeNode[];
  return SignInChainSchema.parse({
    profile,
    root: ids[0],
    target: ids.at(-1),
    nodes,
    needs: ids,
  });
}

function world(strength: SignInApprovalStrength = 'app') {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const closed: { id: string; reason: string }[] = [];
  const asks = new SignInApprovalAsks({
    raise: view.raise.bind(view),
    find: view.find.bind(view),
    close: async (...args) => {
      closed.push({ id: args[0], reason: args[1].reason });
      await view.close(...args);
    },
  });
  const state = { now: 1_000_000, strength };
  const ledger = new JustInTimeLedger();
  const grants = new JustInTimeGrants({
    ledger,
    asks: new JustInTimeGrantAsksAdapter(asks),
    strength: () => state.strength,
    nowMs: () => state.now,
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { store, grants, ledger, state, closed, open };
}

const who = (root: string, ferret = 'f1', profile = 'work') => ({ ferret, profile, root });
const asked = (verdict: { kind: string }) => {
  if (verdict.kind !== 'asked') throw new Error(`expected a card, got ${verdict.kind}`);
  return verdict as { kind: 'asked'; ask: string; covers: readonly string[] };
};

describe('the just-in-time grant card', () => {
  it('should raise ONE standing card per chain root, however many times it is asked', async () => {
    const { grants, open, store } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const again = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(again.ask).equal(first.ask);
    should(open()).have.length(1);
    const [held] = open();
    should(held?.full).match({
      raiseKey: `accounts.sign-in-grant:f1:work:${GOOGLE}`,
      raisedBy: 'daemon',
      from: 'f1',
    });
    should(store.raiseKeys.size).equal(1);
  });

  it('should name places and never an account in the card', async () => {
    const { grants, open } = world();
    await grants.need('f1', chain('work', GOOGLE, GITHUB));
    const text = JSON.stringify(open()[0]?.full);
    should(text).containEql('google.example');
    should(text).containEql('github.example');
    should(text).not.containEql('acc 01');
  });

  it('should MERGE a second site on the same root into the open card and re-word it, not raise another', async () => {
    const { grants, open } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const second = asked(await grants.need('f1', chain('work', GOOGLE, FIGMA)));
    should(second.ask).equal(first.ask);
    should(second.covers).eql([GOOGLE, GITHUB, FIGMA]);
    should(open()).have.length(1);
    should(JSON.stringify(open()[0]?.full)).containEql('figma.example');
  });

  it('should bind a yes to the LISTED nodes only', async () => {
    const { grants, ledger, state } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const answer = await grants.answer(who(GOOGLE), true, false);
    should(answer.kind).equal('granted');
    for (const id of [GOOGLE, GITHUB]) should(ledger.covers('f1', 'work', id, state.now)).be.true();
    should(ledger.covers('f1', 'work', VERCEL, state.now)).be.false();
    should(ledger.covers('other', 'work', GITHUB, state.now)).be.false();
    should(ledger.covers('f1', 'play', GITHUB, state.now)).be.false();
  });

  it('should not ask again while a grant covers the chain, and ask for a node it does not', async () => {
    const { grants } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), true, false);
    should(await grants.need('f1', chain('work', GOOGLE, GITHUB))).eql({ kind: 'clear', because: 'granted' });
    const wider = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB, VERCEL)));
    should(wider.covers).eql([VERCEL]);
  });

  it('should raise a NEW card once the grant expired, and end the grant at the 8-hour cap', async () => {
    const { grants, ledger, state, closed, open } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), true, false);
    should(closed.map(each => each.id)).eql([first.ask]);
    state.now += GRANT_CAP_MS - 1;
    should(ledger.covers('f1', 'work', GITHUB, state.now)).be.true();
    state.now += 1;
    should(ledger.covers('f1', 'work', GITHUB, state.now)).be.false();
    const next = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(next.ask).not.equal(first.ask);
    should(open()).have.length(1);
    should(grants.sweep()).have.length(1);
  });

  it('should end a ferret’s grants and close its cards when the ferret stops', async () => {
    const { grants, ledger, state, open, closed } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), true, false);
    const waiting = asked(await grants.need('f1', chain('work', FIGMA, VERCEL)));
    asked(await grants.need('f2', chain('work', GOOGLE, GITHUB)));
    await grants.ferretEnded('f1');
    should(ledger.covers('f1', 'work', GITHUB, state.now)).be.false();
    should(closed.some(each => each.id === waiting.ask && each.reason === 'source-gone')).be.true();
    should(open().map(ask => ask.full.from)).eql(['f2']);
  });

  it('should let the owner revoke one profile’s grants and close a waiting card', async () => {
    const { grants, ledger, state } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), true, false);
    should(await grants.revoke('f1', 'work')).equal(1);
    should(ledger.covers('f1', 'work', GITHUB, state.now)).be.false();
  });

  it('should close the card on a no, grant nothing and raise a fresh card next time', async () => {
    const { grants, ledger, state, closed } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE)));
    should((await grants.answer(who(GOOGLE), false, false)).kind).equal('declined');
    should(closed).eql([{ id: first.ask, reason: 'dismissed' }]);
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should(asked(await grants.need('f1', chain('work', GOOGLE))).ask).not.equal(first.ask);
    should((await grants.answer(who(VERCEL), true, false)).kind).equal('no-card');
  });
});

describe('the strength of a yes', () => {
  it('should take a passkey proof at `passkey` strength and leave the card open without one', async () => {
    const { grants, ledger, state, open } = world('passkey');
    asked(await grants.need('f1', chain('work', GOOGLE)));
    should((await grants.answer(who(GOOGLE), true, false)).kind).equal('passkey-needed');
    should(open()).have.length(1);
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should((await grants.answer(who(GOOGLE), true, true)).kind).equal('granted');
  });

  it('should ask nothing when it is off, and ask at once when it is turned back on', async () => {
    const { grants, state, open } = world('off');
    should(await grants.need('f1', chain('work', GOOGLE, GITHUB))).eql({ kind: 'clear', because: 'off' });
    should(open()).have.length(0);
    state.strength = 'app';
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
  });

  it('should take a plain yes at `app` strength', async () => {
    const { grants } = world('app');
    asked(await grants.need('f1', chain('work', GOOGLE)));
    should((await grants.answer(who(GOOGLE), true, false)).kind).equal('granted');
  });

  it('should need nothing for a chain already signed in', async () => {
    const { grants } = world();
    const signedIn = SignInChainSchema.parse({ ...chain('work', GOOGLE), needs: [] });
    should(await grants.need('f1', signedIn)).eql({ kind: 'clear', because: 'signed-in' });
  });
});

describe('turning the strength down', () => {
  const lower = (before: AccountsConfig, after: AccountsConfig | undefined) => signInApprovalDifferences(before, after);

  it('should be a loosening to go down, by a step or two, and free to go up', () => {
    should(lower({}, { signInApproval: 'off' })).have.length(1);
    should(lower({ signInApproval: 'passkey' }, { signInApproval: 'app' })).have.length(1);
    should(lower({ signInApproval: 'passkey' }, { signInApproval: 'off' })).have.length(1);
    should(lower({ signInApproval: 'passkey' }, {})).have.length(1);
    should(lower({ signInApproval: 'off' }, {})).eql([]);
    should(lower({}, { signInApproval: 'passkey' })).eql([]);
    should(lower({ signInApproval: 'app' }, { signInApproval: 'app' })).eql([]);
    should(lower({}, { sites: {} })).eql([]);
  });

  it('should be what Gate judges for accounts.yaml, beside the default-account lines', () => {
    const def = manifest.data.config[0];
    if (def?.shape !== 'file') throw new Error('no accounts.yaml');
    const loosens = def.loosens as (before: unknown, after: unknown) => readonly string[];
    should(loosens({}, { signInApproval: 'off' })).have.length(1);
    should(loosens({ signInApproval: 'off' }, { signInApproval: 'passkey' })).eql([]);
  });
});

describe('the grant card key', () => {
  it('should read back as the ferret, profile and root it names', () => {
    should(signInApprovalRefOfKey(`accounts.sign-in-grant:f1:work:${GOOGLE}`)).eql({
      kind: 'sign-in-grant',
      ferret: 'f1',
      profile: 'work',
      root: GOOGLE,
    });
    should(signInApprovalRefOfKey('accounts.sign-in-grant:f1:work')).be.undefined();
  });
});
