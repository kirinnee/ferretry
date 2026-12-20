import { describe, expect, it } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import {
  InputAgentNotifierAdapter,
  InputAsksAdapter,
  inputRaiseKey,
  inputTellSendId,
  MAX_INPUT_CARDS,
  openInputCard,
  requestOfInputKey,
} from '../../../../daemon/adapters/inputs/asks.ts';
import type { InputCaller, InputCard } from '../../../../daemon/lib/inputs/ports.ts';
import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';
import { inputRequestService, RAISE, SESSION } from '../../../unit/daemon/inputs/support.ts';
import { account, page, pageField, site } from '../../../unit/daemon/inputs/grant-fixtures.ts';
import { OWNER, world } from '../../../unit/daemon/inputs/world.ts';

const card = (requestId: string, over: Partial<InputCard> = {}): InputCard => ({
  requestId,
  title: 'Input',
  ask: 'Type the value',
  prompt: 'Value:',
  blocking: true,
  expiresAt: '2026-11-07T12:00:00.000Z',
  ...over,
});

const vaultAsks = (): { readonly store: StubAsksV2Store; readonly asks: AsksApiV2 } => {
  const store = new StubAsksV2Store();
  return { store, asks: store.view('vault') };
};

describe('InputAsksAdapter', () => {
  it('raises one input ask per request, named by its raise key and about the ferret that asked', async () => {
    const { asks } = vaultAsks();
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    const first = await adapter.raise('f1', card('request1'));
    const second = await adapter.raise('f2', card('request2'));
    expect(first).toEqual({ ok: true, id: 'A1' });
    expect(second).toEqual({ ok: true, id: 'A2' });
    const full = await asks.show('A1' as never);
    expect(full).toMatchObject({
      type: 'input',
      raiseKey: 'vault.input:request1',
      about: { kind: 'ferret', ref: 'f1' },
      raisedBy: 'daemon',
      urgency: 2,
      title: 'Type the value',
    });
    expect(full?.context).toContain('Value:');
  });

  it('a retry of the same raise is a replay, not a second ask', async () => {
    const { asks } = vaultAsks();
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    await adapter.raise('f1', card('request1'));
    expect(await adapter.raise('f1', card('request1'))).toEqual({ ok: true, id: 'A1' });
    expect((await asks.find({ type: ['input'], state: ['open'] })).rows).toHaveLength(1);
  });

  it('a card raised again for the same request is a NEW ask under its own key; the request finds its open one', async () => {
    const { asks } = vaultAsks();
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    await adapter.raise('f1', card('request1'));
    await adapter.close('f1', 'A1' as AgendaId, 'Ended');
    expect(await openInputCard(asks, 'request1')).toBeUndefined();
    expect(await adapter.raise('f1', card('request1', { generation: 1 }))).toEqual({ ok: true, id: 'A2' });
    expect(await openInputCard(asks, 'request1')).toBe('A2' as never);
    expect((await asks.show('A2' as never))?.raiseKey).toBe('vault.input:request1:1');
  });

  it('refuses a request past the most cards it may have, and never raises one', async () => {
    const { asks } = vaultAsks();
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    const refused = await adapter.raise('f1', card('request1', { generation: MAX_INPUT_CARDS }));
    expect(refused.ok).toBe(false);
    expect((await asks.find({ state: ['open'] })).rows).toEqual([]);
  });

  it('reads a card back by the ferret it is about and only while it is open, with no in-memory map', async () => {
    const { asks } = vaultAsks();
    const records = { promptOf: async (request: string) => `Prompt for ${request}` };
    const adapter = new InputAsksAdapter(asks, records);
    await adapter.raise('f1', card('request1'));
    await adapter.raise('f2', card('request2'));
    // Rebuilding the adapter keeps no state: the ask itself says which request it is the card of.
    const restarted = new InputAsksAdapter(asks, records);
    expect(await restarted.promptOf('f1', 'A1' as AgendaId)).toBe('Prompt for request1');
    expect(await restarted.promptOf('f2', 'A2' as AgendaId)).toBe('Prompt for request2');
    // Another ferret's card, an unknown card and a malformed id are nothing.
    expect(await restarted.promptOf('f2', 'A1' as AgendaId)).toBeUndefined();
    expect(await restarted.promptOf('f1', 'A99' as AgendaId)).toBeUndefined();
    expect(await restarted.promptOf('f1', 'nonsense' as AgendaId)).toBeUndefined();
    await restarted.close('f1', 'A1' as AgendaId, 'Ended');
    expect((await asks.show('A1' as never))?.state).toBe('dismissed');
    expect((await asks.show('A2' as never))?.state).toBe('open');
    expect(await restarted.promptOf('f1', 'A1' as AgendaId)).toBeUndefined();
    expect(await restarted.promptOf('f2', 'A2' as AgendaId)).toBe('Prompt for request2');
  });

  it("does not read the prompt of an ask that is not Vault's own input card", async () => {
    const { store, asks } = vaultAsks();
    await store
      .view('other')
      .raise(
        { kind: 'task', title: 't', why: 'w', about: { kind: 'ferret', ref: 'f1' }, raisedBy: 'daemon' },
        { requestId: 'o1', raiseKey: 'other.thing:1' },
      );
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => 'leaked' });
    expect(await adapter.promptOf('f1', 'A1' as AgendaId)).toBeUndefined();
    expect(requestOfInputKey('other.thing:1')).toBeUndefined();
    expect(requestOfInputKey(undefined)).toBeUndefined();
    expect(requestOfInputKey('vault.input:')).toBeUndefined();
    expect(requestOfInputKey(inputRaiseKey('abc', 3))).toBe('abc');
  });

  it('is total: closing a card Asks does not know, or reading one Asks cannot show, throws nothing', async () => {
    const { asks } = vaultAsks();
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => 'x' });
    await adapter.close('f1', 'A99' as AgendaId, 'Ended');
    const broken = new InputAsksAdapter(
      {
        raise: asks.raise.bind(asks),
        close: async () => {
          throw new Error('asks is down');
        },
        show: async () => {
          throw new Error('asks is down');
        },
        find: asks.find.bind(asks),
      },
      { promptOf: async () => 'x' },
    );
    await broken.close('f1', 'A1' as AgendaId, 'Ended');
    expect(await broken.promptOf('f1', 'A1' as AgendaId)).toBeUndefined();
  });

  it('answers the refusal’s own sentence, or a plain one when it is not an Error', async () => {
    const refusing = (thrown: unknown) =>
      new InputAsksAdapter(
        {
          raise: async () => {
            throw thrown;
          },
          close: async () => undefined,
          show: async () => undefined,
          find: async () => ({ v: 1, entity: 'ask', rows: [], next: null, version: 0, indexedAt: '' }),
        },
        { promptOf: async () => undefined },
      );
    expect(await refusing(new Error('the board is full')).raise('f1', card('request1'))).toEqual({
      ok: false,
      message: 'the board is full',
    });
    expect(await refusing('no card').raise('f1', card('request1'))).toEqual({
      ok: false,
      message: 'Asks kept no item for this request',
    });
  });
});

