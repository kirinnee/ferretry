import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import { ledgerDelivery } from '../../../daemon/lib/attempts/executor.ts';

const flush = async () => {
  for (let n = 0; n < 12; n += 1) await Promise.resolve();
};
const stores = (state: StatePort, warn: (message: string) => void = () => {}) =>
  new AttemptStores({
    state,
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    warn,
  });

test('concurrent store opens wait for one durability step; cached opens do not repeat it, a new daemon does', async () => {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  let calls = 0;
  let entered!: () => void;
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  const state: StatePort = {
    ...base,
    makeDurable: async (file, name) => {
      expect(file).toBe(AttemptsFile);
      expect(name).toBe('one');
      calls += 1;
      entered();
      await gate;
    },
  };
  const first = stores(state);
  let opened = 0;
  const a = first.open('one').then(value => {
    opened += 1;
    return value;
  });
  const b = first.open('one').then(value => {
    opened += 1;
    return value;
  });
  await flush();
  expect(calls).toBe(1);
  await waiting;
  expect(opened).toBe(0);
  finish();
  expect(await a).toBe(await b);
  await first.open('one');
  expect(calls).toBe(1);
  await stores(state).open('one');
  expect(calls).toBe(2);
});

test('a failed first touch evicts that open, retries next send, and never disables a healthy ferret', async () => {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  let broken = true;
  const calls: string[] = [];
  const warnings: string[] = [];
  const state: StatePort = {
    ...base,
    makeDurable: async (_file, name) => {
      calls.push(name!);
      if (name === 'broken' && broken) throw new Error('invented directory fsync failure');
    },
  };
  const current = stores(state, message => {
    warnings.push(message);
  });
  await expect(current.open('broken')).rejects.toThrow('fsync failure');
  await current.open('healthy');
  await expect(current.open('broken')).rejects.toThrow('fsync failure');
  expect(warnings).toHaveLength(1);
  broken = false;
  await current.open('broken');
  expect(calls).toEqual(['broken', 'healthy', 'broken', 'broken']);
});

test('M7 hands nothing after a failed first touch; a synced reopen executes once and a restart never repeats it', async () => {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  const at = instantFromEpochMs(1000);
  await base.append(
    AttemptsFile,
    {
      sendId: 'invented-send',
      text: 'Invented words.',
      order: ['mcp-channel'],
      attempts: [{ n: 1, channel: 'mcp-channel', phase: 'handed', at }],
    },
    'one',
  );
  let failing = true;
  let bytes = 0;
  const state: StatePort = {
    ...base,
    makeDurable: async () => {
      if (failing) throw new Error('invented fsync failure');
    },
  };
  const build = () => {
    const attempts = stores(state);
    return ledgerDelivery({
      open: async ferret => await attempts.open(ferret),
      owns: async () => true,
      delivery: before => ({
        deliver: async request => {
          await before(request);
          bytes += 1;
          return { result: 'acked', key: request.sendId };
        },
      }),
    });
  };
  const request = {
    ferretId: 'one',
    sendId: 'invented-send',
    n: 1,
    channel: 'mcp-channel' as const,
    text: 'Invented words.',
  };
  const executor = build();
  expect(await executor.deliver(request)).toMatchObject({ result: 'unknown' });
  expect(bytes).toBe(0);
  failing = false;
  expect(await executor.deliver(request)).toMatchObject({ result: 'acked' });
  expect(bytes).toBe(1);
  expect(await build().deliver(request)).toMatchObject({ result: 'unknown' });
  expect(bytes).toBe(1);
});
