import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { createMemoryHostFs } from '../../../../kernel/host/state/memory-fs.ts';
import { createStatePort } from '../../../../kernel/host/state/state-port.ts';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';

const home = '/invented';
const path = (ferret: string) => `${home}/state/mailbox/${ferret}/attempts.jsonl`;
const line = (sendId = 'invented-send') => ({
  format: 1,
  sendId,
  text: 'Invented words.',
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1_000) }],
});

function world(brokenIo = false) {
  const disk = createMemoryHostFs();
  let reads = 0;
  const damage: number[] = [];
  const warnings: string[] = [];
  const state = createStatePort({
    home,
    pluginId: 'mailbox',
    files: [AttemptsFile],
    fs: {
      ...disk,
      readTail: async (...args) => {
        reads += 1;
        if (brokenIo && args[0] === path('broken')) throw new Error('invented read failure');
        return await disk.readTail(...args);
      },
    },
    changed: value => damage.push(value.length),
  });
  const stores = new AttemptStores({
    state,
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    warn: value => warnings.push(value),
  });
  return { disk, state, stores, damage, warnings, reads: () => reads };
}

test('a malformed member, including an already narrowed one, never disables a healthy ferret', async () => {
  const w = world();
  w.disk.seed(path('broken'), 'not JSON\n');
  w.disk.seed(path('healthy'), `${JSON.stringify(line())}\n`);
  // A kernel reader may have already discovered the member. Its lenient empty answer is not permission to execute.
  await w.state.records(AttemptsFile, 'broken');
  for (let i = 0; i < 2; i += 1) {
    expect(await w.stores.inUse('broken')).toBe('its attempt ledger could not be read');
    await expect(w.stores.open('broken')).rejects.toThrow('unreadable');
  }
  expect(await (await w.stores.open('healthy')).snapshot()).toMatchObject({
    entries: [{ sendId: 'invented-send' }],
  });
  expect(w.damage).toEqual([]);
  expect(w.state.damaged()).toEqual([]);
  expect(w.warnings).toHaveLength(1);
});

test('first open consumes one checked read, and a cached store consumes no second read', async () => {
  const w = world();
  w.disk.seed(path('healthy'), `${JSON.stringify(line())}\n`);
  const first = await w.stores.open('healthy');
  expect(w.reads()).toBe(1);
  expect(await w.stores.open('healthy')).toBe(first);
  expect(w.reads()).toBe(1);
  expect((await first.get('invented-send'))?.attempts[0]?.phase).toBe('handed');
});

test('a torn last execution mark is ignored, but a malformed complete line beside it is never ignored', async () => {
  const w = world();
  const prefix = `${JSON.stringify(line())}\n`;
  w.disk.seed(path('torn'), prefix + '{"format":1,"sendId":');
  const store = await w.stores.open('torn');
  const request = {
    ferretId: 'torn',
    sendId: 'invented-send',
    n: 1,
    channel: 'typed' as const,
    text: 'Invented words.',
  };
  expect(await store.claimExecution(request)).toBe(true);
  expect(await store.canExecute(request)).toBe(false);
  expect((await w.state.records(AttemptsFile, 'torn')).unreadable).toBe(0);
  w.disk.seed(path('broken'), prefix + 'bad\n{"format":1');
  expect(await w.stores.inUse('broken')).toBe('its attempt ledger could not be read');
  expect(w.damage).toEqual([]);
});

test('an unreadable member is not an empty store and does not damage another member', async () => {
  const w = world(true);
  expect(await w.stores.inUse('broken')).toBe('its attempt ledger could not be read');
  expect(await w.stores.inUse('healthy')).toBeUndefined();
  expect(w.warnings).toHaveLength(1);
  expect(w.damage).toEqual([]);
});
