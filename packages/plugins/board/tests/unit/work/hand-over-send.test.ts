import { describe, expect, test } from 'bun:test';
import { HandOverSender, MAX_ATTEMPTS } from '../../../daemon/adapters/hand-over-send.ts';

const FERRET = 'aniya-1';
const KEY = 'work-next:F5:0';
const ACCEPTED = '2026-12-20T10:00:00.000Z';

interface Entry {
  fate: string;
  attempt?: number;
  fateAt?: string;
  attemptAt?: string;
  acceptedAt: string;
}

/** A Conversation that keeps one send record and counts what was sent and retried. */
const conversation = (options: { record?: Entry; refuse?: string; retried?: Entry } = {}) => {
  const calls = {
    sends: [] as { id: string; request: { sendId: string; message: string }; caller: unknown }[],
    retries: 0,
  };
  let record = options.record;
  const api = {
    send: async (id: string, caller: unknown, request: { sendId: string; message: string }) => {
      calls.sends.push({ id, request, caller });
      if (options.refuse !== undefined) return { ok: false as const, error: { code: options.refuse, message: 'no' } };
      record ??= { fate: 'accepted', acceptedAt: ACCEPTED };
      return { ok: true as const, value: { disposition: 'delivered' } };
    },
    sendRecord: async () => record,
    retrySend: async () => {
      calls.retries += 1;
      record = options.retried ?? { fate: 'accepted', acceptedAt: ACCEPTED };
      return { ok: true as const, value: record };
    },
  };
  return { api: api as never, calls };
};

const AT = Date.parse('2026-12-20T10:10:00.000Z');
const sender = (api: unknown, now = AT) => {
  const said: string[] = [];
  return {
    sender: new HandOverSender(
      () => api as never,
      () => now,
      { warn: message => said.push(message) },
    ),
    said,
  };
};

describe('the hand-over message of a unit’s next step (E6h item 7)', () => {
  test('is sent STRAIGHT to the helper as one durable send named by its key, and a new send is pending until Ferrets proves it', async () => {
    const { api, calls } = conversation();
    expect(await sender(api).sender.send(FERRET, 'take F5', KEY)).toBe('pending');
    expect(calls.sends).toHaveLength(1);
    expect(calls.sends[0]?.id).toBe(FERRET);
    expect(calls.sends[0]?.request.sendId).toBe(KEY);
    expect(calls.sends[0]?.caller).toEqual({ kind: 'owner' });
  });

  test('reads the fate Ferrets recorded: delivered ends it, accepted and queued are pending, a failed fate is failed, none is none', async () => {
    for (const [fate, expected] of [
      ['delivered', 'delivered'],
      ['accepted', 'pending'],
      ['queued', 'pending'],
      ['unaccounted', 'failed'],
      ['timed_out', 'failed'],
      ['cancelled', 'failed'],
    ] as const) {
      const { api } = conversation({ record: { fate, acceptedAt: ACCEPTED } });
      expect(await sender(api).sender.fateOf(FERRET, KEY)).toBe(expected);
    }
    expect(await sender(conversation().api).sender.fateOf(FERRET, KEY)).toBe('none');
  });

  test('a helper Ferrets cannot find is gone, any other refusal is failed, and a thrown send is said and failed', async () => {
    expect(await sender(conversation({ refuse: 'not_found' }).api).sender.send(FERRET, 'm', KEY)).toBe('gone');
    expect(await sender(conversation({ refuse: 'busy' }).api).sender.send(FERRET, 'm', KEY)).toBe('failed');
    const thrown = sender({
      send: async () => {
        throw new Error('boom');
      },
    });
    expect(await thrown.sender.send(FERRET, 'm', KEY)).toBe('failed');
    expect(thrown.said[0]).toContain('boom');
    expect(await sender(conversation().api).sender.send('not a ferret id !', 'm', KEY)).toBe('gone');
  });

  test('with Conversation off the message is held, said, and read as failed: it is retried when Conversation is back', async () => {
    let api: unknown;
    const send = new HandOverSender(
      () => api as never,
      () => AT,
      { warn: () => undefined },
    );
    expect(await send.send(FERRET, 'm', KEY)).toBe('failed');
    const restored = conversation();
    api = restored.api;
    expect(await send.retry(FERRET, KEY, { message: 'm', act: async effect => await effect() })).toBe('pending');
    expect(restored.calls.sends.map(each => each.request)).toEqual([{ message: 'm', sendId: KEY }]);
  });

  test('a retry waits out its backoff, then asks the Mailbox once; a delivered or pending send is never retried', async () => {
    const failed = { fate: 'unaccounted', attempt: 1, attemptAt: '2026-12-20T10:09:30.000Z', acceptedAt: ACCEPTED };
    const early = conversation({ record: failed });
    expect(await sender(early.api).sender.retry(FERRET, KEY)).toBe('failed');
    expect(early.calls.retries).toBe(0);
    const due = conversation({ record: failed });
    expect(await sender(due.api, AT + 120_000).sender.retry(FERRET, KEY)).toBe('pending');
    expect(due.calls.retries).toBe(1);
    const delivered = conversation({ record: { fate: 'delivered', acceptedAt: ACCEPTED } });
    expect(await sender(delivered.api, AT + 9e9).sender.retry(FERRET, KEY)).toBe('delivered');
    const pending = conversation({ record: { fate: 'queued', acceptedAt: ACCEPTED } });
    expect(await sender(pending.api, AT + 9e9).sender.retry(FERRET, KEY)).toBe('pending');
    expect(delivered.calls.retries + pending.calls.retries).toBe(0);
    expect(await sender(conversation().api).sender.retry(FERRET, KEY)).toBe('failed');
  });

  test('a send that failed the most times allowed is given up on: gone, never retried again', async () => {
    const spent = conversation({
      record: { fate: 'timed_out', attempt: MAX_ATTEMPTS, attemptAt: '2026-12-20T09:00:00.000Z', acceptedAt: ACCEPTED },
    });
    expect(await sender(spent.api).sender.retry(FERRET, KEY)).toBe('gone');
    expect(spent.calls.retries).toBe(0);
  });

  test('a retry that Ferrets refuses reads as failed (or gone when the helper is not found); one that delivers reads delivered', async () => {
    const failed = { fate: 'unaccounted', attempt: 1, attemptAt: '2026-12-20T09:00:00.000Z', acceptedAt: ACCEPTED };
    const delivers = conversation({ record: failed, retried: { fate: 'delivered', acceptedAt: ACCEPTED } });
    expect(await sender(delivers.api).sender.retry(FERRET, KEY)).toBe('delivered');
    const again = conversation({ record: failed, retried: { fate: 'timed_out', acceptedAt: ACCEPTED } });
    expect(await sender(again.api).sender.retry(FERRET, KEY)).toBe('failed');
    const refused = (code: string) => ({
      sendRecord: async () => failed,
      retrySend: async () => ({ ok: false as const, error: { code, message: 'no' } }),
    });
    expect(await sender(refused('not_found')).sender.retry(FERRET, KEY)).toBe('gone');
    expect(await sender(refused('busy')).sender.retry(FERRET, KEY)).toBe('failed');
  });
});
