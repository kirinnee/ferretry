import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import should from 'should';
import {
  type SignInChain,
  SignInChainSchema,
  SignInGrantListSchema,
  type SignInTreeNode,
} from '../../../../contract/routes/index.ts';
import type { SignInApprovalStrength } from '../../../../contract/sign-in-strength.ts';
import { JustInTimeLedger } from '../../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../../daemon/lib/just-in-time/service.ts';
import { signInGrantRoutes } from '../../../../daemon/lib/runtime/mounts/sign-in-grants.ts';
import { JustInTimeGrantAsksAdapter, SignInApprovalAsks } from '../../../../daemon/lib/sign-in-approval/asks.ts';
import { allowedDevice, driverOf, machine } from './driver.ts';

/**
 * THE JUST-IN-TIME GRANT'S OWNER ROUTES (W1-9): the cards the Requests modal reads (chain root first, the revision to
 * answer) and the yes or no to one. A yes binds the revision and the sign-ins the card showed, and at strength
 * `passkey` it claims one fresh `approve-sign-in-grant` proof, spent only for the card the owner really saw.
 */

const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const GOOGLE = SI(1);
const GITHUB = SI(2);
const SITE: Readonly<Record<string, string>> = { [GOOGLE]: 'google.example', [GITHUB]: 'github.example' };

function chain(...ids: string[]): SignInChain {
  const nodes = ids.map((id, index) => ({
    signIn: id,
    account: { id: `ACC_${id.slice(-2)}`, label: id === GOOGLE ? 'Google' : 'GitHub' },
    place: { kind: 'site', domains: [SITE[id] as string], match: [SITE[id] as string] },
    ...(index === 0 ? {} : { parent: ids[index - 1] as string }),
    signedIn: false,
  })) as SignInTreeNode[];
  return SignInChainSchema.parse({ profile: 'work', root: ids[0], target: ids.at(-1), nodes, needs: ids });
}

function world(strength: SignInApprovalStrength = 'app') {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const asks = new SignInApprovalAsks({
    raise: (...args) => view.raise(...args),
    find: (...args) => view.find(...args),
    show: (...args) => view.show(...args),
    close: (...args) => view.close(...args),
  });
  const state = { now: 1_000_000, strength };
  const grants = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(asks, view),
    strength: () => state.strength,
    nowMs: () => state.now,
    switchOf: () => 'ask-first',
  });
  const call = driverOf(signInGrantRoutes(grants, () => state.strength));
  return { store, grants, state, call };
}

/** The card the modal would draw, read through the route. */
async function read(call: ReturnType<typeof world>['call']) {
  const listed = await call('GET', '/v1/sign-in-grants');
  should(listed.status).equal(200);
  return SignInGrantListSchema.parse(listed.body).cards;
}

const yes = (card: Awaited<ReturnType<typeof read>>[number], answer = true) => ({
  params: { ask: card.ask },
  body: {
    ferret: card.ferret,
    profile: card.profile,
    root: card.root,
    ask: card.ask,
    revision: card.revision,
    covers: card.steps.map(step => step.signIn),
    yes: answer,
  },
});

