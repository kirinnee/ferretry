import { describe, expect, it } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords, StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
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
      title: 'Input',
    });
    expect(full?.context).toContain('Value:');
  });

  it('words a long ask so the title and first line are short and the whole ask is in the details', async () => {
    const { asks } = vaultAsks();
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    const long = `Allow pasting sealed:vercel (40 characters from /home/owner/projects/${'a-very-long-folder-name/'.repeat(4)}.env) into a field on the-longest-site-name-in-the-world.example.com. You type nothing.`;
    await adapter.raise('f1', card('request9', { title: 'Wants to paste a secure copy', ask: long }));
    const [row] = (await asks.find({ type: ['input'], state: ['open'] })).rows;
    const full = await asks.show(row?.id as never);
    if (full === undefined) throw new Error('no ask');
    checkNoticeWords({
      title: full.title,
      why: full.why,
      ...(full.context === undefined ? {} : { context: full.context }),
    });
    expect(full.title).toBe('A ferret wants to paste a secure copy');
    expect((full.why.split('\n')[0] ?? '').length).toBeLessThanOrEqual(160);
    // Nothing is cut: the whole ask follows the short first line in the reason, and is the first line of the details.
    expect(full.why.split('\n').slice(1).join('\n')).toBe(long);
    expect(full.context?.split('\n')[0]).toBe(long);
  });

  let lastStore: StubAsksV2Store | undefined;
  const saved = (): string => JSON.stringify([...(lastStore?.asks.values() ?? [])]);
  const words = async (request: string, title: string, ask: string) => {
    const { asks, store } = vaultAsks();
    lastStore = store;
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    await adapter.raise('f1', card(request, { title, ask }));
    const [row] = (await asks.find({ type: ['input'], state: ['open'] })).rows;
    const full = await asks.show(row?.id as never);
    if (full === undefined) throw new Error('no ask');
    checkNoticeWords({ title: full.title, why: full.why, ...(full.context === undefined ? {} : { context: full.context }) });
    return full;
  };
  const PASTE = 'Wants to paste a secure copy';

  it('opens a short paste with one short line and keeps the source, size and reference as lines below it', async () => {
    const full = await words('request8', PASTE, 'Paste the secure copy vercel into the terminal. It is sealed:vercel, 40 characters, from /usr/bin/vercel. You type nothing.');
    expect(full.why).toBe(
      'Paste the secure copy vercel into the terminal.\nIt is sealed:vercel, 40 characters, from /usr/bin/vercel.\nYou type nothing.',
    );
    expect(saved()).toContain('Open the request, then allow or cancel it. You type nothing.');
    expect(saved()).not.toContain('type the value');
  });

  it('keeps every fact of a paste with a very long path and secret name in the reason', async () => {
    const path = `/home/owner/projects/${'a-very-long-folder-name/'.repeat(4)}.env`;
    const name = `the secret ${'A_VERY_LONG_SECRET_NAME_'.repeat(8)} on this machine, replacing its value`;
    const ask = `Paste the secure copy vercel into ${name}. It is sealed:vercel, 40 characters, from ${path}. You type nothing.`;
    const full = await words('request7', PASTE, ask);
    expect((full.why.split('\n')[0] ?? '').length).toBeLessThanOrEqual(160);
    expect(full.why).toContain(ask);
    expect(full.why).toContain(path);
    expect(full.why).toContain('sealed:vercel, 40 characters');
  });

  it('does not cut a source path that holds a full stop and a capital', async () => {
    const path = '/x/My notes. Final.txt';
    const full = await words('request5', PASTE, `Paste the secure copy vercel into the terminal. It is sealed:vercel, 40 characters, from ${path}. You type nothing.`);
    expect(full.why).toBe(`Paste the secure copy vercel into the terminal.\nIt is sealed:vercel, 40 characters, from ${path}.\nYou type nothing.`);
  });

  it('keeps every fact of a long ask that is not a paste in the reason, and tells the owner to type', async () => {
    const ask = `Give the token for ${'the-longest-site-name-in-the-world.'.repeat(6)}example.com, the one the ferret read from its settings file. Nothing else.`;
    const full = await words('request6', 'Needs a login', ask);
    expect(full.why.split('\n')[0]?.length).toBeLessThanOrEqual(160);
    expect(full.why).toContain(ask);
    expect(saved()).toContain('Open the input and type the value in its form. Nothing is sent until you press Send.');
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

describe('InputAsksAdapter: the request’s own small topic and agenda (D19)', () => {
  /** Asks with a one-off path: it records what it was asked, and finds the agenda it made by the key it was given. */
  const oneOffAsks = (options: { readonly fails?: boolean; readonly agenda?: string } = {}) => {
    const { asks } = vaultAsks();
    const made: unknown[] = [];
    const closed: string[] = [];
    const view = {
      raise: asks.raise.bind(asks),
      show: async (id: Parameters<AsksApiV2['show']>[0]) =>
        id === options.agenda ? ({ id, raiseKey: 'oneoff:vault.input:request1' } as never) : await asks.show(id),
      oneOff: async (input: unknown) => {
        made.push(input);
        if (options.fails === true) throw new Error('topics are down');
        return { topic: 'A90' as never, agenda: 'A91' as never };
      },
      find: async (query: Parameters<AsksApiV2['find']>[0]) =>
        (query.key ?? query.keyPrefix)?.startsWith('oneoff:') === true
          ? ({ rows: options.agenda === undefined ? [] : [{ id: options.agenda }], next: null } as never)
          : await asks.find(query),
      close: async (ref: string, input: never, meta: never) => {
        closed.push(ref);
        await asks.close(ref as never, input, meta);
      },
    } as unknown as AsksApiV2;
    return { asks, view, made, closed };
  };

  it('makes the request its own topic and agenda, once per raise key, and keeps the input itself as the card', async () => {
    const { view, made } = oneOffAsks();
    const adapter = new InputAsksAdapter(view, { promptOf: async () => undefined });
    expect(await adapter.raise('f1', card('request1', { blocking: false }))).toEqual({ ok: true, id: 'A1' });
    expect(made).toMatchObject([
      { key: 'vault.input:request1', title: 'Input', premise: 'Type the value', urgency: 1 },
    ]);
    expect((made[0] as { context: string }).context).toContain('Value:');
    expect((made[0] as { after: string }).after).toContain('type the value in the input');
  });

  it('a topic that cannot be made never fails the card the owner types into', async () => {
    const { view, made } = oneOffAsks({ fails: true });
    const adapter = new InputAsksAdapter(view, { promptOf: async () => undefined });
    expect(await adapter.raise('f1', card('request1'))).toEqual({ ok: true, id: 'A1' });
    expect(made).toHaveLength(1);
  });

  it('closing the card closes the request’s agenda, so its topic is pruned like any other', async () => {
    const { view, closed } = oneOffAsks({ agenda: 'A91' });
    const adapter = new InputAsksAdapter(view, { promptOf: async () => undefined });
    await adapter.raise('f1', card('request1'));
    await adapter.close('f1', 'A1' as AgendaId, 'Ended');
    expect(closed).toEqual(['A1', 'A91']);
  });

  it('closing a card whose agenda is already gone, or on an Asks without topics, closes only the card', async () => {
    const gone = oneOffAsks();
    const adapter = new InputAsksAdapter(gone.view, { promptOf: async () => undefined });
    await adapter.raise('f1', card('request1'));
    await adapter.close('f1', 'A1' as AgendaId, 'Ended');
    expect(gone.closed).toEqual(['A1']);
    const plain = vaultAsks();
    const without = new InputAsksAdapter(plain.asks, { promptOf: async () => undefined });
    await without.raise('f1', card('request2'));
    await without.close('f1', 'A1' as AgendaId, 'Ended');
    expect((await plain.asks.show('A1' as never))?.state).toBe('dismissed');
    const unknown = oneOffAsks({ agenda: 'A91' });
    await new InputAsksAdapter(unknown.view, { promptOf: async () => undefined }).close(
      'f1',
      'A5' as AgendaId,
      'Ended',
    );
    expect(unknown.closed).toEqual(['A5']);
  });
});

describe('InputAsksAdapter.sweep: a restart closes the requests that ended while the daemon was down', () => {
  const states = async (asks: AsksApiV2, ids: readonly string[]) =>
    await Promise.all(ids.map(async id => (await asks.show(id as never))?.state));
  const raised = async () => {
    const store = new StubAsksV2Store();
    const asks = withOneOff(store.view('vault'));
    const first = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    // A1/A2: a request that expired while the daemon was down; A3/A4: one still pending; A5/A6: a card whose ask was closed
    await first.raise('f1', card('gone'));
    await first.raise('f1', card('waiting'));
    await first.raise('f1', card('half'));
    await asks.close('A5' as never, { reason: 'dismissed' }, { requestId: 'half-ask' });
    return { store, asks };
  };

  it('closes the card and the agenda of a request nothing waits on, and finishes a close that stopped half way', async () => {
    const { asks } = await raised();
    // the daemon restarts: its adapter is built over what is on the machine
    const restarted = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    await restarted.sweep(async request => request === 'waiting');
    // A1 and A2 (ended while down) and A6 (the agenda whose ask a crash closed first) are closed; the pending request's two stay open
    expect(await states(asks, ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'])).toEqual([
      'dismissed',
      'dismissed',
      'open',
      'open',
      'dismissed',
      'dismissed',
    ]);
  });

  it('leaves a request raised since the adapter was built, and one the sweep cannot read', async () => {
    const store = new StubAsksV2Store();
    const asks = withOneOff(store.view('vault'));
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    await adapter.raise('f1', card('fresh'));
    await adapter.sweep(async () => false);
    expect(await states(asks, ['A1', 'A2'])).toEqual(['open', 'open']);
    const broken = new InputAsksAdapter({ ...asks, find: () => Promise.reject(new Error('down')) } as never, {
      promptOf: async () => undefined,
    });
    await broken.sweep(async () => false);
    expect(await states(asks, ['A1', 'A2'])).toEqual(['open', 'open']);
  });
});

describe('InputAsksAdapter.sweep: a card raised while the restart sweep lists is never closed', () => {
  it('holds whichever way the listing falls, and the card is closed once its request ends', async () => {
    for (const holdAfterRead of [true, false]) {
      const store = new StubAsksV2Store();
      const asks = withOneOff(store.view('vault'));
      const first = new InputAsksAdapter(asks, { promptOf: async () => undefined });
      await first.raise('f1', card('gone'));
      let release = (): void => undefined;
      const hold = new Promise<void>(resolve => {
        release = resolve;
      });
      let held = false;
      const slow = {
        ...asks,
        raise: asks.raise.bind(asks),
        show: asks.show.bind(asks),
        close: asks.close.bind(asks),
        oneOff: asks.oneOff as NonNullable<AsksApiV2['oneOff']>,
        find: async (query: Parameters<AsksApiV2['find']>[0]) => {
          if (query.keyPrefix === undefined || held) return await asks.find(query);
          held = true;
          if (!holdAfterRead) await hold;
          const page = await asks.find(query);
          if (holdAfterRead) await hold;
          return page;
        },
      };
      const restarted = new InputAsksAdapter(slow, { promptOf: async () => undefined });
      // Vault has not yet recorded the new request as pending (its journal write is still going): the sweep sees nothing pending
      const sweeping = restarted.sweep(async () => false);
      const live = await restarted.raise('f2', card('live'));
      release();
      await sweeping;
      expect(live).toMatchObject({ ok: true });
      const open = async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows.length;
      expect([
        await open('vault.input:live'),
        await open('oneoff:vault.input:live'),
        await open('vault.input:gone'),
        await open('oneoff:vault.input:gone'),
      ]).toEqual([1, 1, 0, 0]);
      // the request ends: the card closes with it, and the key is no longer held
      await restarted.close('f2', (live as { id: AgendaId }).id, 'Ended');
      expect([await open('vault.input:live'), await open('oneoff:vault.input:live')]).toEqual([0, 0]);
    }
  });

  it('closes a card whose request is not pending even when this process raised an earlier generation of it, never one it still holds', async () => {
    const store = new StubAsksV2Store();
    const asks = withOneOff(store.view('vault'));
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
    const raised = await adapter.raise('f1', card('request1'));
    await adapter.close('f1', (raised as { id: AgendaId }).id, 'Ended');
    await adapter.sweep(async () => false);
    expect((await asks.find({ state: ['open'], limit: 10 })).rows).toEqual([]);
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
