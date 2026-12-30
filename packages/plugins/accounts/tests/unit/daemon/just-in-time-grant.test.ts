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
import type { AccountSwitch } from '../../../contract/index.ts';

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

/** The Asks store of the world being tested, so a card can be read at the revision the owner saw. */
let current: StubAsksV2Store;

function world(strength: SignInApprovalStrength = 'app') {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const closed: { id: string; reason: string }[] = [];
  const notes: string[] = [];
  const asks = new SignInApprovalAsks({
    // Late-bound, so a test can slow or fail one of the view's calls after the world is built.
    raise: (...args) => view.raise(...args),
    find: (...args) => view.find(...args),
    show: (...args) => view.show(...args),
    close: async (...args) => {
      closed.push({ id: args[0], reason: args[1].reason });
      notes.push(args[1].note ?? '');
      await view.close(...args);
    },
  });
  const closeIfRevision = view.closeIfRevision.bind(view);
  view.closeIfRevision = async (ref, revision, input, meta) => {
    closed.push({ id: ref, reason: input.reason });
    notes.push(input.note ?? '');
    return await closeIfRevision(ref, revision, input, meta);
  };
  const state = { now: 1_000_000, strength, switches: {} as Record<string, AccountSwitch> };
  const ledger = new JustInTimeLedger();
  const grants = new JustInTimeGrants({
    ledger,
    asks: new JustInTimeGrantAsksAdapter(asks, view),
    strength: () => state.strength,
    // Async, as the real one is: an archived account reads Never from the store (W3-1).
    switchOf: async account => state.switches[account] ?? 'ask-first',
    nowMs: () => state.now,
  });
  current = store;
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { store, view, grants, ledger, state, closed, notes, open };
}

const who = (root: string, ferret = 'f1', profile = 'work') => ({ ferret, profile, root });
/** The card the owner last saw: what a test's yes answers (a stale view is built by hand). */
let lastSeen: { ask: string; revision: number; covers: readonly string[] } = { ask: '', revision: 0, covers: [] };
const seen = () => lastSeen;
const asked = (verdict: { kind: string }) => {
  if (verdict.kind !== 'asked') throw new Error(`expected a card, got ${verdict.kind}`);
  const raised = verdict as { kind: 'asked'; ask: string; covers: readonly string[] };
  const card = { ...raised, revision: current.asks.get(raised.ask as never)?.full.version as number };
  lastSeen = { ask: card.ask, revision: card.revision, covers: card.covers };
  return card;
};
/** What the owner saw of a card: its ask, the revision they read and the sign-ins it listed. */
const saw = (card: { ask: string; revision: number; covers: readonly string[] }) => ({
  ask: card.ask,
  revision: card.revision,
  covers: card.covers,
});
/** The owner edits the card's words in the agenda: the ask stays open and its revision moves. */
const edit = (store: StubAsksV2Store, ask: string): void => {
  const held = store.asks.get(ask as never);
  if (held === undefined) throw new Error('no such ask');
  store.asks.set(ask as never, { ...held, full: { ...held.full, version: held.full.version + 1 } });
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
      raiseKey: `accounts.sign-in-grant:f1:work:${GOOGLE}:0`,
      raisedBy: 'daemon',
      from: 'f1',
    });
    should(signInApprovalRefOfKey(held?.full.raiseKey)).match({
      kind: 'sign-in-grant',
      ferret: 'f1',
      profile: 'work',
      root: GOOGLE,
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
    should(closed).eql([{ id: first.ask, reason: 'refused' }]);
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
    const stale = await grants.answer(who(GOOGLE), saw(old), true, false);
    should(stale).eql({ kind: 'changed', ask: merged.ask, covers: merged.covers });
    for (const id of [GOOGLE, GITHUB, VERCEL]) should(ledger.covers('f1', 'work', id, state.now)).be.false();
    should(open()).have.length(1);
    should((await grants.answer(who(GOOGLE), saw(merged), true, false)).kind).equal('granted');
    should(ledger.covers('f1', 'work', VERCEL, state.now)).be.true();
  });

  it('should not apply an episode-1 yes to episode 2', async () => {
    const { grants, ledger, state, open } = world();
    const one = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should((await grants.answer(who(GOOGLE), saw(one), false, false)).kind).equal('declined');
    const two = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(two.ask).not.equal(one.ask);
    const late = await grants.answer(who(GOOGLE), saw(one), true, false);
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
    should(await grants.answer(who(GOOGLE), saw(first), true, false)).eql({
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
        show: view.show.bind(view),
        close: view.close.bind(view),
      }),
      view,
    );
    const restarted = new JustInTimeGrants({
      ledger: new JustInTimeLedger(),
      asks: adapter,
      strength: () => 'app',
      switchOf: () => 'ask-first',
      nowMs: () => old.state.now,
    });
    await restarted.closeOrphans();
    should(old.open()).have.length(0);
    should([...old.store.asks.values()].map(ask => (ask.full as { closeReason?: string }).closeReason)).eql([
      'source-gone',
    ]);
  });

  it.each([
    [true, 'Answered: you said yes.', 'approved'],
    [false, 'Answered: you said no.', 'refused'],
  ] as const)(
    'should close as the answer it got (%s), in words and as the reason other places read',
    async (yes, note, reason) => {
      const { grants, notes, store } = world();
      asked(await grants.need('f1', chain('work', GOOGLE)));
      await grants.answer(who(GOOGLE), seen(), yes, false);
      should(notes).eql([note]);
      should([...store.asks.values()].map(ask => (ask.full as { closeReason?: string }).closeReason)).eql([reason]);
    },
  );
});