describe('InputAgentNotifierAdapter', () => {
  const SESSION_ID = 'mvv6b4qw-49d0158d';
  const HOST: InputCaller = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' };
  const VALUE = 'hunter2-the-owners-password';

  /** The Vault's view of Asks, remembering what it was told (once per send id, as Asks does). */
  const telling = () => {
    const { asks } = vaultAsks();
    const told: Array<{ ferret: string; text: string; sendId: string }> = [];
    return {
      told,
      asks: {
        tell: async (ferret: string, text: string, sendId: string) => {
          const result = (await asks.tell?.(ferret, text, sendId)) ?? 'known';
          if (result === 'queued') told.push({ ferret, text, sendId });
          return result;
        },
      },
    };
  };

  it('tells the ferret through Asks under a send id derived from its card, so a card is told once', async () => {
    const { asks, told } = telling();
    const notifier = new InputAgentNotifierAdapter(asks);
    await notifier.tell(
      SESSION_ID,
      'A3' as AgendaId,
      'A3 was answered and typed into %terminal:dev. Read the terminal to continue.',
    );
    await notifier.tell(
      SESSION_ID,
      'A3' as AgendaId,
      'A3 was answered and typed into %terminal:dev. Read the terminal to continue.',
    );
    await notifier.tell(SESSION_ID, 'A4' as AgendaId, 'A4 ended without a value (expired).');
    expect(told).toEqual([
      {
        ferret: SESSION_ID,
        text: 'A3 was answered and typed into %terminal:dev. Read the terminal to continue.',
        sendId: inputTellSendId(SESSION_ID, 'A3' as AgendaId),
      },
      {
        ferret: SESSION_ID,
        text: 'A4 ended without a value (expired).',
        sendId: inputTellSendId(SESSION_ID, 'A4' as AgendaId),
      },
    ]);
    expect(inputTellSendId('f1', 'A3' as AgendaId)).not.toBe(inputTellSendId('f2', 'A3' as AgendaId));
  });

  it('is total: an Asks that refuses, or has no tell, tells nobody and throws nothing', async () => {
    await new InputAgentNotifierAdapter({
      tell: async () => {
        throw new Error('the outbox is full');
      },
    }).tell(SESSION_ID, 'A1' as AgendaId, 'ended');
    await new InputAgentNotifierAdapter({}).tell(SESSION_ID, 'A1' as AgendaId, 'ended');
  });

  it('tells the ferret once, in today’s words, when the owner declines a request, and never the typed value', async () => {
    const { asks, told } = telling();
    const { service } = inputRequestService({ notifier: new InputAgentNotifierAdapter(asks) });
    const view = await service.raise(SESSION, RAISE);
    const id = (await service.list(HOST)).find(request => request.agendaItemId === view.id)?.id as string;
    await service.cancel(SESSION, id, HOST);
    expect(told.length).toBe(1);
    expect(told[0]?.ferret).toBe(SESSION);
    expect(told[0]?.sendId).toBe(inputTellSendId(SESSION, view.id as AgendaId));
    expect(told[0]?.text).toBe(
      `${view.id} ended without a value (cancelled: owner declined). If you still need a value, raise a fresh terminal_request_input, or ask the owner to take over the terminal.`,
    );
    expect(told[0]?.text).not.toContain(VALUE);
  });

  it('tells the ferret each follow-up about a card under its own send id, so one told when the card ended never swallows it', async () => {
    const { asks, told } = telling();
    const notifier = new InputAgentNotifierAdapter(asks);
    await notifier.tell(SESSION_ID, 'A3' as AgendaId, 'A3 was answered and typed.');
    await notifier.tell(SESSION_ID, 'A3' as AgendaId, 'the code was not accepted. Wait on A4.', 'rejected:A4');
    await notifier.tell(SESSION_ID, 'A3' as AgendaId, 'stopped asking for codes.', 'stopped');
    expect(told.map(entry => entry.sendId)).toEqual([
      inputTellSendId(SESSION_ID, 'A3' as AgendaId),
      inputTellSendId(SESSION_ID, 'A3' as AgendaId, 'rejected:A4'),
      inputTellSendId(SESSION_ID, 'A3' as AgendaId, 'stopped'),
    ]);
    expect(new Set(told.map(entry => entry.sendId)).size).toBe(3);
  });

  it('does not tell a ferret whose own session ended: nobody is there to read it', async () => {
    const { asks, told } = telling();
    const { service } = inputRequestService({ notifier: new InputAgentNotifierAdapter(asks) });
    await service.raise(SESSION, RAISE);
    await service.sessionEnded(SESSION);
    expect(told).toEqual([]);
  });
});

