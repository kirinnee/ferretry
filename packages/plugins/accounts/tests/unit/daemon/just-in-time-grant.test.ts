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
  const notes: string[] = [];
  const asks = new SignInApprovalAsks({
    raise: view.raise.bind(view),
    find: view.find.bind(view),
    close: async (...args) => {
      closed.push({ id: args[0], reason: args[1].reason });
      notes.push(args[1].note ?? '');
      await view.close(...args);
    },
  });
  const state = { now: 1_000_000, strength };
  const ledger = new JustInTimeLedger();
  const grants = new JustInTimeGrants({
    ledger,
    asks: new JustInTimeGrantAsksAdapter(asks, view),
    strength: () => state.strength,
    nowMs: () => state.now,
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { store, view, grants, ledger, state, closed, notes, open };
}

const who = (root: string, ferret = 'f1', profile = 'work') => ({ ferret, profile, root });
/** The card the owner last saw: what a test's yes answers (a stale view is built by hand). */
let lastSeen: { ask: string; covers: readonly string[] } = { ask: '', covers: [] };
const seen = () => lastSeen;
const asked = (verdict: { kind: string }) => {
  if (verdict.kind !== 'asked') throw new Error(`expected a card, got ${verdict.kind}`);
  const card = verdict as { kind: 'asked'; ask: string; covers: readonly string[] };
  lastSeen = { ask: card.ask, covers: card.covers };
  return card;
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
    const answer = await grants.answer(who(GOOGLE), seen(), true, false);
    should(answer.kind).equal('granted');
    for (const id of [GOOGLE, GITHUB]) should(ledger.covers('f1', 'work', id, state.now)).be.true();
    should(ledger.covers('f1', 'work', VERCEL, state.now)).be.false();
    should(ledger.covers('other', 'work', GITHUB, state.now)).be.false();
    should(ledger.covers('f1', 'play', GITHUB, state.now)).be.false();
  });

  it('should not ask again while a grant covers the chain, and ask for a node it does not', async () => {
    const { grants } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), seen(), true, false);
    should(await grants.need('f1', chain('work', GOOGLE, GITHUB))).eql({ kind: 'clear', because: 'granted' });
    const wider = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB, VERCEL)));
    should(wider.covers).eql([VERCEL]);
  });

  it('should raise a NEW card once the grant expired, and end the grant at the 8-hour cap', async () => {
    const { grants, ledger, state, closed, open } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), seen(), true, false);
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
    await grants.answer(who(GOOGLE), seen(), true, false);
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
    await grants.answer(who(GOOGLE), seen(), true, false);
    should(await grants.revoke('f1', 'work')).equal(1);
    should(ledger.covers('f1', 'work', GITHUB, state.now)).be.false();
  });

  it('should close the card on a no, grant nothing and raise a fresh card next time', async () => {
    const { grants, ledger, state, closed } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE)));
    should((await grants.answer(who(GOOGLE), seen(), false, false)).kind).equal('declined');
    should(closed).eql([{ id: first.ask, reason: 'dismissed' }]);
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should(asked(await grants.need('f1', chain('work', GOOGLE))).ask).not.equal(first.ask);
    should((await grants.answer(who(VERCEL), seen(), true, false)).kind).equal('no-card');
  });
});