describe('an answer is serialised and confirmed', () => {
  it('should grant nothing when the card was dismissed between the open check and the close', async () => {
    const w = world();
    const { grants, ledger, state, open } = w;
    const card = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    // The owner dismisses the card while the answer waits on Asks: the close that follows is a no-op.
    const view = w.view;
    const real = view.closeIfRevision.bind(view);
    view.closeIfRevision = async (ref, revision, input, meta) => {
      await view.close(ref, { reason: 'dismissed' }, { requestId: 'owner-closed' });
      return await real(ref, revision, input, meta);
    };
    should((await grants.answer(who(GOOGLE), saw(card), true, false)).kind).equal('no-card');
    should(ledger.covers('f1', 'work', GOOGLE, state.now)).be.false();
    should(open()).have.length(0);
  });

  it('should run an answer after a concurrent need, so the yes sees the re-worded card and is refused as changed', async () => {
    const { grants, ledger, state, open } = world();
    const old = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const [merged, answer] = await Promise.all([
      grants.need('f1', chain('work', GOOGLE, FIGMA)),
      grants.answer(who(GOOGLE), saw(old), true, false),
    ]);
    should(answer.kind).equal('changed');
    should(asked(merged).covers).eql([GOOGLE, GITHUB, FIGMA]);
    for (const id of [GOOGLE, GITHUB, FIGMA]) should(ledger.covers('f1', 'work', id, state.now)).be.false();
    should(open()).have.length(1);
  });

  const slowClose = (world_: ReturnType<typeof world>) => {
    const view = world_.view;
    const real = view.closeIfRevision.bind(view);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inClose = new Promise<void>(resolve => {
      entered = resolve;
    });
    view.closeIfRevision = async (ref, revision, input, meta) => {
      entered();
      await gate;
      return await real(ref, revision, input, meta);
    };
    return { release, inClose };
  };

  it('should grant nothing when the ferret stops while the yes is closing the card', async () => {
    const w = world();
    const card = asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const slow = slowClose(w);
    const pending = w.grants.answer(who(GOOGLE), saw(card), true, false);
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
    const pending = w.grants.answer(who(GOOGLE), saw(card), true, false);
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

describe('an answer consumes exactly the revision the owner saw', () => {
  it('should grant nothing and keep the card open when the owner edits it in the agenda between seeing and yes', async () => {
    const { grants, ledger, state, store, open } = world();
    const card = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    edit(store, card.ask);
    const answer = await grants.answer(who(GOOGLE), saw(card), true, false);
    should(answer).eql({ kind: 'changed', ask: card.ask, covers: card.covers });
    for (const id of [GOOGLE, GITHUB]) should(ledger.covers('f1', 'work', id, state.now)).be.false();
    should(open()).have.length(1);
    // Reading the card again (its new revision) and saying yes is what grants.
    const again = { ...card, revision: card.revision + 1 };
    should((await grants.answer(who(GOOGLE), saw(again), true, false)).kind).equal('granted');
    should(open()).have.length(0);
  });

  it('should grant nothing when the edit lands after the answer read the card but before Asks closes it', async () => {
    const w = world();
    const card = asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const real = w.view.closeIfRevision.bind(w.view);
    w.view.closeIfRevision = async (ref, revision, input, meta) => {
      edit(w.store, card.ask);
      return await real(ref, revision, input, meta);
    };
    should((await w.grants.answer(who(GOOGLE), saw(card), true, false)).kind).equal('changed');
    should(w.ledger.covers('f1', 'work', GOOGLE, w.state.now)).be.false();
    should(w.open()).have.length(1);
  });

  it('should not read a refusal from Asks as a grant', async () => {
    const w = world();
    const card = asked(await w.grants.need('f1', chain('work', GOOGLE)));
    w.view.closeIfRevision = () => Promise.reject(new Error('asks is down'));
    should((await w.grants.answer(who(GOOGLE), saw(card), true, false)).kind).equal('changed');
    should(w.ledger.covers('f1', 'work', GOOGLE, w.state.now)).be.false();
  });
});

describe('a stop or a revoke wins over everything that began before it', () => {
  /** A close that waits for the test to let it through, for the reason it names. */
  const holdClose = (w: ReturnType<typeof world>, reason: string) => {
    const real = w.view.close.bind(w.view);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inClose = new Promise<void>(resolve => {
      entered = resolve;
    });
    let held = false;
    w.view.close = async (ref, input, meta) => {
      if (input.reason === reason && !held) {
        held = true;
        entered();
        await gate;
      }
      await real(ref, input, meta);
    };
    return { release, inClose };
  };

  it('should grant nothing on a second root while the stop is still closing the first', async () => {
    const w = world();
    const one = asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const two = asked(await w.grants.need('f1', chain('work', FIGMA, VERCEL)));
    const hold = holdClose(w, 'source-gone');
    const ended = w.grants.ferretEnded('f1');
    await hold.inClose;
    // The first close is pending; the owner answers the second root now, and one answer was already waiting before the stop.
    should((await w.grants.answer(who(FIGMA), saw(two), true, false)).kind).equal('no-card');
    should((await w.grants.answer(who(GOOGLE), saw(one), true, false)).kind).equal('no-card');
    hold.release();
    await ended;
    should(w.ledger.list(w.state.now)).have.length(0);
    should(w.open()).have.length(0);
  });

  it('should grant nothing on a second root while a profile revoke is still closing the first', async () => {
    const w = world();
    asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const two = asked(await w.grants.need('f1', chain('work', FIGMA, VERCEL)));
    const hold = holdClose(w, 'withdrawn');
    const revoked = w.grants.revoke('f1', 'work');
    await hold.inClose;
    should((await w.grants.answer(who(FIGMA), saw(two), true, false)).kind).equal('no-card');
    hold.release();
    await revoked;
    should(w.ledger.list(w.state.now)).have.length(0);
    should(w.open()).have.length(0);
  });

  it('should raise a NEW ask for a repeat need while a revoke is still closing the old one, and grant nothing on the pre-revoke yes', async () => {
    const w = world();
    asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    const old = asked(await w.grants.need('f1', chain('work', FIGMA, VERCEL)));
    const hold = holdClose(w, 'withdrawn');
    const revoked = w.grants.revoke('f1', 'work');
    await hold.inClose;
    // The second root's old record is still open in Asks; the same need again (same words) must not be handed it back.
    const again = asked(await w.grants.need('f1', chain('work', FIGMA, VERCEL)));
    should(again.ask).not.equal(old.ask);
    // The delayed pre-revoke yes, on the old view, grants nothing.
    should((await w.grants.answer(who(FIGMA), saw(old), true, false)).kind).not.equal('granted');
    should(w.ledger.list(w.state.now)).have.length(0);
    hold.release();
    await revoked;
    should(w.ledger.list(w.state.now)).have.length(0);
    // The fresh ask is the one that stands, and a yes on it grants.
    should((await w.grants.answer(who(FIGMA), saw(again), true, false)).kind).equal('granted');
  });

  it('should publish nothing, and close the record, when Asks hands back a voided ask', async () => {
    const w = world();
    const old = asked(await w.grants.need('f1', chain('work', GOOGLE, GITHUB)));
    await w.grants.revoke('f1', 'work');
    // A buggy Asks that answers every raise with the voided record.
    w.view.raise = async () => old.ask as never;
    const verdict = await w.grants.need('f1', chain('work', GOOGLE, GITHUB));
    should(verdict.kind).equal('unavailable');
    should((await w.grants.answer(who(GOOGLE), saw(old), true, false)).kind).equal('no-card');
    should(w.ledger.list(w.state.now)).have.length(0);
  });

  it('should leave a card on another profile alone when one profile is revoked', async () => {
    const w = world();
    const other = asked(await w.grants.need('f1', chain('play', GOOGLE, GITHUB)));
    await w.grants.revoke('f1', 'work');
    should((await w.grants.answer(who(GOOGLE, 'f1', 'play'), saw(other), true, false)).kind).equal('granted');
  });

  it('should publish no answerable card when a raise is in flight across a stop', async () => {
    const w = world();
    const real = w.view.raise.bind(w.view);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inRaise = new Promise<void>(resolve => {
      entered = resolve;
    });
    w.view.raise = async (input, meta) => {
      const ref = await real(input, meta);
      entered();
      await gate;
      return ref;
    };
    const pending = w.grants.need('f1', chain('work', GOOGLE, GITHUB));
    await inRaise;
    const ended = w.grants.ferretEnded('f1');
    release();
    should((await pending).kind).equal('unavailable');
    await ended;
    should(w.open()).have.length(0);
    const only = [...w.store.asks.values()][0]?.full as { id: string; closeReason?: string };
    should(only.closeReason).equal('source-gone');
    // A yes for the card it raised can never grant.
    const ask = only.id;
    should(
      (await w.grants.answer(who(GOOGLE), { ask, revision: 1, covers: [GOOGLE, GITHUB] }, true, false)).kind,
    ).equal('no-card');
    should(w.ledger.list(w.state.now)).have.length(0);
  });

  it('should publish no card for a need that was called before a stop but only ran after it', async () => {
    const w = world();
    asked(await w.grants.need('f1', chain('work', GOOGLE)));
    const slow = slowOpenCheck(w);
    const queued = w.grants.need('f1', chain('work', GOOGLE, GITHUB));
    await slow.entered;
    const ended = w.grants.ferretEnded('f1');
    slow.release();
    should((await queued).kind).equal('unavailable');
    await ended;
    should(w.open()).have.length(0);
  });
});

/** Chain account ids are `ACC_<last two hex digits of the sign-in id>`: google 01, github 02, figma 03. */
const ACCOUNT = { google: 'ACC_01', github: 'ACC_02', figma: 'ACC_03' } as const;

describe('the account switch in the just-in-time matcher (W1-10)', () => {
  it('should ask nothing for an account set to Use automatically, and say it cleared by that', async () => {
    const { grants, open, state } = world();
    state.switches[ACCOUNT.google] = 'auto';
    state.switches[ACCOUNT.github] = 'auto';
    should(await grants.need('f1', chain('work', GOOGLE, GITHUB))).eql({ kind: 'clear', because: 'automatic' });
    should(open()).have.length(0);
  });

  it('should still ask for the accounts that are not automatic, and list only those on the card', async () => {
    const { grants, state } = world();
    state.switches[ACCOUNT.google] = 'auto';
    const card = asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(card.covers).eql([GITHUB]);
  });

  it('should ask as it always did for an account set to Ask first', async () => {
    const { grants, open } = world();
    asked(await grants.need('f1', chain('work', GOOGLE, GITHUB)));
    should(open()).have.length(1);
  });

  it('should refuse the whole chain, raising no card, when ANY account on it is set to Never', async () => {
    const { grants, open, state } = world();
    state.switches[ACCOUNT.github] = 'never';
    const verdict = await grants.need('f1', chain('work', GOOGLE, GITHUB));
    should(verdict.kind).equal('refused');
    should((verdict as { message: string }).message).containEql('github.example');
    should((verdict as { message: string }).message).not.containEql('ACC_02');
    should(open()).have.length(0);
  });

  it('should refuse Never even when the strength is off, and even when an earlier grant covered the chain', async () => {
    const { grants, state } = world('off');
    state.switches[ACCOUNT.google] = 'never';
    should((await grants.need('f1', chain('work', GOOGLE))).kind).equal('refused');
    state.strength = 'app';
    const first = asked(await grants.need('f1', chain('work', FIGMA)));
    await grants.answer(who(FIGMA), saw(first), true, false);
    should(await grants.need('f1', chain('work', FIGMA))).eql({ kind: 'clear', because: 'granted' });
    state.switches[ACCOUNT.figma] = 'never';
    should((await grants.need('f1', chain('work', FIGMA))).kind).equal('refused');
  });

  it('should take effect at once when the owner changes the switch', async () => {
    const { grants, open, state } = world();
    state.switches[ACCOUNT.google] = 'auto';
    should((await grants.need('f1', chain('work', GOOGLE))).kind).equal('clear');
    state.switches[ACCOUNT.google] = 'ask-first';
    asked(await grants.need('f1', chain('work', GOOGLE)));
    should(open()).have.length(1);
  });
});

/** Holds the card's open check (the first thing a need does with a standing card) until released. */
function slowOpenCheck(w: ReturnType<typeof world>) {
  const real = w.view.show.bind(w.view);
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let enter: () => void = () => undefined;
  const entered = new Promise<void>(resolve => {
    enter = resolve;
  });
  let once = false;
  w.view.show = async ref => {
    if (!once) {
      once = true;
      enter();
      await gate;
    }
    return await real(ref);
  };
  return { release, entered };
}

it('binds a registry yes and its lease to the exact host shown, never another destination on the same sign-in', async () => {
  const w = world();
  const first = { ...chain('registry', GOOGLE), registry: 'registry.first.example' };
  const second = { ...first, registry: 'registry.second.example' };
  const card = asked(await w.grants.need('f1', first));
  const raised = w.open()[0]?.full;
  should(JSON.stringify(raised)).containEql(first.registry);
  should(JSON.stringify(raised)).not.containEql(second.registry);
  should((await w.grants.need('f1', second)).kind).equal('unavailable');
  const answer = await w.grants.answer(who(GOOGLE, 'f1', 'registry'), card, true, false);
  should(answer.kind).equal('granted');
  should(w.ledger.list(w.state.now)[0]?.registry).equal(first.registry);
  should(w.grants.lease('f1', first)()).equal(true);
  should(w.grants.lease('f1', second)()).equal(false);
  should(w.grants.lease('f1', chain('registry', GOOGLE))()).equal(false);
  const other = await w.grants.need('f1', second);
  should(other.kind).equal('asked');
  should(w.grants.lease('f1', second)()).equal(false);
});

describe('whether the owner answers a sign-in with one press (askedFirst)', () => {
  const ACCOUNT = 'ACC_01';

  it('should say yes for an Ask first account at the app strength with no grant covering it', async () => {
    const w = world('app');

    should(await w.grants.askedFirst('f1', 'work', GOOGLE, ACCOUNT)).equal(true);
  });

  const no: ReadonlyArray<readonly [string, SignInApprovalStrength, AccountSwitch]> = [
    ['an account that is Never for ferrets', 'app', 'never'],
    ['an account that is Use automatically', 'app', 'auto'],
    ['the passkey strength', 'passkey', 'ask-first'],
    ['the strength turned off', 'off', 'ask-first'],
  ];
  for (const [name, strength, setting] of no)
    it(`should say no for ${name}`, async () => {
      const w = world(strength);
      w.state.switches[ACCOUNT] = setting;

      should(await w.grants.askedFirst('f1', 'work', GOOGLE, ACCOUNT)).equal(false);
    });

  it('should say no while a live grant of THIS ferret in THIS profile covers the sign-in, and yes for another ferret, another profile or after it ends', async () => {
    const w = world('app');
    const card = asked(await w.grants.need('f1', chain('work', GOOGLE)));
    await w.grants.answer(who(GOOGLE, 'f1', 'work'), card, true, false);

    should(await w.grants.askedFirst('f1', 'work', GOOGLE, ACCOUNT)).equal(false);
    should(await w.grants.askedFirst('f2', 'work', GOOGLE, ACCOUNT)).equal(true);
    should(await w.grants.askedFirst('f1', 'home', GOOGLE, ACCOUNT)).equal(true);
    w.state.now += GRANT_CAP_MS + 1;
    should(await w.grants.askedFirst('f1', 'work', GOOGLE, ACCOUNT)).equal(true);
  });
});
