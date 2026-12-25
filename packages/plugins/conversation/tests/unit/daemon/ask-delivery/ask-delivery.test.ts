import { describe, expect, test } from 'bun:test';
import { AskFerretGoneError, AskFerretStoppedError, AskNotTypedError } from '@ferretry/core-asks/contract/v2';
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

  test('not_found is "gone" ONLY when Ferrets says its roster is whole; a roster that is not whole (a damaged record) is an ordinary refusal, retried', async () => {
    const { api } = apiOf({ send: async () => err({ code: 'not_found', message: 'session not found' }) });
    await expect(askDeliveryOf(api, async () => true).send(FERRET, 'x', 's')).rejects.toBeInstanceOf(
      AskFerretGoneError,
    );
    for (const roster of [undefined, async () => false, async () => Promise.reject(new Error('unreadable'))]) {
      const failed = askDeliveryOf(api, roster).send(FERRET, 'x', 's');
      await expect(failed).rejects.toThrow('session not found');
      await failed.catch((e: unknown) => expect(e).not.toBeInstanceOf(AskFerretGoneError));
    }
  });

  test('any other code is never gone, even with a whole roster', async () => {
    const { api } = apiOf({
      send: async () => err({ code: 'send_refused', message: 'the ferret could not be revived: a money limit' }),
    });
    const failed = askDeliveryOf(api, async () => true).send(FERRET, 'x', 's');
    await expect(failed).rejects.toThrow('money limit');
    await failed.catch((e: unknown) => expect(e).not.toBeInstanceOf(AskFerretGoneError));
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

describe('a waiting answer never starts a ferret (mayStart: false)', () => {
  const states = (state: 'running' | 'stopped' | 'unknown', since?: string) => async () => ({
    state,
    ...(since === undefined ? {} : { since }),
  });

  test('a stopped ferret is a plain refusal and the send path is not touched at all', async () => {
    const { api, sent } = apiOf();
    const failed = askDeliveryOf(api, async () => true, states('stopped')).send(FERRET, 'x', 's', { mayStart: false });
    await expect(failed).rejects.toBeInstanceOf(AskFerretStoppedError);
    await failed.catch((e: unknown) => {
      expect(e).not.toBeInstanceOf(AskNotTypedError);
      expect(e).not.toBeInstanceOf(AskFerretGoneError);
    });
    expect(sent).toEqual([]);
  });

  test('a running ferret gets the message once', async () => {
    const { api, sent } = apiOf();
    await askDeliveryOf(api, async () => true, states('running')).send(FERRET, 'x', 's', { mayStart: false });
    expect(sent).toHaveLength(1);
  });

  test('an UNKNOWN ferret (the ferrets are still loading) never goes to the send path: a whole roster says gone, else the answer waits as a plain refusal', async () => {
    const { api, sent } = apiOf();
    await expect(
      askDeliveryOf(api, async () => true, states('unknown')).send(FERRET, 'x', 's', { mayStart: false }),
    ).rejects.toBeInstanceOf(AskFerretGoneError);
    for (const roster of [undefined, async () => false, async () => Promise.reject(new Error('unreadable'))]) {
      const failed = askDeliveryOf(api, roster, states('unknown')).send(FERRET, 'x', 's', { mayStart: false });
      await expect(failed).rejects.toThrow('still loading');
      await failed.catch((e: unknown) => {
        expect(e).not.toBeInstanceOf(AskFerretGoneError);
        expect(e).not.toBeInstanceOf(AskFerretStoppedError);
      });
    }
    expect(sent).toEqual([]);
  });

  test('no look (no reader, a reader that rejects, one that gives nothing) is NOT "stopped": a plain refusal, nothing sent, the item never says "stopped"', async () => {
    for (const reader of [undefined, async () => Promise.reject(new Error('unreadable')), async () => undefined]) {
      const { api, sent } = apiOf();
      const failed = askDeliveryOf(api, async () => true, reader as never).send(FERRET, 'x', 's', { mayStart: false });
      await expect(failed).rejects.toThrow('could not be looked up');
      await failed.catch((e: unknown) => {
        expect(e).not.toBeInstanceOf(AskFerretStoppedError);
        expect(e).not.toBeInstanceOf(AskFerretGoneError);
      });
      expect(sent).toEqual([]);
    }
  });

  test('M1b: a first-ten try does not start a ferret that was stopped AFTER the answer; one stopped BEFORE it (the answer wakes it) is started', async () => {
    const answeredAt = '2026-12-24T12:00:00.000Z';
    const { api, sent } = apiOf();
    const after = askDeliveryOf(api, async () => true, states('stopped', '2026-12-24T12:00:05.000Z'));
    await expect(after.send(FERRET, 'x', 's', { mayStart: true, answeredAt })).rejects.toBeInstanceOf(
      AskFerretStoppedError,
    );
    expect(sent).toEqual([]);
    const before = askDeliveryOf(api, async () => true, states('stopped', '2026-12-24T11:59:00.000Z'));
    await before.send(FERRET, 'x', 's', { mayStart: true, answeredAt });
    expect(sent).toHaveLength(1);
    // Running, unknown, or no time to compare: the send goes on (an unreadable look never blocks the first tries).
    for (const look of [states('running', '2026-12-24T12:00:05.000Z'), states('unknown'), states('stopped')]) {
      const again = apiOf();
      await askDeliveryOf(again.api, async () => true, look).send(FERRET, 'x', 's', { mayStart: true, answeredAt });
      expect(again.sent).toHaveLength(1);
    }
  });

  test('a try that may start (the first ten, or an old caller with no option) reads no state and sends', async () => {
    for (const options of [undefined, { mayStart: true }]) {
      const { api, sent } = apiOf();
      const reader = async (): Promise<never> => {
        throw new Error('read when it should not be');
      };
      await askDeliveryOf(api, async () => true, reader).send(FERRET, 'x', 's', options);
      expect(sent).toHaveLength(1);
    }
  });
});