describe('a yes is bound to the card the owner saw', () => {
  it('should grant NOTHING for a yes on a card that was merged since, and keep the card open', async () => {
    const { grants, ledger, state, open } = world();
    const old = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const merged = asked(await grants.need('f1', chain('work', GOOGLE, VERCEL)));
    should(merged.ask).equal(old.ask);
    const stale = await grants.answer(who(GOOGLE), { ask: old.ask, covers: old.covers }, true, false);
    should(stale).eql({ kind: 'changed', ask: merged.ask, covers: merged.covers });
    for (const id of [GOOGLE, GITHUB, VERCEL]) should(ledger.covers('f1', 'work', id, state.now)).be.false();
    should(open()).have.length(1);
    should((await grants.answer(who(GOOGLE), { ask: merged.ask, covers: merged.covers }, true, false)).kind).equal(
      'granted',
    );
    should(ledger.covers('f1', 'work', VERCEL, state.now)).be.true();
  });

  it('should not apply an episode-1 yes to episode 2', async () => {
    const { grants, ledger, state, open } = world();
    const one = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should((await grants.answer(who(GOOGLE), { ask: one.ask, covers: one.covers }, false, false)).kind).equal(
      'declined',
    );
    const two = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(two.ask).not.equal(one.ask);
    const late = await grants.answer(who(GOOGLE), { ask: one.ask, covers: one.covers }, true, false);
    should(late).eql({ kind: 'changed', ask: two.ask, covers: two.covers });
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should(open()).have.length(1);
  });

  it('should merge two concurrent needs on one root into the union', async () => {
    const { grants, open } = world();
    const [a, b] = await Promise.all([
      grants.need('f1', chain('work', GOOGLE, GITHUB)),
      grants.need('f1', chain('work', GOOGLE, FIGMA)),
    ]);
    should(asked(a).ask).equal(asked(b).ask);
    should(asked(b).covers).eql([GOOGLE, GITHUB, FIGMA]);
    should(open()).have.length(1);
    const text = JSON.stringify(open()[0]?.full);
    for (const place of ['github.example', 'figma.example']) should(text).containEql(place);
  });

  it('should never grant on a card Asks closed some other way, and ask afresh next time', async () => {
    const { grants, ledger, state, store, open } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await store.view('accounts').close(first.ask as never, { reason: 'dismissed' }, { requestId: 'owner-closed' });
    should(await grants.answer(who(GOOGLE), { ask: first.ask, covers: first.covers }, true, false)).eql({
      kind: 'no-card',
    });
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    const again = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(again.ask).not.equal(first.ask);
    should(open()).have.length(1);
  });

  it('should not reuse a closed card on a repeat need, even with the same words', async () => {
    const { grants, store } = world();
    const first = asked(await grants.need('f1', chain('work', GOOGLE)));
    await store.view('accounts').close(first.ask as never, { reason: 'dismissed' }, { requestId: 'owner-closed' });
    const again = asked(await grants.need('f1', chain('work', GOOGLE)));
    should(again.ask).not.equal(first.ask);
  });

  it('should close a card left open from before a restart as source-gone, and only grant cards', async () => {
    const old = world();
    asked(await old.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    // A restart: a fresh service over the same Asks store, with no memory of the card.
    const view = old.store.view('accounts');
    const adapter = new JustInTimeGrantAsksAdapter(
      new SignInApprovalAsks({
        raise: view.raise.bind(view),
        find: view.find.bind(view),
        close: view.close.bind(view),
      }),
      view,
    );
    const restarted = new JustInTimeGrants({
      ledger: new JustInTimeLedger(),
      asks: adapter,
      strength: () => 'app',
      nowMs: () => old.state.now,
    });
    await restarted.closeOrphans();
    should(old.open()).have.length(0);
    should([...old.store.asks.values()].map(ask => (ask.full as { closeReason?: string }).closeReason)).eql([
      'source-gone',
    ]);
  });

  it('should close a yes with words that say it was answered', async () => {
    const { grants, notes } = world();
    asked(await grants.need('f1', chain('work', GOOGLE)));
    await grants.answer(who(GOOGLE), seen(), true, false);
    should(notes).eql(['Answered: you said yes.']);
  });
});

describe('an answer is serialised and confirmed', () => {
  it('should grant nothing when the card was dismissed between the open check and the close', async () => {
    const w = world();
    const { grants, ledger, state, open } = w;
    const card = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    // The owner dismisses the card while the answer waits on Asks: the close that follows is a no-op.
    const view = w.view;
    const real = view.close.bind(view);
    view.close = async (ref, input, meta) => {
      if (input.reason === 'withdrawn') await real(ref, { reason: 'dismissed' }, { requestId: 'owner-closed' });
      await real(ref, input, meta);
    };
    should((await grants.answer(who(GOOGLE), { ask: card.ask, covers: card.covers }, true, false)).kind).equal(
      'no-card',
    );
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should(open()).have.length(0);
  });

  it('should run an answer after a concurrent need, so the yes sees the re-worded card and is refused as changed', async () => {
    const { grants, ledger, state, open } = world();
    const old = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const [merged, answer] = await Promise.all([
      grants.need('f1', chain('work', GOOGLE, FIGMA)),
      grants.answer(who(GOOGLE), { ask: old.ask, covers: old.covers }, true, false),
    ]);
    should(answer.kind).equal('changed');
    should(asked(merged).covers).eql([GOOGLE, GITHUB, FIGMA]);
    for (const id of [GOOGLE, GITHUB, FIGMA]) should(ledger.covers('f1', 'work', id, state.now)).be.false();
    should(open()).have.length(1);
  });

  const slowClose = (world_: ReturnType<typeof world>) => {
    const view = world_.view;
    const real = view.close.bind(view);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inClose = new Promise<void>(resolve => {
      entered = resolve;
    });
    view.close = async (ref, input, meta) => {
      if (input.reason === 'withdrawn' && input.note?.startsWith('Answered')) {
        entered();
        await gate;
      }
      await real(ref, input, meta);
    };
    return { release, inClose };
  };

  it('should grant nothing when the ferret stops while the yes is closing the card', async () => {
    const w = world();
    const card = asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const slow = slowClose(w);
    const pending = w.grants.answer(who(GOOGLE), { ask: card.ask, covers: card.covers }, true, false);
    await slow.inClose;
    const ended = w.grants.ferretEnded('f1');
    slow.release();
    should((await pending).kind).equal('no-card');
    await ended;
    should(w.ledger.covers('f1', 'work', GOOGLE, w.state.now)).be.false();
    should(w.ledger.list(w.state.now)).have.length(0);
  });

  it('should grant nothing when the owner revokes while the yes is closing the card', async () => {
    const w = world();
    const card = asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const slow = slowClose(w);
    const pending = w.grants.answer(who(GOOGLE), { ask: card.ask, covers: card.covers }, true, false);
    await slow.inClose;
    const revoked = w.grants.revoke('f1', 'work');
    slow.release();
    should((await pending).kind).equal('no-card');
    await revoked;
    should(w.ledger.covers('f1', 'work', GITHUB, w.state.now)).be.false();
  });
});

describe('a second yes on the same root', () => {
  it('should keep the earlier sign-ins at their ORIGINAL expiry and give only the new ones the new expiry', async () => {
    const { grants, ledger, state } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), seen(), true, false);
    const firstAt = state.now;
    state.now += 3_600_000;
    asked(await grants.need('f1', chain('work', GOOGLE, FIGMA)));
    const second = await grants.answer(who(GOOGLE), seen(), true, false);
    should(second.kind).equal('granted');
    // Only FIGMA is newly approved: it expires 8 h after the second yes.
    if (second.kind !== 'granted') throw new Error('expected a grant');
    should(second.grant.covers).eql([FIGMA]);
    state.now = firstAt + GRANT_CAP_MS - 1;
    for (const id of [GOOGLE, GITHUB, FIGMA]) should(ledger.covers('f1', 'work', id, state.now)).be.true();
    state.now = firstAt + GRANT_CAP_MS;
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should(ledger.covers('f1', 'work', GITHUB, state.now)).be.false();
    should(ledger.covers('f1', 'work', FIGMA, state.now)).be.true();
    state.now = firstAt + 3_600_000 + GRANT_CAP_MS;
    should(ledger.covers('f1', 'work', FIGMA, state.now)).be.false();
  });

  it('should not ask again for the earlier sign-ins while they stand', async () => {
    const { grants, state } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await grants.answer(who(GOOGLE), seen(), true, false);
    state.now += 1_000;
    const sibling = asked(await grants.need('f1', chain('work', GOOGLE, FIGMA)));
    should(sibling.covers).eql([FIGMA]);
    await grants.answer(who(GOOGLE), seen(), true, false);
    should(await grants.need('f1', chain('work', GOOGLE, GITHUB))).eql({ kind: 'clear', because: 'granted' });
  });
});

describe('the strength of a yes', () => {
  it('should take a passkey proof at `passkey` strength and leave the card open without one', async () => {
    const { grants, ledger, state, open } = world('passkey');
    asked(await grants.need('f1', chain('work', GOOGLE)));
    should((await grants.answer(who(GOOGLE), seen(), true, false)).kind).equal('passkey-needed');
    should(open()).have.length(1);
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should((await grants.answer(who(GOOGLE), seen(), true, true)).kind).equal('granted');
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
    should((await grants.answer(who(GOOGLE), seen(), true, false)).kind).equal('granted');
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