describe('a code the site refuses, told through the real notifier over an Asks that dedups by send id', () => {
  const KEY = {
    id: 'tf_0000000000a1',
    kind: 'totp',
    label: 'App',
    addedAt: '2026-10-01T00:00:00.000Z',
    addedBy: 'owner',
    automatic: true,
    params: { algorithm: 'SHA1', digits: 6, period: 30 },
  } as const;

  it('tells the ferret to wait on the new card and, at the third rejection, to stop; the owner is handed the page', async () => {
    const store = new StubAsksV2Store();
    const asks = store.view('vault');
    const told: Array<{ text: string; sendId: string }> = [];
    const recording = {
      tell: async (ferret: string, text: string, sendId: string) => {
        const result = (await asks.tell?.(ferret, text, sendId)) ?? 'known';
        if (result === 'queued') told.push({ text, sendId });
        return result;
      },
    };
    const w = world({
      facts: page({}, [pageField('code')]),
      accounts: { accounts: [account({ factors: [KEY] as never })], signIns: [site()] },
      notifier: new InputAgentNotifierAdapter(recording),
      handOver: (session, key, line) =>
        new InputAsksAdapter(asks, { promptOf: async () => undefined }).handOver(session, key, line),
    });
    w.state.codeWorked = false;
    await w.service.raise(SESSION, {
      target: { kind: 'page', key: 'app' },
      prompt: 'GitHub asks for the code',
      fields: [{ id: 'code', label: 'Code', sensitivity: 'code', element: { kind: 'selector', selector: '#otp' } }],
      submit: 'owner-default',
    });
    for (let round = 0; round < 3; round += 1) {
      const request = await w.pending();
      await w.service.deliver(SESSION, request.id, w.send(request, { entry: 'GITHUB', factor: KEY.id }), OWNER);
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    const texts = told.map(entry => entry.text);
    expect(texts.some(text => text.includes('Wait on'))).toBe(true);
    expect(texts.at(-1)).toContain('Do not raise another code request');
    expect(new Set(told.map(entry => entry.sendId)).size).toBe(told.length);
    const [handOver] = (await asks.find({ type: ['notice'], state: ['open'] })).rows;
    expect(handOver?.title).toBe('Ferretry stopped asking for sign-in codes');
    const full = await asks.show(handOver?.id as never);
    expect(full?.why).toBe(
      'Ferretry stopped asking for codes for github.com after 3 rejected codes in 10 minutes. Take the page to finish signing in.',
    );
  });
});
