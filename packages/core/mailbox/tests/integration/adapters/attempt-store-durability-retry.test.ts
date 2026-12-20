import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

test('a failed append after first open requires a fresh durability step before its next write can prepare a hand', async () => {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  let durable = 0;
  let append = 0;
  let ready = false;
  const state: StatePort = {
    ...base,
    makeDurable: async () => {
      durable += 1;
      if (durable > 1 && !ready) throw new Error('invented retry flush unavailable');
    },
    append: async (...args) => {
      append += 1;
      const answer = await base.append(...args);
      if (append === 1) throw new Error('invented created-name flush failure');
      return answer;
    },
  };
  const stores = new AttemptStores({
    state,
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    warn: () => {},
  });
  const store = await stores.open('one');
  const entry: SendEntry = {
    sendId: 'invented-send',
    text: 'Invented words.',
    order: ['mcp-channel'],
    attempts: [{ n: 1, channel: 'mcp-channel', phase: 'prepared', at: instantFromEpochMs(1000) }],
  };
  await expect(store.put(entry)).rejects.toThrow('created-name flush failure');
  expect(await store.get(entry.sendId)).toBeUndefined();
  await expect(store.put(entry)).rejects.toThrow('retry flush unavailable');
  expect(append).toBe(1);
  expect(durable).toBe(2);
  ready = true;
  await store.put(entry);
  expect(durable).toBe(3);
  expect(append).toBe(2);
  expect(await store.get(entry.sendId)).toEqual(entry);
});
