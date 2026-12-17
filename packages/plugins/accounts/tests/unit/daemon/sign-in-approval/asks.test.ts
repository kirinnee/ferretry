import { describe, it } from 'bun:test';
import { type AsksApiV2, type CloseReason, oneOffKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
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
  const view = store.view('accounts');
  const closed: { id: string; reason: CloseReason; note: string | undefined }[] = [];
  const asks = {
    raise: view.raise.bind(view),
    find: view.find.bind(view),
    show: view.show.bind(view),
    close: async (...args: Parameters<AsksApiV2['close']>) => {
      closed.push({ id: args[0], reason: args[1].reason, note: args[1].note });
      await view.close(...args);
    },
  } satisfies Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'>;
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
    should(store.asks.size).equal(1);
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
    should(store.asks.size).equal(1);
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

    should(closed.map(each => each.reason)).eql(['expired', 'withdrawn']);
  });

  it('should raise an approve-on-phone card as a daemon notice naming the approval id only', async () => {
    const { store, asks } = world();
    const raised = await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard(APPROVAL));

    should(raised).match({ ok: true });
    should(store.asks.size).equal(1);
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

    should(closed.map(each => each.reason)).eql(['source-gone', 'withdrawn']);
    should(closed.every(each => (each.note ?? '') !== '')).be.true();
  });

  describe('the approval’s own small topic (D19, like a Vault input)', () => {
    const KEY = `accounts.phone-approval:${APPROVAL}`;
    /** Asks as Accounts holds it, with a one-off port that remembers what it was given and the agendas it closes. */
    function oneOffWorld(options: { oneOff?: 'absent' | 'fails' } = {}) {
      const base = world();
      const made: unknown[] = [];
      const closedAgendas: { id: string; reason: string; note: string | undefined; requestId: string }[] = [];
      const agendas = new Map<string, string>();
      const asks = {
        ...base.asks,
        ...(options.oneOff === 'absent'
          ? {}
          : {
              oneOff: async (input: { key: string }) => {
                made.push(input);
                if (options.oneOff === 'fails') throw new Error('no topics');
                agendas.set(oneOffKey(input.key), 'A900');
                return { topic: 'A899', agenda: 'A900' } as never;
              },
            }),
        find: async (query: Parameters<AsksApiV2['find']>[0]) =>
          query.key !== undefined && agendas.has(query.key)
            ? ({ rows: [{ id: agendas.get(query.key) }], next: null } as never)
            : await base.asks.find(query),
        close: async (...args: Parameters<AsksApiV2['close']>) => {
          if (args[0] === 'A900') {
            closedAgendas.push({
              id: args[0],
              reason: args[1].reason,
              note: args[1].note,
              requestId: args[2].requestId,
            });
            return;
          }
          await base.asks.close(...args);
        },
      };
      return { ...base, asks, made, closedAgendas };
    }

    it('should make the approval its own one-off topic and agenda by the same key, once the notice is raised', async () => {
      const { asks, made } = oneOffWorld();

      const raised = await new PhoneApprovalAsksAdapter(asks).raise('s1', approvalCard(APPROVAL));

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
    });

    it('should raise the notice even when a topic cannot be made, and make no topic for a refused raise', async () => {
      const failing = oneOffWorld({ oneOff: 'fails' });
      should(await new PhoneApprovalAsksAdapter(failing.asks).raise('s1', approvalCard(APPROVAL))).match({ ok: true });
      const refused = oneOffWorld();
      should(await new PhoneApprovalAsksAdapter(refused.asks).raise('s1', approvalCard('pa_1'))).match({ ok: false });
      should(refused.made).eql([]);
    });

    it('should close the approval’s own agenda with the notice, with the same reason and words', async () => {
      const { asks, closed, closedAgendas } = oneOffWorld();
      const adapter = new PhoneApprovalAsksAdapter(asks);
      const raised = await adapter.raise('s1', approvalCard(APPROVAL));
      if (!raised.ok) throw new Error('not raised');

      await adapter.close('s1', raised.id, 'expired');

      should(closed.map(each => each.reason)).eql(['expired']);
      should(closedAgendas).eql([
        {
          id: 'A900',
          reason: 'expired',
          note: 'The approval ran out of time.',
          requestId: `accounts.close:${raised.id}:agenda`,
        },
      ]);
    });

    it('should close nothing more when the build has no topics, when the notice is gone, or when its agenda is already closed', async () => {
      const bare = oneOffWorld({ oneOff: 'absent' });
      const adapter = new PhoneApprovalAsksAdapter(bare.asks);
      const raised = await adapter.raise('s1', approvalCard(APPROVAL));
      if (!raised.ok) throw new Error('not raised');
      await adapter.close('s1', raised.id, 'answered');
      should(bare.closedAgendas).eql([]);
      // an id that is no ask id: nothing is looked up, nothing thrown
      await adapter.close('s1', 'nonsense', 'answered');
      // a notice Asks does not know: its key is unknown, so no agenda is looked for
      await adapter.close('s1', 'A404', 'answered');
      should(bare.closedAgendas).eql([]);
      // a topic build whose agenda was closed already: nothing open is found, so nothing is closed again
      const done = oneOffWorld();
      const again = new PhoneApprovalAsksAdapter({
        ...done.asks,
        find: async (query: Parameters<AsksApiV2['find']>[0]) =>
          query.key === oneOffKey(KEY) ? ({ rows: [], next: null } as never) : await done.asks.find(query),
      });
      const second = await again.raise('s1', approvalCard(APPROVAL));
      if (!second.ok) throw new Error('not raised');
      await again.close('s1', second.id, 'withdrawn');
      should(done.closedAgendas).eql([]);
    });
  });

  it('should list only the open approval cards, so a restart can close each one', async () => {
    const { store, asks } = world();
    const adapter = new PhoneApprovalAsksAdapter(asks);
    const first = await adapter.raise('s1', approvalCard(APPROVAL));
    const second = await adapter.raise('s2', approvalCard(`pa_${'1'.repeat(24)}`));
    if (!first.ok || !second.ok) throw new Error('not raised');
    // An open notice of this plugin that is not an approval, and one that is another plugin's, are never listed.
    await new SignInApprovalAsks(asks).raise('s1', {
      key: `accounts.rule-suggestion:${SUGGESTION}`,
      kind: 'notice',
      subject: 'a notice',
      context: 'c',
      howToResolve: 'h',
    });
    await store.view('board').raise(
      {
        kind: 'notice',
        title: 'another plugin',
        why: 'w',
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: 'board.raise:1', raiseKey: 'board.gate:9' },
    );
    await adapter.close('s2', second.id, 'withdrawn');

    const open = await adapter.open();

    should(open).eql([{ ferret: 's1', id: first.id }]);
  });

  it('should drain every page of open notices and read each for its key', async () => {
    const rows = (...ids: string[]) => ids.map(id => ({ id }));
    const pages = [
      { rows: rows('A1', 'A2'), next: 'p2' },
      { rows: rows('A3'), next: null },
    ];
    const seen: (string | undefined)[] = [];
    const keys: Record<string, { raiseKey?: string; from?: string }> = {
      A1: { raiseKey: `accounts.phone-approval:${APPROVAL}`, from: 's1' },
      A2: { raiseKey: 'board.gate:A2', from: 's1' },
      A3: { raiseKey: `accounts.phone-approval:pa_${'2'.repeat(24)}`, from: 's2' },
    };
    const adapter = new PhoneApprovalAsksAdapter({
      raise: async () => 'A1' as never,
      close: async () => undefined,
      find: async query => {
        seen.push(query.cursor);
        return pages[seen.length - 1] as never;
      },
      show: async id => ({ id, ...keys[id] }) as never,
    });

    should(await adapter.open()).eql([
      { ferret: 's1', id: 'A1' },
      { ferret: 's2', id: 'A3' },
    ]);
    should(seen).eql([undefined, 'p2']);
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
      close: async () => undefined,
    };
    const raised = await new TaskPlanAsksAdapter(new SignInApprovalAsks(refusing)).raise('s1', plan);
    should(raised).eql({ ok: false, message: 'Asks is paused' });
  });
});
