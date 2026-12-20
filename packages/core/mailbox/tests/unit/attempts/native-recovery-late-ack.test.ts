import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { NativeSession } from '../../../daemon/lib/attempts/native-session.ts';
import { MemoryStore, rig, flush, proofOf, send } from './support.ts';

test('a late same-attempt ack after daemon recovery supplies its key to an already stored receipt without another send', async () => {
  const upstream = rig();
  upstream.ledger.dispose();
  class Store extends MemoryStore {
    async pendingProjections() {
      return [];
    }
    async acknowledgeProjection() {
      return true;
    }
  }
  const store = new Store();
  const rows: TailRecord[] = [];
  const clock = fixedClock();
  const build = () =>
    new NativeSession({
      view: { all: () => rows, subscribe: () => () => {} },
      port: {
        deliver: upstream.port.deliver.bind(upstream.port),
        onProof: upstream.port.onProof.bind(upstream.port),
        onSettled: upstream.port.onSettled.bind(upstream.port),
        up: () => true,
        onDrained: () => () => {},
      },
      store,
      clock,
      serial: new KeyedSerialExecutor(),
      proofWindowMs: 1000,
      processIdentity: async () => 'invented-process',
      beforeHand: async () => true,
      project: async () => true,
      warn: () => {},
    });
  const first = build();
  await first.send({ sendId: 'invented-send', text: 'Invented words.', channel: 'app-server' });
  const handed = (await store.get('invented-send'))!;
  await store.put({
    ...handed,
    attempts: handed.attempts.map(attempt => ({ ...attempt, execution: { started: true } })),
  });
  rows.push({
    recordId: 'invented-record',
    kind: 'user',
    version: { epoch: 1, seq: 1 },
    clipped: 100,
    sent: { key: 'invented-client-key', via: 'transcript' },
  });
  first.dispose();
  const second = build();
  try {
    await second.recover();
    await flush();
    expect((await store.get('invented-send'))?.attempts.at(-1)?.phase).toBe('unconfirmed');
    upstream.port.settle(upstream.port.requests[0]!, { result: 'acked', key: 'invented-client-key' });
    await flush();
    expect((await store.get('invented-send'))?.attempts.at(-1)).toMatchObject({
      phase: 'proven',
      recordId: 'invented-record',
    });
    expect(upstream.port.requests).toHaveLength(1);
  } finally {
    second.dispose();
  }
});

for (const result of ['acked', 'unknown'] as const) {
  test(`a late ${result} supplies a key without proving delivery or repeating bytes`, async () => {
    const r = rig();
    try {
      await send(r, 'invented-send', ['app-server']);
      r.port.settle(r.port.requests[0]!, { result: 'unknown', reason: 'connection lost' });
      await flush();
      const answer =
        result === 'acked'
          ? { result, key: 'invented-key' }
          : { result, key: 'invented-key', reason: 'connection lost' };
      r.port.settle(r.port.requests[0]!, answer);
      await flush();
      expect((await r.store.get('invented-send'))?.attempts.at(-1)).toMatchObject({
        phase: 'unconfirmed',
        key: 'invented-key',
      });
      const writes = r.store.writes.length;
      r.port.settle(r.port.requests[0]!, answer);
      await flush();
      expect(r.store.writes).toHaveLength(writes);
      r.port.proof(proofOf('invented-key', 'invented-record'));
      await flush();
      expect((await r.store.get('invented-send'))?.attempts.at(-1)).toMatchObject({
        phase: 'proven',
        recordId: 'invented-record',
      });
      expect(r.port.requests).toHaveLength(1);
    } finally {
      r.ledger.dispose();
    }
  });
}

test('a conflicting late key cannot replace the first key and is reported once', async () => {
  const r = rig();
  try {
    await send(r, 'invented-send', ['app-server']);
    r.port.settle(r.port.requests[0]!, { result: 'unknown', reason: 'connection lost', key: 'invented-first-key' });
    await flush();
    const before = await r.store.get('invented-send');
    const writes = r.store.writes.length;
    r.port.settle(r.port.requests[0]!, { result: 'acked', key: 'invented-conflicting-key' });
    r.port.settle(r.port.requests[0]!, { result: 'acked', key: 'invented-conflicting-key' });
    r.port.proof(proofOf('invented-conflicting-key'));
    await flush();
    expect(await r.store.get('invented-send')).toEqual(before);
    expect(r.store.writes).toHaveLength(writes);
    expect(r.anomalies).toHaveLength(1);
    expect(r.anomalies[0]).toContain('conflicting');
    expect(r.port.requests).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});

test('a result for another attempt number or a late refusal cannot add a key', async () => {
  const r = rig();
  try {
    await send(r, 'invented-send', ['app-server']);
    r.port.settle(r.port.requests[0]!, { result: 'unknown', reason: 'connection lost' });
    await flush();
    const before = await r.store.get('invented-send');
    const request = r.port.requests[0]!;
    r.port.settle(
      { ...request, attempt: { ...request.attempt, n: request.attempt.n + 1 } },
      { result: 'acked', key: 'invented-wrong-key' },
    );
    r.port.settle(request, { result: 'refused', reason: 'too late' });
    await flush();
    expect(await r.store.get('invented-send')).toEqual(before);
    expect(r.port.requests).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});
