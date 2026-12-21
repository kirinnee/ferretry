import { expect, test } from 'bun:test';
import type { AttemptResult, TailDeliveryRequest } from '@ferretry/core-ferrets/contract';
import { ledgerDelivery, type ExecutionStore } from '../../../daemon/lib/attempts/executor.ts';

const request: TailDeliveryRequest = {
  ferretId: 'invented-ferret',
  sendId: 'invented-send',
  n: 1,
  channel: 'typed',
  text: 'Invented words.',
};
const answer: AttemptResult = { result: 'acked', key: 'invented-key' };

function world() {
  let calls = 0;
  let owned = true;
  const started = new Set<string>();
  const events: string[] = [];
  const store: ExecutionStore = {
    canExecute: async request =>
      !started.has(JSON.stringify([request.ferretId, request.sendId, request.n, request.channel])),
    claimExecution: async request => {
      const key = JSON.stringify([request.ferretId, request.sendId, request.n, request.channel]);
      if (started.has(key)) return false;
      started.add(key);
      events.push('started committed');
      return true;
    },
  };
  const deps = {
    owns: async () => owned,
    open: async () => store,
    delivery: (start: (request: TailDeliveryRequest) => Promise<void>) => ({
      deliver: async (request: TailDeliveryRequest) => {
        await start(request);
        calls += 1;
        events.push('physical');
        return answer;
      },
    }),
  };
  return {
    store,
    deps,
    events,
    calls: () => calls,
    disown: () => {
      owned = false;
    },
  };
}

test('the started write precedes physical delivery, repeats use memory, and a restarted executor says unknown', async () => {
  const w = world();
  const delivery = ledgerDelivery(w.deps);
  expect(await delivery.deliver(request)).toEqual(answer);
  expect(await delivery.deliver(request)).toEqual(answer);
  expect(await ledgerDelivery(w.deps).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(w.calls()).toBe(1);
  expect(w.events).toEqual(['started committed', 'physical']);
});

test('an already started attempt without an answer is unknown; it never runs again', async () => {
  const w = world();
  await w.store.claimExecution(request);
  expect(await ledgerDelivery(w.deps).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(w.calls()).toBe(0);
});

test('a send outside Tail ownership never reaches either the claim or physical executor', async () => {
  const w = world();
  w.disown();
  expect(await ledgerDelivery(w.deps).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(w.events).toEqual([]);
});

test('a durable claim that cannot be read or written gives no permission to execute', async () => {
  const w = world();
  w.store.claimExecution = async () => {
    throw new Error('invented disk failure');
  };
  expect(await ledgerDelivery(w.deps).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(w.calls()).toBe(0);
});

test('an unreadable execution preflight never enters the physical executor', async () => {
  const w = world();
  const failedOpen = ledgerDelivery({
    ...w.deps,
    open: async () => {
      throw new Error('invented open failure');
    },
  });
  expect(await failedOpen.deliver(request)).toMatchObject({ result: 'unknown' });
  w.store.canExecute = async () => {
    throw new Error('invented read failure');
  };
  expect(await ledgerDelivery(w.deps).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(w.calls()).toBe(0);
});

test('an executor that throws keeps an unknown answer in memory and never runs again', async () => {
  const w = world();
  const delivery = ledgerDelivery({
    ...w.deps,
    delivery: start => ({
      deliver: async request => {
        await start(request);
        w.events.push('physical throw');
        throw new Error('invented failure');
      },
    }),
  });
  const result = await delivery.deliver(request);
  expect(result).toMatchObject({ result: 'unknown' });
  expect(await delivery.deliver(request)).toEqual(result);
  expect(w.events).toEqual(['started committed', 'physical throw']);
});

test('evicting an answer falls back to the durable started fence, never physical execution', async () => {
  const w = world();
  const delivery = ledgerDelivery(w.deps);
  for (let n = 0; n <= 1024; n += 1) await delivery.deliver({ ...request, sendId: `invented-${n}` });
  expect(await delivery.deliver({ ...request, sendId: 'invented-0' })).toMatchObject({ result: 'unknown' });
  expect(w.calls()).toBe(1025);
});
