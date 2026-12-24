import { describe, it } from 'bun:test';
import { type AsksApiV2, type CloseReason, oneOffKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { signInApprovalKey, signInApprovalRefOfKey } from '../../../../contract/index.ts';
import {
  DeviceCodeAsksAdapter,
  PhoneApprovalAsksAdapter,
  RecipeAsksAdapter,
  SignInApprovalAsks,
} from '../../../../daemon/lib/sign-in-approval/asks.ts';

/**
 * THE `accounts` ASKS (F640 re-cut, AsksApi v2): every question Accounts puts to the owner is raised by the daemon under
 * one key namespace, names an id only, and approves nothing.
 */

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
const recipe = { sourceRef: PROPOSAL, signIn: SIGN_IN, ...card, ferretDoes: 'proposes a recipe change', why: card.ask };
const approvalCard = (approvalId: string) => ({
  approvalId,
  title: 't',
  ferretDoes: 'needs a phone approval',
  agentName: 'Willow',
  why: 'a sign-in waits',
  context: 'c',
  howToResolve: 'h',
});

describe('the accounts ask keys', () => {
  it('should read back every ref it names and refuse a key that is not a whole one of this plugin’s', () => {
    for (const ref of [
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
    await new RecipeAsksAdapter(new SignInApprovalAsks(asks)).raise('s1', recipe);
    should(store.asks.size).equal(1);
    const [held] = [...store.asks.values()];
    should(held?.raiser).equal('accounts');
    should(held?.full).match({
      raiseKey: `accounts.recipe-proposal:${SIGN_IN}:${PROPOSAL}`,
      raisedBy: 'daemon',
      from: 's1',
      about: { kind: 'ferret', ref: 's1' },
      type: 'task',
      title: 'A ferret proposes a recipe change',
    });
  });

  it('I206 should raise one ask per key: the same recipe proposal raised again, even reworded, is the first ask', async () => {
    const { store, asks } = world();
    const adapter = new RecipeAsksAdapter(new SignInApprovalAsks(asks));
    const first = await adapter.raise('s1', recipe);
    const again = await adapter.raise('s1', recipe);
    const reworded = await adapter.raise('s1', { ...recipe, why: 'A different sentence?' });
    if (!first.ok || !again.ok || !reworded.ok) throw new Error('not raised');
    should(again.id).equal(first.id);
    should(reworded.id).equal(first.id);
    should(store.asks.size).equal(1);
  });

  it('I140 should raise a recipe proposal naming the sign-in and the proposal only, and close it with its words', async () => {
    const { store, asks, closed } = world();
    const adapter = new RecipeAsksAdapter(new SignInApprovalAsks(asks));
    const raised = await adapter.raise('s1', recipe);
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
      ferretDoes: 'proposes a recipe change',
      why: card.ask,
    });
    should(raised).match({ ok: false });
    should(store.asks.size).equal(0);
  });

  it('should raise an approve-on-phone card as a daemon notice naming the approval id only', async () => {
    const { store, asks } = world();
    const raised = await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard(APPROVAL));

    should(raised).match({ ok: true });
    should(store.asks.size).equal(2);
    should([...store.asks.values()][0]?.full).match({
      raiseKey: `accounts.phone-approval:${APPROVAL}`,
      type: 'notice',
      title: 'Willow needs a phone approval',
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
          title: 'Willow needs a phone approval',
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

  it('should close the approvals still presented, by their notice or by their agenda, unless one holds them', async () => {
    const { store, asks } = world();
    const first = new PhoneApprovalAsksAdapter(asks);
    const KEY = (id: string) => `accounts.phone-approval:${id}`;
    const ids = [
      APPROVAL,
      `pa_${'1'.repeat(24)}`,
      `pa_${'2'.repeat(24)}`,
      `pa_${'3'.repeat(24)}`,
      `pa_${'4'.repeat(24)}`,
    ];
    const raised = await Promise.all(ids.map((id, at) => first.raise(`s${at}`, approvalCard(id))));
    if (!raised.every(each => each.ok)) throw new Error('not raised');
    const at = async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0]?.id as never;
    // [1]: its notice was dismissed (only the agenda is left); [2]: its agenda closed (only the notice is left); [3]: ended whole
    await asks.close(await at(KEY(ids[1] as string)), { reason: 'dismissed' }, { requestId: 'd1' });
    await asks.close(await at(oneOffKey(KEY(ids[2] as string))), { reason: 'withdrawn' }, { requestId: 'd2' });
    await first.close('s3', (raised[3] as { id: string }).id, 'withdrawn');
    // An open notice of this plugin that is not an approval, and one that is another plugin's, are never touched.
    await new SignInApprovalAsks(asks).raise('s1', {
      key: `accounts.rule-suggestion:${SUGGESTION}`,
      kind: 'notice',
      subject: 'a notice',
      why: 'w',
      context: 'c',
      howToResolve: 'h',
    });
    await store
      .view('board')
      .raise(
        { kind: 'notice', title: 'another plugin', why: 'w', about: { kind: 'machine' }, raisedBy: 'daemon' },
        { requestId: 'board.raise:1', raiseKey: 'board.gate:9' },
      );

    // the daemon restarted: its adapter is built again, over what is on the machine now; [4] is held by the service
    const adapter = new PhoneApprovalAsksAdapter(asks);
    const asked: string[] = [];
    await adapter.sweep(id => {
      asked.push(id);
      return id === ids[4];
    });

    // each open one was asked about by the id in its key, once, and every one not held is closed under both keys
    should(asked.sort()).eql([ids[0], ids[1], ids[2], ids[4]].sort());
    for (const id of ids.slice(0, 4)) {
      should(await asks.find({ key: KEY(id), state: ['open'], limit: 1 }).then(page => page.rows)).eql([]);
      should(await asks.find({ key: oneOffKey(KEY(id)), state: ['open'], limit: 1 }).then(page => page.rows)).eql([]);
    }
    should(await at(KEY(ids[4] as string))).not.be.undefined();
    should(await at(oneOffKey(KEY(ids[4] as string)))).not.be.undefined();
    should(await at(`accounts.rule-suggestion:${SUGGESTION}`)).not.be.undefined();
    should((await store.view('board').find({ key: 'board.gate:9', state: ['open'], limit: 1 })).rows).have.length(1);
  });

  it('should never close an approval raised while the restart sweep is listing, whichever way the listing falls (every key of this producer)', async () => {
    // The listing is held AFTER it read (so it is stale), and BEFORE it reads (so it holds the fresh one): both orders, no service holding
    // anything yet, the window between a card being raised and the service keeping its approval.
    for (const holdAfterRead of [true, false]) {
      const { asks } = world();
      const KEY = (id: string) => `accounts.phone-approval:${id}`;
      const old = new PhoneApprovalAsksAdapter(asks);
      await old.raise('gone', approvalCard(APPROVAL));
      let release = (): void => undefined;
      const hold = new Promise<void>(resolve => {
        release = resolve;
      });
      let held = false;
      const slow = {
        ...asks,
        find: async (query: Parameters<AsksApiV2['find']>[0]) => {
          if (query.keyPrefix === undefined || held) return await asks.find(query);
          held = true;
          if (!holdAfterRead) await hold;
          const page = await asks.find(query);
          if (holdAfterRead) await hold;
          return page;
        },
      };
      const restarted = new PhoneApprovalAsksAdapter(slow);
      const sweeping = restarted.sweep(() => false);
      const live = `pa_${'9'.repeat(24)}`;
      const raised = await restarted.raise('live', approvalCard(live));
      if (!raised.ok) throw new Error('not raised');
      release();
      await sweeping;

      const open = async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0];
      should([await open(KEY(live)), await open(oneOffKey(KEY(live)))].map(row => row !== undefined)).eql([true, true]);
      should([await open(KEY(APPROVAL)), await open(oneOffKey(KEY(APPROVAL)))]).eql([undefined, undefined]);
      // once the adapter ends it, the request is no longer held by it: a later sweep closes it
      await restarted.close('live', raised.id, 'withdrawn');
      should(await open(KEY(live))).be.undefined();
    }
  });

  it('should refuse to raise an ask whose key is not a key Asks can name, without asking Asks', async () => {
    const { store, asks } = world();

    const raised = await new SignInApprovalAsks(asks).raise('s1', {
      key: 'has spaces and !',
      kind: 'permission',
      subject: 's',
      why: 'w',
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
      key: `accounts.phone-approval:${APPROVAL}`,
      kind: 'permission',
      subject: 's',
      why: 'w',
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
    const raised = await new RecipeAsksAdapter(new SignInApprovalAsks(refusing)).raise('s1', recipe);
    should(raised).eql({ ok: false, message: 'Asks is paused' });
  });
});

describe('a device code’s ask', () => {
  const CODE = (last: string) => `dc_${last.repeat(24)}`;
  const KEY = (id: string) => `accounts.device-code:${id}`;
  const codeCard = (id: string) => ({
    id,
    ferretDoes: 'needs a device sign-in',
    why: 'Approve the GitHub sign-in on your phone only if you asked for it.',
    agentName: 'marlow',
    context: 'marlow ran gh in terminal dev.',
    howToResolve: 'Compare the code',
    agendaContext: 'The code is in the window.',
  });

  it('should be a notice AND an agenda that needs an answer, and ending it ends both', async () => {
    const { asks } = world();
    const adapter = new DeviceCodeAsksAdapter(asks);
    const open = async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0];

    const raised = await adapter.raise('s1', codeCard(CODE('a')));
    if (!raised.ok) throw new Error('not raised');

    should((await open(KEY(CODE('a'))))?.type).equal('notice');
    const agenda = await open(oneOffKey(KEY(CODE('a'))));
    should(agenda).match({ title: 'Marlow needs a device sign-in', state: 'open' });
    should(agenda?.type).not.equal('notice');

    await adapter.close(raised.id, 'expired', 'The code ran out of time.');

    should(await open(KEY(CODE('a')))).be.undefined();
    should(await open(oneOffKey(KEY(CODE('a'))))).be.undefined();
  });

  it('should close after a restart what nothing holds, also when only its agenda is left', async () => {
    const { asks } = world();
    const before = new DeviceCodeAsksAdapter(asks);
    const ids = [CODE('a'), CODE('b'), CODE('c')] as const;
    for (const id of ids) await before.raise('s1', codeCard(id));
    const at = async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0]?.id as never;
    await asks.close(await at(KEY(ids[1])), { reason: 'dismissed' }, { requestId: 'd1' });

    await new DeviceCodeAsksAdapter(asks).sweep(id => id === ids[2]);

    for (const id of ids.slice(0, 2)) {
      should(await at(KEY(id))).be.undefined();
      should(await at(oneOffKey(KEY(id)))).be.undefined();
    }
    should(await at(KEY(ids[2]))).not.be.undefined();
    should(await at(oneOffKey(KEY(ids[2])))).not.be.undefined();
  });
});
