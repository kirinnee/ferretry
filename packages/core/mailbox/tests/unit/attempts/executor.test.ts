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
  let started = false;
  let kept: AttemptResult | undefined;
  const events: string[] = [];
  const store: ExecutionStore = {
    claimExecution: async () => {
      if (started)
        return { kind: 'answer', result: kept ?? { result: 'unknown', reason: 'started without an answer' } };
      started = true;
      events.push('started committed');
      return { kind: 'start' };
    },
    finishExecution: async (_request, result) => {
      kept = result;
      events.push('answer committed');
    },
  };
  const deps = {
    owns: async () => owned,
    open: async () => store,
    delivery: {
      deliver: async () => {
        calls += 1;
        events.push('physical');
        return answer;
      },
    },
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

test('the started write precedes physical delivery, and replay after an executor restart returns the kept answer', async () => {
  const w = world();
  expect(await ledgerDelivery(w.deps).deliver(request)).toEqual(answer);
  expect(await ledgerDelivery(w.deps).deliver(request)).toEqual(answer);
  expect(w.calls()).toBe(1);
  expect(w.events).toEqual(['started committed', 'physical', 'answer committed']);
});

test('an already started attempt without an answer is unknown; it is never run again', async () => {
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

test('an executor that throws keeps an unknown answer; another request does not execute it again', async () => {
  const w = world();
  const delivery = ledgerDelivery({
    ...w.deps,
    delivery: {
      deliver: async () => {
        w.events.push('physical throw');
        throw new Error('invented failure');
      },
    },
  });
  const result = await delivery.deliver(request);
  expect(result).toMatchObject({ result: 'unknown' });
  expect(await delivery.deliver(request)).toEqual(result);
  expect(w.events).toEqual(['started committed', 'physical throw', 'answer committed']);
});

for (const result of [answer, { result: 'refused', reason: 'nothing left' } as const])
  test(`a lost ${result.result} answer leaves the started fence and preserves any proof key`, async () => {
    const w = world();
    w.store.finishExecution = async () => {
      throw new Error('invented disk failure');
    };
    const delivery = ledgerDelivery({ ...w.deps, delivery: { deliver: async () => result } });
    expect(await delivery.deliver(request)).toEqual({
      result: 'unknown',
      reason: 'the execution answer could not be kept',
      ...('key' in result ? { key: result.key } : {}),
    });
    expect(await delivery.deliver(request)).toMatchObject({ result: 'unknown', reason: 'started without an answer' });
  });
