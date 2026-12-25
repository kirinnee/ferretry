import { describe, expect, test } from 'bun:test';
import { HandOverSender, MAX_ATTEMPTS, backoffMs } from '../../../daemon/adapters/hand-over-send.ts';
import { sendIdOf } from '../../../daemon/adapters/messages.ts';

const FERRET = 'aniya-1';
const KEY = 'work-next:F5:1';
const ACCEPTED = '2026-12-20T10:00:00.000Z';

interface Entry {
  fate: string;
  withdrawn?: true;
  attempt?: number;
  fateAt?: string;
  attemptAt?: string;
  acceptedAt: string;
}

/** A Conversation that keeps one send record and counts what was sent and retried. */
const conversation = (
  options: { record?: Entry; refuse?: string; retried?: Entry; throws?: 'send' | 'record' | 'retry' } = {},
) => {
  const calls = {
    sends: [] as { id: string; request: { sendId: string; message: string }; caller: unknown }[],
    retries: [] as string[],
  };
  let record = options.record;
  const api = {
    send: async (id: string, caller: unknown, request: { sendId: string; message: string }) => {
      if (options.throws === 'send') throw new Error('the mailbox is down');
      calls.sends.push({ id, request, caller });
      if (options.refuse !== undefined) return { ok: false as const, error: { code: options.refuse, message: 'no' } };
      record ??= { fate: 'accepted', acceptedAt: ACCEPTED };
      return { ok: true as const, value: { disposition: 'delivered' } };
    },
    sendRecord: async () => {
      if (options.throws === 'record') throw new Error('the ledger is unreadable');
      return record;
    },
    retrySend: async (_id: string, sendId: string) => {
      if (options.throws === 'retry') throw new Error('the mailbox is down');
      calls.retries.push(sendId);
      if (options.refuse !== undefined) return { ok: false as const, error: { code: options.refuse, message: 'no' } };
      record = options.retried ?? { fate: 'accepted', acceptedAt: ACCEPTED };
      return { ok: true as const, value: record };
    },
  };
  return { api: api as never, calls };
};

const sender = (api: unknown) => {
  const said: string[] = [];
  return { sender: new HandOverSender(() => api as never, { warn: message => said.push(message) }), said };
};

