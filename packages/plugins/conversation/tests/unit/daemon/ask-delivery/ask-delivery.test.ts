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
    queue: async () => ({ messages: [] }),
    ...over,
  };
  return { api: api as never, sent };
};

describe('B3 R-0334 ask.delivery:ferret over Conversation', () => {
  test('types the answer as a queued, non-interrupting message under its send id, as the owner', async () => {
    const { api, sent } = apiOf();
    await askDeliveryOf(api).send(FERRET, 'yes, go', 'send-1');
    // Asks names itself: the delivery's words ("[answer to ^A5 …]") are not what the owner typed.
    expect(sent).toEqual([[FERRET, { kind: 'owner', feature: 'Asks' }, { message: 'yes, go', sendId: 'send-1' }]]);
  });

  test("another ferret's words go as that ferret's message, never as the owner's", async () => {
    const { api, sent } = apiOf();
    await askDeliveryOf(api, undefined, async () => ({ state: 'running' })).send(FERRET, 'the gate?', 'send-1', {
      mayStart: false,
      from: 'helper01',
    });
    expect(sent).toEqual([
      [FERRET, { kind: 'ferret', ferret: 'helper01' }, { message: 'the gate?', sendId: 'send-1', label: 'action' }],
    ]);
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
    const ACCEPTED = '2026-12-24T12:00:00.000Z';
    const at = (fate: string, unaccountedReason?: string) =>
      askDeliveryOf(
        apiOf({ sendRecord: async () => ({ fate, unaccountedReason, acceptedAt: ACCEPTED }) }).api,
        undefined,
        undefined,
        () => Date.parse(ACCEPTED) + 11 * 60_000,
      ).receipt?.(FERRET, 's');
    expect(await at('delivered')).toEqual({ state: 'delivered' });
    expect(await at('accepted')).toEqual({ state: 'pending' });
    expect(await at('queued')).toEqual({ state: 'pending' });
    expect(await at('timed_out')).toEqual({ state: 'failed', reason: 'timed_out' });
    expect(await at('unaccounted', 'ferret_ended')).toEqual({ state: 'failed', reason: 'ferret_ended' });
    // Every unproven landing is said after ten minutes, whatever its reason (the next test holds the first ten).
    expect(await at('unaccounted', 'landing_unconfirmed')).toEqual({ state: 'failed', reason: 'landing_unconfirmed' });
    expect(await at('unaccounted', 'typed_not_submitted')).toEqual({ state: 'failed', reason: 'typed_not_submitted' });
    expect(await at('cancelled')).toEqual({ state: 'failed', reason: 'cancelled' });
    expect(await askDeliveryOf(apiOf().api).receipt?.(FERRET, 's')).toEqual({ state: 'pending' });
  });

  test('with nothing typed, the QUEUE says where the answer is: waiting or failed is pending (a failed one is sent again under a new id), cancelled is an end', async () => {
    const queued = (state: string) =>
      askDeliveryOf(apiOf({ queue: async () => ({ messages: [{ id: 's', state }] }) }).api).receipt?.(FERRET, 's');
    expect(await queued('queued')).toEqual({ state: 'pending' });
    expect(await queued('failed')).toEqual({ state: 'pending' });
    expect(await queued('cancelled')).toEqual({ state: 'failed', reason: 'cancelled' });
    // A queue that cannot be read proves nothing: pending, never delivered.
    const broken = apiOf({
      queue: async () => {
        throw new Error('no queue');
      },
    });
    expect(await askDeliveryOf(broken.api).receipt?.(FERRET, 's')).toEqual({ state: 'pending' });
  });
});

