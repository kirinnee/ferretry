import { describe, it } from 'bun:test';
import { type AsksApiV2, type CloseReason, oneOffKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { signInApprovalKey, signInApprovalRefOfKey } from '../../../../contract/index.ts';
import {
  PhoneApprovalAsksAdapter,
  RecipeAsksAdapter,
  SignInApprovalAsks,
  SignInRuleSuggestionAsksAdapter,
  TaskPlanAsksAdapter,
} from '../../../../daemon/lib/sign-in-approval/asks.ts';

/**
 * THE `accounts` ASKS (F640 re-cut, AsksApi v2): every question Accounts puts to the owner is raised by the daemon under
 * one key namespace, names an id only, and approves nothing.
 */

const PLAN = 'a'.repeat(32);
const SUGGESTION = `srg_${'b'.repeat(16)}`;
const SIGN_IN = `si_${'c'.repeat(16)}`;
const PROPOSAL = `rp_${'d'.repeat(16)}`;
const APPROVAL = `pa_${'f'.repeat(24)}`;

/** Accounts' view of one machine's asks, with the closes it made kept for a test to read. */
function world() {
  const store = new StubAsksV2Store();
  const view = withOneOff(store.view('accounts'));
  const closed: { id: string; reason: CloseReason; note: string | undefined }[] = [];
  const asks = {
    raise: view.raise.bind(view),
    find: view.find.bind(view),
    show: view.show.bind(view),
    oneOff: view.oneOff as NonNullable<AsksApiV2['oneOff']>,
    close: async (...args: Parameters<AsksApiV2['close']>) => {
      closed.push({ id: args[0], reason: args[1].reason, note: args[1].note });
      await view.close(...args);
    },
  } satisfies Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close' | 'oneOff'>;
  return { store, asks, closed };
}

const card = {
  ask: 'Approve the sign-ins for this task?',
  context: 'The ferret says: deploy',
  howToResolve: 'Open it',
};
const plan = { planId: PLAN, pastes: false, expiresAt: '2026-11-01T14:00:00.000Z', ...card };
const approvalCard = (approvalId: string) => ({
  approvalId,
  title: 't',
  subject: 'Approve the sign-in on your phone',
  why: 'a sign-in waits',
  context: 'c',
  howToResolve: 'h',
});

describe('the accounts ask keys', () => {
  it('should read back every ref it names and refuse a key that is not a whole one of this plugin’s', () => {
    for (const ref of [
      { kind: 'task-plan', planId: PLAN },
      { kind: 'copy-plan', planId: PLAN },
      { kind: 'rule-suggestion', suggestion: SUGGESTION },
      { kind: 'rule-suspended', rule: `sr_${'e'.repeat(24)}` },
      { kind: 'phone-approval', id: APPROVAL },
      { kind: 'recipe-proposal', signIn: SIGN_IN, proposal: PROPOSAL },
      { kind: 'two-factor-seed', stage: `st_${'a'.repeat(24)}` },
    ] as const)
      should(signInApprovalRefOfKey(signInApprovalKey(ref as never))).eql(ref);
    should(signInApprovalRefOfKey(`accounts.identity-relink:${SIGN_IN}:work:2026-12-09T00:00:00.000Z`)).eql({
      kind: 'identity-relink',
      signIn: SIGN_IN,
      identity: 'work',
    });
    for (const key of [
      undefined,
      'board.gate:A1',
      'accounts.task-plan:nope',
      'accounts.phone-approval:pa_1',
      `accounts.recipe-proposal:${SIGN_IN}`,
      'accounts.account:GITHUB_WORK',
    ])
      should(signInApprovalRefOfKey(key)).be.undefined();
  });
});

describe('the accounts asks', () => {
  it('I206 should be raised by the daemon alone, under its own key namespace, about the ferret', async () => {
    const { store, asks } = world();
    await new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)).raise('s1', plan);
    // the plan's ask, and its one-off request (the stub keeps no topics: the one ask is both of its ids)
    should(store.asks.size).equal(2);
    const [held] = [...store.asks.values()];
    should(held?.raiser).equal('accounts');
    should(held?.full).match({
      raiseKey: `accounts.task-plan:${PLAN}`,
      raisedBy: 'daemon',
      from: 's1',
      about: { kind: 'ferret', ref: 's1' },
      type: 'permission',
      title: card.ask,
    });
  });

  it('I206 should raise one ask per key: the same plan raised again, even reworded, is the first ask', async () => {
    const { store, asks } = world();
    const adapter = new TaskPlanAsksAdapter(new SignInApprovalAsks(asks));
    const first = await adapter.raise('s1', plan);
    const again = await adapter.raise('s1', plan);
    const reworded = await adapter.raise('s1', { ...plan, ask: 'A different sentence?' });
    if (!first.ok || !again.ok || !reworded.ok) throw new Error('not raised');
    should(again.id).equal(first.id);
    should(reworded.id).equal(first.id);
    should(store.asks.size).equal(2);
  });

  it('I140 should raise a recipe proposal naming the sign-in and the proposal only, and close it with its words', async () => {
    const { store, asks, closed } = world();
    const adapter = new RecipeAsksAdapter(new SignInApprovalAsks(asks));
    const raised = await adapter.raise('s1', { sourceRef: PROPOSAL, signIn: SIGN_IN, ...card, subject: card.ask });
    should(raised).match({ ok: true });
    should([...store.asks.values()][0]?.full.raiseKey).equal(`accounts.recipe-proposal:${SIGN_IN}:${PROPOSAL}`);
    should([...store.asks.values()][0]?.full.type).equal('task');
    if (!raised.ok) throw new Error('not raised');
    await adapter.close('s1', raised.id, 'Approved: the recipe was updated.');
    await adapter.close('s1', raised.id, 'Replaced by a newer recipe proposal.');
    should(closed.map(each => each.reason)).eql(['withdrawn', 'superseded']);
    should(closed.map(each => each.note)).eql([
      'Approved: the recipe was updated.',
      'Replaced by a newer recipe proposal.',
    ]);
  });

  it('I140 should refuse to raise a recipe proposal whose ids are not ids, without asking Asks', async () => {
    const { store, asks } = world();
    const raised = await new RecipeAsksAdapter(new SignInApprovalAsks(asks)).raise('s1', {
      sourceRef: 'GITHUB_WORK',
      signIn: SIGN_IN,
      ...card,
      subject: card.ask,
    });
    should(raised).match({ ok: false });
    should(store.asks.size).equal(0);
  });

  it('S131 should raise a rule suggestion as one ask and close it as expired when it lapses', async () => {
    const { store, asks, closed } = world();
    const adapter = new SignInRuleSuggestionAsksAdapter(new SignInApprovalAsks(asks));
    const raised = await adapter.raise('s1', {
      suggestionId: SUGGESTION as never,
      expiresAt: '2026-11-01T14:00:00.000Z',
      ...card,
    });
    should([...store.asks.values()][0]?.full.raiseKey).equal(`accounts.rule-suggestion:${SUGGESTION}`);
    if (!raised.ok) throw new Error('not raised');
    await adapter.close('s1', raised.id, 'The suggestion lapsed.');
    should(closed.map(each => each.reason)).eql(['expired']);
  });

  it('should close a task plan’s ask as expired when its time ran out, and as withdrawn for any other reason', async () => {
    const { asks, closed } = world();
    const adapter = new TaskPlanAsksAdapter(new SignInApprovalAsks(asks));
    const raised = await adapter.raise('s1', plan);
    if (!raised.ok) throw new Error('not raised');

    await adapter.close('s1', raised.id, 'The sign-in plan expired.');
    await adapter.close('s1', raised.id, 'The ferret took the plan back.');

    // the plan's ask and its one-off request close together; a plan already closed closes nothing more
    should(closed.map(each => each.reason)).eql(['expired', 'expired', 'withdrawn']);
  });

  it('should raise an approve-on-phone card as a daemon notice naming the approval id only', async () => {
    const { store, asks } = world();
    const raised = await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard(APPROVAL));

    should(raised).match({ ok: true });
    should(store.asks.size).equal(2);
    should([...store.asks.values()][0]?.full).match({
      raiseKey: `accounts.phone-approval:${APPROVAL}`,
      type: 'notice',
      title: 'Approve the sign-in on your phone',
      why: 'a sign-in waits',
      raisedBy: 'daemon',
      from: 's1',
    });
  });

  it('should refuse to raise an approval card whose id is not an approval id, without asking Asks', async () => {
    const { store, asks } = world();

    const raised = await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard('pa_1'));

    should(raised).eql({ ok: false, message: 'this approval has no id an ask can name' });
    should(store.asks.size).equal(0);
  });

  it('should close an approval card with the reason it was given, and say it in words', async () => {
    const { asks, closed } = world();
    const adapter = new PhoneApprovalAsksAdapter(asks);
    const raised = await adapter.raise('s1', approvalCard(APPROVAL));
    if (!raised.ok) throw new Error('not raised');

    await adapter.close('s1', raised.id, 'source-gone');
    await adapter.close('s1', raised.id, 'answered');

    should(closed.map(each => each.reason)).eql(['source-gone', 'source-gone', 'withdrawn']);
    should(closed.every(each => (each.note ?? '') !== '')).be.true();
  });

  describe('the approval’s own small topic (D19, like a Vault input)', () => {
    const KEY = `accounts.phone-approval:${APPROVAL}`;
    const openAt = async (asks: ReturnType<typeof world>['asks'], key: string) =>
      (await asks.find({ key, state: ['open'], limit: 1 })).rows.length;

    it('should make the approval its own one-off topic and agenda by the same key, once the notice is raised', async () => {
      const { asks } = world();
      const made: unknown[] = [];
      const watching = {
        ...asks,
        oneOff: async (input: Parameters<NonNullable<AsksApiV2['oneOff']>>[0]) => {
          made.push(input);
          return await asks.oneOff(input);
        },
      };

      const raised = await new PhoneApprovalAsksAdapter(watching).raise('s1', approvalCard(APPROVAL));

      should(raised).match({ ok: true });
      should(made).eql([
        {
          key: KEY,
          title: 'Approve the sign-in on your phone',
          premise: 'a sign-in waits',
          context: 'c',
          after: 'Nothing happens until you approve on your phone; Ferretry closes this when the approval ends.',
        },
      ]);
      should(await openAt(asks, oneOffKey(KEY))).equal(1);
    });

    it('should raise the notice even when a topic cannot be made, and make no topic for a refused raise', async () => {
      const { asks, store } = world();
      const failing = { ...asks, oneOff: () => Promise.reject(new Error('no topics')) };
      should(await new PhoneApprovalAsksAdapter(failing).raise('s1', approvalCard(APPROVAL))).match({ ok: true });
      should(await openAt(asks, oneOffKey(KEY))).equal(0);
      const before = store.asks.size;
      should(await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard('pa_1'))).match({ ok: false });
      should(store.asks.size).equal(before);
    });

    it('should close the approval’s own agenda with the notice, with the same reason and words', async () => {
      const { asks, closed } = world();
      const adapter = new PhoneApprovalAsksAdapter(asks);
      const raised = await adapter.raise('s1', approvalCard(APPROVAL));
      if (!raised.ok) throw new Error('not raised');

      await adapter.close('s1', raised.id, 'expired');

      should(closed.map(each => each.reason)).eql(['expired', 'expired']);
      should(closed.every(each => each.note === 'The approval ran out of time.')).be.true();
      should(await openAt(asks, KEY)).equal(0);
      should(await openAt(asks, oneOffKey(KEY))).equal(0);
    });

    it('should end the whole request from either of its ids, whichever half closed first', async () => {
      const { asks } = world();
      const adapter = new PhoneApprovalAsksAdapter(asks);
      // the notice is dismissed on its own: the agenda is still open until the approval ends
      const first = await adapter.raise('s1', approvalCard(APPROVAL));
      if (!first.ok) throw new Error('not raised');
      await asks.close(first.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-notice' });
      should(await openAt(asks, oneOffKey(KEY))).equal(1);
      const agenda = (await asks.find({ key: oneOffKey(KEY), state: ['open'], limit: 1 })).rows[0]?.id as string;
      await adapter.close('s1', agenda, 'withdrawn');
      should(await openAt(asks, oneOffKey(KEY))).equal(0);
      // the agenda is closed on its own: the notice is still open until the approval ends
      const other = `pa_${'1'.repeat(24)}`;
      const second = await adapter.raise('s1', approvalCard(other));
      if (!second.ok) throw new Error('not raised');
      const otherAgenda = (await asks.find({ key: oneOffKey(`accounts.phone-approval:${other}`), state: ['open'] }))
        .rows[0];
      await asks.close(otherAgenda?.id as never, { reason: 'withdrawn' }, { requestId: 'close-agenda' });
      await adapter.close('s1', second.id, 'answered');
      should(await openAt(asks, `accounts.phone-approval:${other}`)).equal(0);
    });

    it('should close nothing more when the build has no topics, or for an id that is no ask', async () => {
      const { asks, closed } = world();
      const { oneOff: _none, ...bare } = asks;
      const adapter = new PhoneApprovalAsksAdapter(bare);
      const raised = await adapter.raise('s1', approvalCard(APPROVAL));
      if (!raised.ok) throw new Error('not raised');
      await adapter.close('s1', raised.id, 'answered');
      should(closed).have.length(1);
      // an id that is no ask id, and an ask Asks does not know: nothing is looked up, nothing thrown
      await adapter.close('s1', 'nonsense', 'answered');
      should(closed).have.length(1);
      await adapter.close('s1', 'A404', 'answered');
      should(closed).have.length(2);
    });
  });

  it('should list the approvals still presented, by their notice or by their agenda, so a restart can close each one', async () => {
    const { store, asks } = world();
    const first = new PhoneApprovalAsksAdapter(asks);
    const KEY = (id: string) => `accounts.phone-approval:${id}`;
    const ids = [APPROVAL, `pa_${'1'.repeat(24)}`, `pa_${'2'.repeat(24)}`, `pa_${'3'.repeat(24)}`];
    const raised = await Promise.all(ids.map((id, at) => first.raise(`s${at}`, approvalCard(id))));
    if (!raised.every(each => each.ok)) throw new Error('not raised');
    const at = async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0]?.id as never;
    // [1]: its notice was dismissed (only the agenda is left); [2]: its agenda closed (only the notice is left); [3]: ended whole
    await asks.close(await at(KEY(ids[1] as string)), { reason: 'dismissed' }, { requestId: 'd1' });
    await asks.close(await at(oneOffKey(KEY(ids[2] as string))), { reason: 'withdrawn' }, { requestId: 'd2' });
    await first.close('s3', (raised[3] as { id: string }).id, 'withdrawn');
    // An open notice of this plugin that is not an approval, and one that is another plugin's, are never listed.
    await new SignInApprovalAsks(asks).raise('s1', {
      key: `accounts.rule-suggestion:${SUGGESTION}`,
      kind: 'notice',
      subject: 'a notice',
      context: 'c',
      howToResolve: 'h',
    });
    await store
      .view('board')
      .raise(
        { kind: 'notice', title: 'another plugin', why: 'w', about: { kind: 'machine' }, raisedBy: 'daemon' },
        { requestId: 'board.raise:1', raiseKey: 'board.gate:9' },
      );

    // the daemon restarted: its adapter is built again, over what is on the machine now
    const adapter = new PhoneApprovalAsksAdapter(asks);
    const open = await adapter.open();

    should(open.map(each => each.ferret).sort()).eql(['', 's0', 's2']);
    // every one is then closed by id, and nothing of any approval is left open under any key
    for (const each of open) await adapter.close(each.ferret, each.id, 'source-gone');
    should(await adapter.open()).eql([]);
    for (const id of ids) {
      should(await asks.find({ key: KEY(id), state: ['open'], limit: 1 }).then(page => page.rows)).eql([]);
      should(await asks.find({ key: oneOffKey(KEY(id)), state: ['open'], limit: 1 }).then(page => page.rows)).eql([]);
    }
  });

  it('should list only the approvals that were open when the daemon started, never one raised since', async () => {
    const { asks } = world();
    await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard(APPROVAL));
    const restarted = new PhoneApprovalAsksAdapter(asks);
    await restarted.raise('s2', approvalCard(`pa_${'1'.repeat(24)}`));

    // the one raised after the adapter was built is the live one: a restart sweep that reads late never sees it
    should((await restarted.open()).map(each => each.ferret)).eql(['s1']);
  });

  it('should list the approvals again with a line drawn at the sweep when it could not be drawn at the start', async () => {
    const { asks } = world();
    await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard(APPROVAL));
    let ready = false;
    const late = new PhoneApprovalAsksAdapter({
      ...asks,
      raise: asks.raise,
      close: asks.close,
      show: asks.show,
      oneOff: asks.oneOff,
      find: async query => {
        if (!ready) throw new Error('asks is starting');
        return await asks.find(query);
      },
    });
    ready = true;
    should((await late.open()).map(each => each.ferret)).eql(['s1']);
  });

  it('should drain every page of a request kind and read each hit for its key', async () => {
    const keys: Record<string, { raiseKey?: string; from?: string }> = {
      A1: { raiseKey: `accounts.phone-approval:${APPROVAL}`, from: 's1' },
      A3: { raiseKey: `accounts.phone-approval:pa_${'2'.repeat(24)}`, from: 's2' },
    };
    const pages = [
      { rows: [{ id: 'A1' }], next: 'p2' },
      { rows: [{ id: 'A3' }], next: null },
      { rows: [], next: null },
    ];
    const seen: (string | undefined)[] = [];
    const adapter = new PhoneApprovalAsksAdapter({
      raise: async () => 'A1' as never,
      close: async () => undefined,
      find: async query => {
        // the line the sweep draws before it lists anything: nothing is on the machine yet raised after it
        if (query.keyPrefix === undefined) return { rows: [{ id: 'A9' }], next: null } as never;
        seen.push(query.cursor);
        return pages[seen.length - 1] as never;
      },
      show: async id => ({ id, ...keys[id] }) as never,
    });

    should(await adapter.open()).eql([
      { ferret: 's1', id: 'A1' },
      { ferret: 's2', id: 'A3' },
    ]);
    should(seen).eql([undefined, 'p2', undefined]);
  });

  it('should refuse to raise an ask whose key is not a key Asks can name, without asking Asks', async () => {
    const { store, asks } = world();

    const raised = await new SignInApprovalAsks(asks).raise('s1', {
      key: 'has spaces and !',
      kind: 'permission',
      subject: 's',
      context: 'c',
      howToResolve: 'h',
    });

    should(raised).eql({ ok: false, message: 'this approval has no id an ask can name' });
    should(store.asks.size).equal(0);
  });

  it('should not close an ask whose id is not an ask id, and should swallow a close Asks refuses', async () => {
    const closed: string[] = [];
    const asks = new SignInApprovalAsks({
      raise: async () => 'A1' as never,
      find: async () => ({ rows: [] }) as never,
      show: async () => undefined,
      close: async ref => {
        closed.push(ref);
        throw new Error('already gone');
      },
    });

    await asks.close('not an ask id!', 'expired');
    await asks.close('A1', 'expired');

    should(closed).eql(['A1']);
  });

  it('should word a non-Error rejection as the ask could not be raised', async () => {
    const asks = new SignInApprovalAsks({
      raise: async () => Promise.reject('boom'),
      find: async () => ({ rows: [] }) as never,
      show: async () => undefined,
      close: async () => undefined,
    });

    const raised = await asks.raise('s1', {
      key: `accounts.task-plan:${PLAN}`,
      kind: 'permission',
      subject: 's',
      context: 'c',
      howToResolve: 'h',
    });

    should(raised).eql({ ok: false, message: 'the ask could not be raised' });
  });

  it('should turn a refused raise into words, never a throw into the service', async () => {
    const refusing = {
      raise: async () => Promise.reject(new Error('Asks is paused')),
      find: async () => ({ rows: [] }) as never,
      show: async () => undefined,
      close: async () => undefined,
    };
    const raised = await new TaskPlanAsksAdapter(new SignInApprovalAsks(refusing)).raise('s1', plan);
    should(raised).eql({ ok: false, message: 'Asks is paused' });
  });
});
