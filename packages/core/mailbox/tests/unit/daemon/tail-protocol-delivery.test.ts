import { expect, test } from 'bun:test';
import type {
  FerretHarness,
  FerretsApi,
  HarnessPaneDelivery,
  HarnessProtocolSendResult,
  TailDeliveryRequest,
} from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { createTailDelivery } from '../../../daemon/tail-delivery.ts';

const FERRET = ferretId('f1');
const request = (channel: 'app-server' | 'typed' = 'app-server'): TailDeliveryRequest => ({
  ferretId: FERRET,
  sendId: 'send-demo',
  n: 1,
  channel,
  text: 'Invented delivery.',
});
const noSleep = async (): Promise<void> => undefined;

function world(answer: () => Promise<HarnessProtocolSendResult>, withLane = true) {
  const sends: string[] = [];
  const typed: HarnessPaneDelivery[] = [];
  const lanes: string[] = [];
  let held = false;
  const bound = {
    sendProtocol: async (text: string) => {
      expect(held).toBe(withLane);
      sends.push(text);
      return await answer();
    },
    deliver: async (delivery: HarnessPaneDelivery) => {
      typed.push(delivery);
      await delivery.beforeWrite?.();
      return ok('turn-started' as const);
    },
    observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
  } as unknown as FerretHarness;
  const exclusive: NonNullable<FerretsApi['exclusive']> = async (id, work) => {
    lanes.push(id);
    held = true;
    try {
      return await work();
    } finally {
      held = false;
    }
  };
  const ferrets: Pick<FerretsApi, 'harness' | 'exclusive'> = {
    harness: async () => bound,
    ...(withLane ? { exclusive } : {}),
  };
  return { ferrets, bound, sends, typed, lanes };
}

for (const key of ['idle-client-id', 'queued-client-id']) {
  test(`the protocol executor preserves ${key} on the ferret's existing send lane`, async () => {
    const fixture = world(async () => ({ outcome: 'handed', key }));
    const delivery = createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep });
    expect(await delivery.deliver(request())).toEqual({ result: 'acked', key });
    expect(fixture.sends).toEqual(['Invented delivery.']);
    expect(fixture.lanes).toEqual([FERRET]);
    expect(fixture.typed).toEqual([]);
  });
}

test('a handed protocol result without a key stays keyless', async () => {
  const fixture = world(async () => ({ outcome: 'handed' }), false);
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toEqual({
    result: 'acked',
  });
  expect(fixture.sends).toHaveLength(1);
  expect(fixture.typed).toEqual([]);
});

test('unavailable before dispatch refuses this attempt and leaves fallback to the ledger', async () => {
  const fixture = world(async () => ({ outcome: 'unavailable', reason: 'schema-mismatch-before-send' }));
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toEqual({
    result: 'refused',
    reason: 'schema-mismatch-before-send',
  });
  expect(fixture.sends).toHaveLength(1);
  expect(fixture.typed).toEqual([]);
});

test('an uncertain protocol result is unknown with its key: no second send and no typed fallback', async () => {
  const fixture = world(async () => ({
    outcome: 'uncertain',
    reason: 'answer-lost-after-dispatch',
    key: 'client-demo',
  }));
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toEqual({
    result: 'unknown',
    reason: 'answer-lost-after-dispatch',
    key: 'client-demo',
  });
  await Promise.resolve();
  expect(fixture.sends).toHaveLength(1);
  expect(fixture.typed).toEqual([]);
});

test('a protocol executor that throws after being reached is unknown', async () => {
  const fixture = world(async () => {
    throw new Error('Invented dispatch failure.');
  });
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toMatchObject({
    result: 'unknown',
  });
  expect(fixture.sends).toHaveLength(1);
  expect(fixture.typed).toEqual([]);
});

test('failure before reaching a protocol executor refuses without sending', async () => {
  const fixture = world(async () => ({ outcome: 'handed', key: 'unused' }));
  fixture.ferrets.harness = async () => {
    throw new Error('Invented binding failure.');
  };
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toMatchObject({
    result: 'refused',
  });
  expect(fixture.sends).toEqual([]);
});

test('a missing harness seam, missing ferret or missing protocol method refuses without typing', async () => {
  const missing: Pick<FerretsApi, 'harness' | 'exclusive'>[] = [
    {},
    { harness: async () => undefined },
    { harness: async () => ({}) as FerretHarness },
  ];
  for (const ferrets of missing)
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request())).toMatchObject({
      result: 'refused',
    });
});

test('a lane that fails before dispatch refuses without sending', async () => {
  const fixture = world(async () => ({ outcome: 'handed', key: 'unused' }));
  fixture.ferrets.exclusive = async () => {
    throw new Error('Invented lane failure.');
  };
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toMatchObject({
    result: 'refused',
  });
  expect(fixture.sends).toEqual([]);
});

test('a lane that fails after dispatch is unknown and does not type or resend', async () => {
  const fixture = world(async () => ({ outcome: 'handed', key: 'client-demo' }));
  const lane = fixture.ferrets.exclusive;
  if (lane === undefined) throw new Error('the fixture must offer a send lane');
  fixture.ferrets.exclusive = async (id, work) => {
    await lane(id, work);
    throw new Error('Invented lane completion failure.');
  };
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request())).toMatchObject({
    result: 'unknown',
  });
  expect(fixture.sends).toHaveLength(1);
  expect(fixture.typed).toEqual([]);
});

test('an invalid ferret id refuses before it can open a harness', async () => {
  const fixture = world(async () => ({ outcome: 'handed', key: 'unused' }));
  expect(
    await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver({
      ...request(),
      ferretId: 'bad/id',
    }),
  ).toMatchObject({ result: 'refused' });
  expect(fixture.lanes).toEqual([]);
  expect(fixture.sends).toEqual([]);
});

test('a typed attempt stays on the guarded pane with typedOnly and never calls the protocol route', async () => {
  const fixture = world(async () => ({ outcome: 'handed', key: 'unused' }));
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request('typed'))).toEqual({
    result: 'acked',
  });
  expect(fixture.typed).toHaveLength(1);
  expect(fixture.typed[0]).toMatchObject({ text: 'Invented delivery.', typedOnly: true });
  expect(fixture.lanes).toEqual([FERRET]);
  expect(fixture.sends).toEqual([]);
});

test('a Claude typed attempt keeps its ordinary pane outcome when no protocol method exists', async () => {
  const fixture = world(async () => ({ outcome: 'handed', key: 'unused' }));
  delete fixture.bound.sendProtocol;
  expect(await createTailDelivery({ ferrets: fixture.ferrets, sleep: noSleep }).deliver(request('typed'))).toEqual({
    result: 'acked',
  });
  expect(fixture.typed[0]?.typedOnly).toBe(true);
  expect(fixture.sends).toEqual([]);
});