describe('a waiting answer never starts a ferret (mayStart: false)', () => {
  const states = (state: 'running' | 'stopped' | 'unknown', since?: string, cause?: string) => async () => ({
    state,
    ...(since === undefined ? {} : { since }),
    ...(cause === undefined ? {} : { cause }),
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
    const after = askDeliveryOf(api, async () => true, states('stopped', '2026-12-24T12:00:05.000Z', 'stopped'));
    await expect(after.send(FERRET, 'x', 's', { mayStart: true, answeredAt })).rejects.toBeInstanceOf(
      AskFerretStoppedError,
    );
    expect(sent).toEqual([]);
    const before = askDeliveryOf(api, async () => true, states('stopped', '2026-12-24T11:59:00.000Z', 'stopped'));
    await before.send(FERRET, 'x', 's', { mayStart: true, answeredAt });
    expect(sent).toHaveLength(1);
    // Running, no time to compare, or a stop that is NOT a decision (a start that failed, no cause): the send goes on.
    for (const look of [
      states('running', '2026-12-24T12:00:05.000Z'),
      states('stopped'),
      states('stopped', '2026-12-24T12:00:05.000Z', 'start_failed'),
      states('stopped', '2026-12-24T12:00:05.000Z'),
    ]) {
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

describe("three refusals and a failed start, through the REAL adapter, over three hours (the drainer's rule driven by hand)", () => {
  const ANSWERED = '2026-12-24T12:00:00.000Z';
  const BEFORE = '2026-12-24T11:00:00.000Z';
  type Record = { state: 'running' | 'stopped'; since: string; cause?: string };

  /**
   * One answer and one ferret: `tries` drives `askDeliveryOf` as the drainer does (try n gets `mayStart` for n <= 10 and the answer's time, then
   * mayStart false; the wait is 5 s doubling to 5 minutes) until `ms` have passed. `send` is what the send path answers (it may change the record).
   */
  function scene(record: Record, send: (at: number) => unknown) {
    let clock = 0;
    const calls: number[] = [];
    const typed: string[] = [];
    const api = {
      send: async (_f: unknown, _c: unknown, request: { sendId: string }) => {
        calls.push(clock);
        const answer = send(clock) as { ok: boolean };
        if (answer.ok) typed.push(request.sendId);
        return answer;
      },
      sendRecord: async () => undefined,
    };
    const delivery = askDeliveryOf(
      api as never,
      async () => true,
      async () => ({
        state: record.state,
        since: record.since,
        ...(record.cause === undefined ? {} : { cause: record.cause }),
      }),
    );
    const errors: unknown[] = [];
    const tries = async (ms: number, onTry?: (n: number, at: number) => void): Promise<void> => {
      let wait = 5_000;
      for (let n = 1; clock <= ms; n += 1) {
        onTry?.(n, clock);
        try {
          await delivery.send(
            FERRET,
            'yes',
            'deliver:an_1',
            n <= 10 ? { mayStart: true, answeredAt: ANSWERED } : { mayStart: false },
          );
          errors.push(undefined);
          return;
        } catch (error) {
          errors.push(error);
        }
        clock += wait;
        wait = Math.min(300_000, wait * 2);
      }
    };
    return { calls, typed, errors, tries, record };
  }

  const HOURS = 3 * 60 * 60_000;
  const refusal = (message: string) => err({ code: 'send_refused', message });

  for (const [name, message] of [
    ['folder away (refused before anything is written)', 'the ferret could not be started: its folder is not there'],
    [
      'a refusing decision (money, or the Warden for a full login)',
      'the ferret could not be revived: the loop is over its money limit',
    ],
  ] as const) {
    test(`${name}: only the first ten tries reach the send path, the first try already says "stopped", nothing after the tenth; it arrives ONCE when the ferret runs`, async () => {
      const record: Record = { state: 'stopped', since: BEFORE, cause: 'stopped' };
      const s = scene(record, () => refusal(message));
      await s.tries(HOURS);
      expect(s.calls).toHaveLength(10);
      expect(s.typed).toEqual([]);
      expect(s.errors[0]).toBeInstanceOf(AskFerretStoppedError);
      expect((s.errors[0] as Error).message).toBe(message);
      expect(s.errors.every(error => error instanceof AskFerretStoppedError)).toBe(true);
      // Somebody starts the ferret by another way: the next try finds it running and the answer arrives once.
      record.state = 'running';
      const running = scene(record, () => ok({ ferret: FERRET, disposition: 'queued', sendId: 'deliver:an_1' }));
      await running.tries(HOURS);
      expect(running.typed).toEqual(['deliver:an_1']);
    });
  }

  test('a login that ENDED: each failed start sets the state time anew, and still the first ten tries all reach the send path; from the eleventh none', async () => {
    const record: Record = { state: 'stopped', since: BEFORE, cause: 'stopped' };
    const s = scene(record, at => {
      record.since = new Date(Date.parse(ANSWERED) + at + 1_000).toISOString();
      record.cause = 'start_failed';
      return refusal('the login has ended');
    });
    await s.tries(HOURS);
    expect(s.calls).toHaveLength(10);
    expect(s.errors[0]).toBeInstanceOf(AskFerretStoppedError);
    expect(s.typed).toEqual([]);
  });

  test('a login that ended, GOOD AGAIN after two minutes: the ferret is started by a later try and gets the answer ONCE', async () => {
    const record: Record = { state: 'stopped', since: BEFORE, cause: 'stopped' };
    const s = scene(record, at => {
      if (at < 120_000) {
        record.since = new Date(Date.parse(ANSWERED) + at + 1_000).toISOString();
        record.cause = 'start_failed';
        return refusal('the login has ended');
      }
      record.state = 'running';
      return ok({ ferret: FERRET, disposition: 'revived', sendId: 'deliver:an_1' });
    });
    await s.tries(HOURS);
    expect(s.typed).toEqual(['deliver:an_1']);
    expect(s.calls.length).toBeGreaterThan(2);
    expect(s.calls.length).toBeLessThanOrEqual(10);
    expect(s.errors.at(-1)).toBeUndefined();
  });

  test('a login that ended, then the OWNER stops the ferret (a decision after the answer): never started again, the send path is not touched', async () => {
    const record: Record = { state: 'stopped', since: BEFORE, cause: 'stopped' };
    const s = scene(record, () => refusal('the login has ended'));
    await s.tries(30_000, n => {
      if (n === 3) {
        record.since = new Date(Date.parse(ANSWERED) + 60_000).toISOString();
        record.cause = 'stopped';
      }
    });
    // Tries 1 and 2 reached the send path (the ferret was stopped before the answer); from the stop after the answer none.
    expect(s.calls).toHaveLength(2);
    expect(s.typed).toEqual([]);
    const later = scene(record, () => refusal('the login has ended'));
    await later.tries(HOURS);
    expect(later.calls).toEqual([]);
    expect(later.errors.every(error => error instanceof AskFerretStoppedError)).toBe(true);
  });

  test('a ferret that RUNS on a full login is another path: the send is accepted and nothing here refuses', async () => {
    const record: Record = { state: 'running', since: BEFORE };
    const s = scene(record, () => ok({ ferret: FERRET, disposition: 'queued', sendId: 'deliver:an_1' }));
    await s.tries(HOURS);
    expect(s.typed).toEqual(['deliver:an_1']);
    expect(s.calls).toHaveLength(1);
  });

  test('the record cannot be read within the first ten tries: that try is a plain refusal, nothing is sent, and it is looked at again', async () => {
    const api = {
      send: async () => ok({ ferret: FERRET, disposition: 'queued', sendId: 's' }),
      sendRecord: async () => undefined,
    };
    let readable = false;
    const delivery = askDeliveryOf(
      api as never,
      async () => true,
      async () => {
        if (!readable) throw new Error('roster busy');
        return { state: 'running' as const };
      },
    );
    const failed = delivery.send(FERRET, 'x', 'deliver:an_1', { mayStart: true, answeredAt: ANSWERED });
    await expect(failed).rejects.toThrow('could not be looked up');
    await failed.catch((e: unknown) => {
      expect(e).not.toBeInstanceOf(AskFerretStoppedError);
      expect(e).not.toBeInstanceOf(AskFerretGoneError);
    });
    readable = true;
    await delivery.send(FERRET, 'x', 'deliver:an_1', { mayStart: true, answeredAt: ANSWERED });
  });
});

describe("the mailbox's next id (the queue and the ledger are the memory)", () => {
  const message = (id: string, state: string, extra: Record<string, unknown> = {}) => ({ id, state, ...extra });
  const sentIds = (sent: unknown[]) => sent.map(args => (args as [unknown, unknown, { sendId: string }])[2].sendId);

  test('a failed message with nothing typed goes again under ~2, ~3 (read from the queue, so a restart counts the same)', async () => {
    const queue = { messages: [message('s', 'failed'), message('s~2', 'failed')] };
    const { api, sent } = apiOf({ queue: async () => queue });
    await askDeliveryOf(api).send(FERRET, 'x', 's');
    expect(sentIds(sent)).toEqual(['s~3']);
  });

  test('a message that typed anything (a ledger row not taken back), waits, or was cancelled is never sent again, under any id', async () => {
    for (const [name, over] of [
      [
        'typed',
        { queue: async () => ({ messages: [message('s', 'failed')] }), sendRecord: async () => ({ fate: 'accepted' }) },
      ],
      ['waiting', { queue: async () => ({ messages: [message('s', 'queued')] }) }],
      ['cancelled', { queue: async () => ({ messages: [message('s', 'cancelled')] }) }],
      ['typing', { queue: async () => ({ messages: [message('s', 'typing')] }) }],
      ['unconfirmed', { queue: async () => ({ messages: [message('s', 'unconfirmed')] }) }],
    ] as const) {
      const { api, sent } = apiOf(over);
      await askDeliveryOf(api).send(FERRET, 'x', 's');
      expect([name, sent]).toEqual([name, []]);
    }
  });

  test('a message delivered inside a combined turn has no row of its own: the ledger answers it by deliveredAs, so it is typed, and gets no new id', async () => {
    const { api, sent } = apiOf({
      queue: async () => ({ messages: [message('s', 'delivered', { deliveredAs: 'lead' })] }),
      sendRecord: async (_f: unknown, id: string) => (id === 's' ? { fate: 'delivered' } : undefined),
    });
    await askDeliveryOf(api).send(FERRET, 'x', 's');
    expect(sent).toEqual([]);
    expect(await askDeliveryOf(api).receipt?.(FERRET, 's')).toEqual({ state: 'delivered' });
  });

  test('a withdrawn row with the message failed in the queue is nothing typed: the next id', async () => {
    const { api, sent } = apiOf({
      queue: async () => ({ messages: [message('s', 'failed')] }),
      sendRecord: async (_f: unknown, id: string) => (id === 's' ? { fate: 'accepted', withdrawn: true } : undefined),
    });
    await askDeliveryOf(api).send(FERRET, 'x', 's');
    expect(sentIds(sent)).toEqual(['s~2']);
  });

  test('a typed answer the owner RETRIED from the chat stands under the retry: what the child is, the answer is', async () => {
    const queue = { messages: [message('s', 'failed'), message('child', 'delivered', { retryOf: 's' })] };
    const records: Record<string, unknown> = { s: { fate: 'timed_out' }, child: { fate: 'delivered' } };
    const { api, sent } = apiOf({
      queue: async () => queue,
      sendRecord: async (_f: unknown, id: string) => records[id],
    });
    const delivery = askDeliveryOf(api);
    await delivery.send(FERRET, 'x', 's');
    expect(sent).toEqual([]);
    expect(await delivery.receipt?.(FERRET, 's')).toEqual({ state: 'delivered' });
  });

  test('a queue that cannot be read: the first id is tried (as before), and the receipt says only "pending"', async () => {
    const { api, sent } = apiOf({
      queue: async () => {
        throw new Error('no queue');
      },
    });
    await askDeliveryOf(api).send(FERRET, 'x', 's');
    expect(sentIds(sent)).toEqual(['s']);
  });

  test('a refusal that says the answer WAS typed (unconfirmed) never makes the "stopped" class, even with the ferret stopped', async () => {
    const { api } = apiOf({ send: async () => err({ code: 'unconfirmed', message: 'typed, not confirmed' }) });
    const failed = askDeliveryOf(
      api,
      async () => true,
      async () => ({ state: 'stopped' as const }),
    ).send(FERRET, 'x', 's');
    await expect(failed).rejects.toThrow('typed, not confirmed');
    await failed.catch((e: unknown) => expect(e).not.toBeInstanceOf(AskFerretStoppedError));
  });
});

describe('an unproven landing is pending for ten minutes after it was accepted, then said (one rule for every reason)', () => {
  const ACCEPTED = '2026-12-24T12:00:00.000Z';
  const at = (minutes: number, record: Record<string, unknown>) =>
    askDeliveryOf(
      apiOf({ sendRecord: async () => ({ acceptedAt: ACCEPTED, ...record }) }).api,
      undefined,
      undefined,
      () => Date.parse(ACCEPTED) + minutes * 60_000,
    ).receipt?.(FERRET, 's');

  test('at 1 minute pending, proven at 2 minutes = delivered (no line), at 11 minutes unproven = failed', async () => {
    for (const reason of [
      'revive_unconfirmed',
      'transcript_unreadable',
      'blocked_by_prompt',
      'pane_unreadable',
      'timeout',
      'landing_unconfirmed',
      'typed_not_submitted',
    ]) {
      expect(await at(1, { fate: 'unaccounted', unaccountedReason: reason })).toEqual({ state: 'pending' });
      expect(await at(2, { fate: 'delivered' })).toEqual({ state: 'delivered' });
      expect(await at(11, { fate: 'unaccounted', unaccountedReason: reason })).toEqual({ state: 'failed', reason });
    }
  });
});

describe('a send nothing was ever typed for (timed_out + ferret_ended) is NOT typed: its id is spent, with or without a message in the queue', () => {
  const spent = { fate: 'timed_out', unaccountedReason: 'ferret_ended', acceptedAt: '2026-12-24T12:00:00.000Z' };
  const sentIds = (sent: unknown[]) => sent.map(args => (args as [unknown, unknown, { sendId: string }])[2].sendId);

  test('the answer goes again under the next id (the mailbox would answer "ok" under the old one), and the receipt is pending', async () => {
    for (const messages of [[], [{ id: 's', state: 'delivered' }], [{ id: 's', state: 'failed' }]]) {
      const { api, sent } = apiOf({
        queue: async () => ({ messages }),
        sendRecord: async (_f: unknown, id: string) => (id === 's' ? spent : undefined),
      });
      const delivery = askDeliveryOf(api);
      await delivery.send(FERRET, 'x', 's');
      expect(sentIds(sent)).toEqual(['s~2']);
      expect(await delivery.receipt?.(FERRET, 's')).toEqual({ state: 'pending' });
    }
  });

  test('timed_out for any OTHER reason is typed and proven absent: no new id, the receipt says failed', async () => {
    const { api, sent } = apiOf({ sendRecord: async () => ({ ...spent, unaccountedReason: 'not_delivered' }) });
    const delivery = askDeliveryOf(api);
    await delivery.send(FERRET, 'x', 's');
    expect(sent).toEqual([]);
    expect(await delivery.receipt?.(FERRET, 's')).toEqual({ state: 'failed', reason: 'timed_out' });
  });
});
