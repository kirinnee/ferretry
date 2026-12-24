import { describe, expect, test } from 'bun:test';
import { AskNotTypedError } from '@ferretry/core-asks/contract/v2';
import { err, ok } from '@ferretry/std';
import { askDeliveryOf } from '../../../../daemon/delivery/adapters/ask-delivery.ts';

const FERRET = 'abc12345' as never;

const apiOf = (over: Record<string, unknown> = {}) => {
  const sent: unknown[] = [];
  const api = {
    send: async (...args: unknown[]) => {
      sent.push(args);
      return ok({ ferret: FERRET, disposition: 'queued', sendId: 's1' });
    },
    sendRecord: async () => undefined,
    ...over,
  };
  return { api: api as never, sent };
};

describe('B3 R-0334 ask.delivery:ferret over Conversation', () => {
  test('types the answer as a queued, non-interrupting message under its send id, as the owner', async () => {
    const { api, sent } = apiOf();
    await askDeliveryOf(api).send(FERRET, 'yes, go', 'send-1');
    expect(sent).toEqual([[FERRET, { kind: 'owner' }, { message: 'yes, go', sendId: 'send-1' }]]);
  });

  test('files ride the SAME send: the ids go with the words, and a row without files is exactly as before', async () => {
    const { api, sent } = apiOf();
    await askDeliveryOf(api).send(FERRET, 'yes, go', 'send-1', [{ id: 'att_1', name: 'a.png' }]);
    expect(sent).toEqual([
      [FERRET, { kind: 'owner' }, { message: 'yes, go', sendId: 'send-1', attachmentIds: ['att_1'] }],
    ]);
  });

  test('a file that is really gone never holds the answer: the SAME send id goes again without it, naming it; the good file is kept unchanged', async () => {
    const gone = 'an attached file could not be handed to the agent: it could not be read';
    const sent: { message: string; sendId: string; attachmentIds?: string[] }[] = [];
    const api = {
      send: async (
        _f: unknown,
        _c: unknown,
        request: { message: string; sendId: string; attachmentIds?: string[] },
      ) => {
        sent.push(request);
        return sent.length === 1
          ? err({ code: 'attachment_hand_off', message: gone })
          : ok({ ferret: FERRET, disposition: 'queued', sendId: request.sendId });
      },
      sendRecord: async () => undefined,
    };
    const delivery = askDeliveryOf(api as never, undefined, async (_ferret, id) => (id === 'att_good' ? 'ok' : 'gone'));
    await delivery.send(FERRET, 'words', 'send-1', [
      { id: 'att_good', name: 'good.png' },
      { id: 'att_gone', name: 'gone.pdf' },
    ]);
    expect(sent.map(each => each.sendId)).toEqual(['send-1', 'send-1']);
    expect(sent[0]?.attachmentIds).toEqual(['att_good', 'att_gone']);
    expect(sent[1]?.attachmentIds).toEqual(['att_good']);
    expect(sent[1]?.message).toBe('words\n\n(a file could not be attached: gone.pdf)');
  });

  test('a refusal with every file readable (a transient write failure) drops NOTHING: no second send, the effect is retried unchanged', async () => {
    const sent: { sendId: string }[] = [];
    const api = {
      send: async (_f: unknown, _c: unknown, request: { sendId: string }) => {
        sent.push(request);
        return err({ code: 'attachment_hand_off', message: 'this ferret’s files cannot be written from here' });
      },
      sendRecord: async () => undefined,
    };
    const delivery = askDeliveryOf(api as never, undefined, async () => 'ok');
    await expect(delivery.send(FERRET, 'words', 'send-1', [{ id: 'att_1', name: 'a.png' }])).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  test('a gone file whose refusal is NOT the typed hand-off refusal never opens the fallback', async () => {
    const sent: unknown[] = [];
    const api = {
      send: async (_f: unknown, _c: unknown, request: unknown) => {
        sent.push(request);
        return err({ code: 'invalid', message: 'an attached file could not be handed to the agent: looks like it' });
      },
      sendRecord: async () => undefined,
    };
    const delivery = askDeliveryOf(api as never, undefined, async () => 'gone');
    await expect(delivery.send(FERRET, 'words', 'send-1', [{ id: 'att_x', name: 'x.png' }])).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  test('one file proven gone and one that could not be read right now: the answer WAITS unchanged (no second send)', async () => {
    const sent: { message: string; attachmentIds?: string[] }[] = [];
    const api = {
      send: async (_f: unknown, _c: unknown, request: { message: string; attachmentIds?: string[] }) => {
        sent.push(request);
        return sent.length === 1
          ? err({ code: 'invalid', message: 'could not be read' })
          : ok({ ferret: FERRET, disposition: 'queued' });
      },
      sendRecord: async () => undefined,
    };
    const delivery = askDeliveryOf(api as never, undefined, async (_ferret, id) =>
      id === 'att_gone' ? 'gone' : 'unknown',
    );
    await expect(
      delivery.send(FERRET, 'words', 'send-1', [
        { id: 'att_gone', name: 'gone.pdf' },
        { id: 'att_busy', name: 'busy.png' },
      ]),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  test('held means the bytes are there: a manifest alone, or a file that could not be checked, is not held', async () => {
    const delivery = askDeliveryOf(
      apiOf().api,
      async (_ferret, id) => ({ id, filename: `${id}.png` }),
      async (_ferret, id) => (id === 'att_ok' ? 'ok' : id === 'att_gone' ? 'gone' : 'unknown'),
    );
    expect(await delivery.files?.(FERRET, ['att_ok', 'att_gone', 'att_busy'])).toEqual([
      { id: 'att_ok', name: 'att_ok.png' },
    ]);
  });

  test('the files a ferret holds come back by id and name; an id it does not hold is left out', async () => {
    const delivery = askDeliveryOf(apiOf().api, async (_ferret, id) => {
      if (id !== 'att_1') throw new Error('not here');
      return { id, filename: 'a.png' };
    });
    expect(await delivery.files?.(FERRET, ['att_1', 'att_2'])).toEqual([{ id: 'att_1', name: 'a.png' }]);
  });

  test('a draft in the way, or a ferret still starting, is "not typed, retry"', async () => {
    for (const code of ['composer_occupied', 'session_launching']) {
      const { api } = apiOf({ send: async () => err({ code, message: 'busy' }) });
      await expect(askDeliveryOf(api).send(FERRET, 'x', 's')).rejects.toBeInstanceOf(AskNotTypedError);
    }
  });

  test('any other refusal is a plain error, not a retry', async () => {
    const { api } = apiOf({ send: async () => err({ code: 'not_found', message: 'no such ferret' }) });
    const failed = askDeliveryOf(api).send(FERRET, 'x', 's');
    await expect(failed).rejects.toThrow('no such ferret');
    await failed.catch((e: unknown) => expect(e).not.toBeInstanceOf(AskNotTypedError));
  });

  test('the queue owns ordering, so the composer reads empty', async () => {
    expect(await askDeliveryOf(apiOf().api).composer?.(FERRET)).toBe('empty');
  });

  test('a receipt follows the send ledger: delivered, pending, failed', async () => {
    const at = (fate: string, unaccountedReason?: string) =>
      askDeliveryOf(apiOf({ sendRecord: async () => ({ fate, unaccountedReason }) }).api).receipt?.(FERRET, 's');
    expect(await at('delivered')).toEqual({ state: 'delivered' });
    expect(await at('accepted')).toEqual({ state: 'pending' });
    expect(await at('queued')).toEqual({ state: 'pending' });
    expect(await at('timed_out')).toEqual({ state: 'failed', reason: 'timed_out' });
    expect(await at('unaccounted', 'ferret_ended')).toEqual({ state: 'failed', reason: 'ferret_ended' });
    expect(await at('cancelled')).toEqual({ state: 'failed', reason: 'cancelled' });
    expect(await askDeliveryOf(apiOf().api).receipt?.(FERRET, 's')).toEqual({ state: 'pending' });
  });
});