describe('the just-in-time grant routes', () => {
  it('should list the card with the chain root first and the revision the owner will answer', async () => {
    const { grants, call, store } = world();
    await grants.need('f1', chain(GOOGLE, GITHUB));
    const [card, ...rest] = await read(call);
    should(rest).have.length(0);
    should(card?.steps.map(step => step.account.label)).eql(['Google', 'GitHub']);
    should(card?.steps.map(step => step.signIn)).eql([GOOGLE, GITHUB]);
    should(card).match({ ferret: 'f1', profile: 'work', root: GOOGLE, strength: 'app', forms: [] });
    should(card?.revision).equal(store.asks.get(card?.ask as never)?.full.version);
  });

  it('should list nothing before any ferret asks', async () => {
    const { call } = world();
    should(await read(call)).have.length(0);
  });

  it('should show the strength the machine asks for', async () => {
    const { grants, call } = world('passkey');
    await grants.need('f1', chain(GOOGLE));
    should((await read(call))[0]?.strength).equal('passkey');
  });

  it('should grant on a plain yes bound to the revision and sign-ins the card showed', async () => {
    const { grants, call, state } = world();
    await grants.need('f1', chain(GOOGLE, GITHUB));
    const [card] = await read(call);
    const answer = await call('POST', '/v1/sign-in-grants/:ask/answer', yes(card as never));
    should(answer.body).match({ kind: 'granted', expiresAt: new Date(state.now + 8 * 3_600_000).toISOString() });
    should(await read(call)).have.length(0);
  });

  it('should answer no-card, and grant nothing more, to a yes for a card that was already answered', async () => {
    const { grants, call } = world();
    await grants.need('f1', chain(GOOGLE));
    const [card] = await read(call);
    should((await call('POST', '/v1/sign-in-grants/:ask/answer', yes(card as never))).body).match({ kind: 'granted' });

    const again = await call('POST', '/v1/sign-in-grants/:ask/answer', yes(card as never));

    should(again.body).eql({ kind: 'no-card' });
    should(await read(call)).have.length(0);
  });

  it('should answer changed, and grant nothing, when the card moved after the owner read it', async () => {
    const { grants, call, store } = world();
    await grants.need('f1', chain(GOOGLE));
    const [card] = await read(call);
    // A second site on the same root is merged into the card: it is re-worded and lists one more sign-in.
    await grants.need('f1', chain(GOOGLE, GITHUB));
    const answer = await call('POST', '/v1/sign-in-grants/:ask/answer', yes(card as never));
    should(answer.body).eql({ kind: 'changed' });
    should(store.asks.get(card?.ask as never)?.full.state).equal('open');
    // The card read again lists both, root first, at a new revision, and that yes grants.
    const [again] = await read(call);
    should(again?.steps.map(step => step.signIn)).eql([GOOGLE, GITHUB]);
    should((await call('POST', '/v1/sign-in-grants/:ask/answer', yes(again as never))).body).match({
      kind: 'granted',
    });
  });

  it('should answer changed when the card was edited in the agenda after it was read', async () => {
    const { grants, call, store } = world();
    await grants.need('f1', chain(GOOGLE));
    const [card] = await read(call);
    const held = store.asks.get(card?.ask as never);
    if (held === undefined) throw new Error('no card');
    store.asks.set(card?.ask as never, { ...held, full: { ...held.full, version: held.full.version + 1 } });
    should((await call('POST', '/v1/sign-in-grants/:ask/answer', yes(card as never))).body).eql({ kind: 'changed' });
  });

  it('should decline on a no and leave nothing granted', async () => {
    const { grants, call } = world();
    await grants.need('f1', chain(GOOGLE));
    const [card] = await read(call);
    should((await call('POST', '/v1/sign-in-grants/:ask/answer', yes(card as never, false))).body).eql({
      kind: 'declined',
    });
    should((await grants.need('f1', chain(GOOGLE))).kind).equal('asked');
  });

  it('should refuse a path that names another request than the body', async () => {
    const { grants, call } = world();
    await grants.need('f1', chain(GOOGLE));
    const [card] = await read(call);
    const request = yes(card as never);
    const answer = await call('POST', '/v1/sign-in-grants/:ask/answer', { ...request, params: { ask: 'A999' } });
    should(answer.status).equal(400);
  });

  it('should refuse a ferret, which may neither read nor answer a card', async () => {
    const { grants, call } = world();
    await grants.need('f1', chain(GOOGLE));
    const [card] = await read(call);
    const standing = ferretStanding('f1' as never);
    should((await call('GET', '/v1/sign-in-grants', { standing })).status).equal(403);
    should((await call('POST', '/v1/sign-in-grants/:ask/answer', { ...yes(card as never), standing })).status).equal(
      403,
    );
    should(await read(call)).have.length(1);
  });

  describe('at strength passkey', () => {
    it('should ask a governed device for the passkey, and grant nothing without it', async () => {
      const { grants, call } = world('passkey');
      await grants.need('f1', chain(GOOGLE));
      const [card] = await read(call);
      const standing = allowedDevice({ claimFreshStepUp: () => false });
      const answer = await call('POST', '/v1/sign-in-grants/:ask/answer', { ...yes(card as never), standing });
      should(answer.status).equal(403);
      should(answer.code).equal(STEP_UP_REQUIRED_CODE);
      should(answer.body).match({ demand: { act: STEP_UP_ACTS.approveSignInGrant } });
      should(await read(call)).have.length(1);
    });

    it('should grant on a fresh proof for the grant act, claimed once', async () => {
      const { grants, call } = world('passkey');
      await grants.need('f1', chain(GOOGLE));
      const [card] = await read(call);
      const claimed: unknown[] = [];
      const standing = allowedDevice({
        claimFreshStepUp: ((act: unknown) => {
          claimed.push(act);
          return true;
        }) as never,
      });
      const answer = await call('POST', '/v1/sign-in-grants/:ask/answer', { ...yes(card as never), standing });
      should(answer.body).match({ kind: 'granted' });
      should(claimed).eql([STEP_UP_ACTS.approveSignInGrant]);
    });

    it('should not spend a proof on a card that changed, or on a no', async () => {
      const { grants, call } = world('passkey');
      await grants.need('f1', chain(GOOGLE));
      const [card] = await read(call);
      const claimed: unknown[] = [];
      const standing = allowedDevice({
        claimFreshStepUp: ((act: unknown) => {
          claimed.push(act);
          return true;
        }) as never,
      });
      await grants.need('f1', chain(GOOGLE, GITHUB));
      should((await call('POST', '/v1/sign-in-grants/:ask/answer', { ...yes(card as never), standing })).body).eql({
        kind: 'changed',
      });
      const [again] = await read(call);
      should(
        (await call('POST', '/v1/sign-in-grants/:ask/answer', { ...yes(again as never, false), standing })).body,
      ).eql({
        kind: 'declined',
      });
      should(claimed).have.length(0);
    });

    it('should take the owner at the machine as the check itself', async () => {
      const { grants, call } = world('passkey');
      await grants.need('f1', chain(GOOGLE));
      const [card] = await read(call);
      const answer = await call('POST', '/v1/sign-in-grants/:ask/answer', {
        ...yes(card as never),
        standing: machine(),
      });
      should(answer.body).match({ kind: 'granted' });
    });
  });
});