describe('the hand-over message of a unit’s next step: a thin port over the Mailbox ledger', () => {
  test('is sent STRAIGHT to the helper as one durable send named by its key, and a new send is pending until Ferrets proves it', async () => {
    const { api, calls } = conversation();
    expect(await sender(api).sender.send(FERRET, 'take F5', KEY)).toEqual({ fate: 'pending' });
    expect(calls.sends).toHaveLength(1);
    expect(calls.sends[0]?.id).toBe(FERRET);
    expect(calls.sends[0]?.request.sendId).toBe(sendIdOf(KEY));
    expect(calls.sends[0]?.request.message).toBe('take F5');
    expect(calls.sends[0]?.caller).toEqual({ kind: 'board' });
  });

  test('reads the fate Ferrets recorded: delivered ends it, accepted and queued are pending, none is none', async () => {
    for (const [fate, expected] of [
      ['delivered', { fate: 'delivered' }],
      ['accepted', { fate: 'pending' }],
      ['queued', { fate: 'pending' }],
    ] as const) {
      const { api } = conversation({ record: { fate, acceptedAt: ACCEPTED } });
      expect(await sender(api).sender.record(FERRET, KEY)).toEqual(expected);
    }
    expect(await sender(conversation().api).sender.record(FERRET, KEY)).toEqual({ fate: 'none' });
  });

  test('a failed fate carries the instant the LEDGER’s own backoff allows the next retry, from its last attempt', async () => {
    for (const fate of ['unaccounted', 'timed_out', 'cancelled']) {
      const attemptAt = '2026-12-20T10:05:00.000Z';
      const { api } = conversation({ record: { fate, attempt: 2, attemptAt, acceptedAt: ACCEPTED } });
      expect(await sender(api).sender.record(FERRET, KEY)).toEqual({
        fate: 'failed',
        retryAt: Date.parse(attemptAt) + backoffMs(2),
      });
    }
    const first = conversation({
      record: { fate: 'timed_out', fateAt: '2026-12-20T10:01:00.000Z', acceptedAt: ACCEPTED },
    });
    expect(await sender(first.api).sender.record(FERRET, KEY)).toEqual({
      fate: 'failed',
      retryAt: Date.parse('2026-12-20T10:01:00.000Z') + backoffMs(1),
    });
    const bare = conversation({ record: { fate: 'unaccounted', acceptedAt: ACCEPTED } });
    expect(await sender(bare.api).sender.record(FERRET, KEY)).toEqual({
      fate: 'failed',
      retryAt: Date.parse(ACCEPTED) + backoffMs(1),
    });
  });

  test('the backoff doubles from a minute, and the attempts are the ledger’s: the MAX-th failed attempt is exhausted', async () => {
    expect([1, 2, 3].map(backoffMs)).toEqual([60_000, 120_000, 240_000]);
    const { api } = conversation({ record: { fate: 'timed_out', attempt: MAX_ATTEMPTS, acceptedAt: ACCEPTED } });
    expect(await sender(api).sender.record(FERRET, KEY)).toEqual({ fate: 'exhausted' });
  });

  test('Conversation off, or a ledger that cannot be read, is UNKNOWN: never none, so nothing is sent again or given up on', async () => {
    const off = new HandOverSender(() => undefined, { warn: () => undefined });
    expect(await off.record(FERRET, KEY)).toEqual({ fate: 'unknown' });
    expect(await off.send(FERRET, 'x', KEY)).toEqual({ fate: 'unknown' });
    expect(await off.retrySend(FERRET, KEY)).toEqual({ fate: 'unknown' });
    const { api } = conversation({ throws: 'record' });
    const { sender: broken, said } = sender(api);
    expect(await broken.record(FERRET, KEY)).toEqual({ fate: 'unknown' });
    expect(said[0]).toContain('could not be read');
  });

  test('a ferret the Mailbox cannot find, or whose id is no id, can never be reached: exhausted', async () => {
    const { api } = conversation({ refuse: 'not_found' });
    expect(await sender(api).sender.send(FERRET, 'x', KEY)).toEqual({ fate: 'exhausted' });
    expect(await sender(api).sender.retrySend(FERRET, KEY)).toEqual({ fate: 'exhausted' });
    for (const call of [
      (each: HandOverSender) => each.record('NOT AN ID', KEY),
      (each: HandOverSender) => each.send('NOT AN ID', 'x', KEY),
      (each: HandOverSender) => each.retrySend('NOT AN ID', KEY),
    ])
      expect(await call(sender(conversation().api).sender)).toEqual({ fate: 'exhausted' });
  });

  test("a send taken back before its key was typed (accepted + withdrawn) is 'none': paced and given up on, never a wait without end", async () => {
    const { api } = conversation({ record: { fate: 'accepted', withdrawn: true, acceptedAt: ACCEPTED } });

    expect(await sender(api).sender.record(FERRET, KEY)).toEqual({ fate: 'none' });
  });

  test('a send that threw is read back from the ledger, which says what really happened (the same key is one message)', async () => {
    const { api } = conversation({ throws: 'send' });
    const { sender: broken, said } = sender(api);
    expect(await broken.send(FERRET, 'x', KEY)).toEqual({ fate: 'none' });
    expect(said[0]).toContain('was not sent');
  });

  test("a hand-over to a stopped helper is refused (the Board never starts one): it leaves no record, which is 'none' — paced and given up on by the reconciler, never a wait without end", async () => {
    const { api, calls } = conversation({ refuse: 'send_refused' });
    const { sender: refused, said } = sender(api);

    expect(await refused.send(FERRET, 'take F5', KEY)).toEqual({ fate: 'none' });
    expect(calls.sends[0]?.caller).toEqual({ kind: 'board' });
    expect(said).toEqual([]);
  });

  test('a retry asks the Mailbox to retry the SAME send, and answers what the ledger says afterwards; a throw reads back too', async () => {
    const { api, calls } = conversation({ record: { fate: 'timed_out', attempt: 1, acceptedAt: ACCEPTED } });
    expect(await sender(api).sender.retrySend(FERRET, KEY)).toEqual({ fate: 'pending' });
    expect(calls.retries).toEqual([sendIdOf(KEY)]);
    const { api: down } = conversation({ record: { fate: 'accepted', acceptedAt: ACCEPTED }, throws: 'retry' });
    const { sender: broken, said } = sender(down);
    expect(await broken.retrySend(FERRET, KEY)).toEqual({ fate: 'pending' });
    expect(said[0]).toContain('retry');
  });
});
