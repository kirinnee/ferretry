import { describe, expect, test } from 'bun:test';
import type { LinkedStart } from '@ferretry/kernel/contract/bus';
import { runnerOf, withStarts } from '../../../tail/lib/linked.ts';
import type { Starts } from '../../../tail/lib/starts.ts';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

/** A Tail host's own methods, a start logic played, and a clock this test ticks. */
function linked() {
  const did: unknown[] = [];
  const said: string[] = [];
  const state = {
    orders: { revoked: false, folders: [] as readonly string[] },
    ordersFail: false,
    ledgerFails: false,
    resumeFails: false,
    hold: undefined as Promise<void> | undefined,
    tick: undefined as (() => void) | undefined,
  };
  const ledger = async <T>(value: T): Promise<T> => {
    if (state.ledgerFails) throw new Error('unreadable ledger');
    return value;
  };
  const starts: Starts = {
    start: async body => {
      did.push(['start', body]);
      return await ledger({ answer: 'not-available' } as never);
    },
    stop: async body => {
      did.push(['stop', body]);
      return await ledger({ answer: 'done' } as never);
    },
    stopAll: async (folders, why) => void did.push(['stopAll', folders, why]),
    settle: async () => void did.push('settle'),
    reconcile: async () => {
      did.push('reconcile');
      await ledger(undefined);
    },
    held: async () =>
      await ledger({ ledger: 'L1', launches: [{ ferretId: 'f1', launch: 1, state: 'running' }] } as never),
  };
  const served = withStarts(
    {
      methods: { 'tails.resume': { effect: 'none' }, 'tails.read': { effect: 'none' } },
      handlers: {
        'tails.resume': async () =>
          (state.resumeFails
            ? { ok: false, error: { code: 'failed', sentence: 'no' } }
            : { ok: true, value: { taps: [] } }) as never,
        'tails.read': async () => ({ ok: true as const, value: null }),
      },
    },
    {
      starts,
      stops: async () => {
        did.push('look');
        await state.hold;
        if (state.ordersFail) throw new Error('unreadable');
        return state.orders;
      },
      clock: {
        every: (_every, run) => {
          state.tick = run;
          return () => {
            state.tick = undefined;
          };
        },
      },
      say: line => void said.push(line),
    },
  );
  const call = async (method: string, body: unknown) => await served.handlers[method]?.(body as never);
  return { served, call, did, said, state };
}

describe('what a linked machine’s Tail host serves beside its own', () => {
  test('`tails.start` and `tails.stop` answer from the start logic, and the other methods stay', async () => {
    const { served, call } = linked();
    expect(Object.keys(served.methods).sort()).toEqual(['tails.read', 'tails.resume', 'tails.start', 'tails.stop']);
    expect(await call('tails.start', { ferretId: 'f1' })).toEqual({ ok: true, value: { answer: 'not-available' } });
    expect(await call('tails.stop', { ferretId: 'f1' })).toEqual({ ok: true, value: { answer: 'done' } });
    expect(await call('tails.read', null)).toEqual({ ok: true, value: null });
  });

  test('a ledger that cannot be used is said, and answered as a refusal rather than as nothing having run', async () => {
    const { call, state, said } = linked();
    state.ledgerFails = true;
    const refused = {
      ok: true as const,
      value: { answer: 'refused', reason: 'that machine cannot read its own records' },
    };
    expect(await call('tails.start', {})).toEqual(refused);
    expect(await call('tails.stop', {})).toEqual(refused);
    expect(said).toHaveLength(2);
    // Not an empty list: that would say nothing runs here.
    expect(await call('tails.resume', null)).toEqual({ ok: true, value: { taps: [], ledger: null, launches: null } });
  });

  test('`tails.resume` also lists what this machine was asked to start', async () => {
    const { call, state } = linked();
    expect(await call('tails.resume', null)).toEqual({
      ok: true,
      value: { taps: [], ledger: 'L1', launches: [{ ferretId: 'f1', launch: 1, state: 'running' }] },
    });
    state.resumeFails = true;
    expect(await call('tails.resume', null)).toMatchObject({ ok: false });
  });

  test('every tenth look, records the ferrets that ended by themselves', async () => {
    const { served, did, state } = linked();
    served.start();
    await settle();
    for (let turn = 0; turn < 19; turn += 1) {
      state.tick?.();
      await settle();
    }
    expect(did.filter(line => line === 'settle')).toHaveLength(2);
    served.stop();
  });

  test('settles what the last run left, then looks each second at what is to be stopped, until it is stopped', async () => {
    const { served, did, state } = linked();
    served.start();
    await settle();
    expect(did).toEqual(['reconcile', 'look']);

    state.orders = { revoked: false, folders: ['work'] };
    state.tick?.();
    await settle();
    expect(did.at(-1)).toEqual(['stopAll', ['work'], 'its folder was taken back with --stop']);

    state.orders = { revoked: true, folders: ['work'] };
    state.tick?.();
    await settle();
    expect(did.at(-1)).toEqual(['stopAll', undefined, 'the daemon revoked this machine']);

    served.stop();
    served.stop();
    expect(state.tick).toBeUndefined();
  });

  test('one look at a time; one that fails is said and the next still looks; a broken ledger does not end the looking', async () => {
    const { served, did, said, state } = linked();
    state.ledgerFails = true;
    state.ordersFail = true;
    const held = Promise.withResolvers<void>();
    state.hold = held.promise;
    served.start();
    await settle();
    state.tick?.();
    await settle();
    expect(did.filter(entry => entry === 'look')).toHaveLength(1);
    held.resolve();
    await settle();
    expect(said).toEqual([
      'the launch ledger could not be used',
      'what runs here could not be looked after; looking again',
    ]);
    state.tick?.();
    await settle();
    expect(did.filter(entry => entry === 'look')).toHaveLength(2);
  });
});

describe("the runner made of the kernel's ferrets", () => {
  const request = {
    ferretId: 'f1',
    ledger: 'L1',
    launch: 2,
    harness: 'claude-code',
    login: 'host' as const,
    folder: 'work',
    mode: 'auto' as const,
    instructions: 'Be brief.',
    conversation: { kind: 'resume' as const, id: '0f0e3b4a-1111-4222-8333-944445555666' },
  };
  const folder = { name: 'work', identity: '1:2:3' };

  test('passes every choice it was given and no other word', async () => {
    const asked: LinkedStart[] = [];
    const runner = runnerOf({
      start: async start => {
        asked.push(start);
        return {};
      },
      stop: async () => true,
      alive: async () => false,
    });

    await runner.start(request, folder);
    await runner.start({ ...request, model: 'opus', effort: 'high', prompt: 'hello' }, folder);

    const plain = {
      ferret: 'f1',
      harness: 'claude-code',
      mode: 'auto',
      conversation: request.conversation,
      instructions: 'Be brief.',
      folder,
    } as const;
    expect(asked).toEqual([plain, { ...plain, model: 'opus', effort: 'high', prompt: 'hello' }]);
    expect(await runner.stop('f1', 'now')).toBeTrue();
    expect(await runner.alive('f1')).toBeFalse();
  });
});
