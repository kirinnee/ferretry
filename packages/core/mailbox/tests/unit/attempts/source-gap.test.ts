import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { flush, rig, send } from './support.ts';

const process = { id: '0123456789abcdef', orderedTyped: true };

test('a reported gap is durable before later serialized work, and never marks a send handed after it', async () => {
  const f = rig({ process });
  await send(f, 'invented-before', ['typed'], 'Invented before words.');
  f.ledger.sourceGap();
  await send(f, 'invented-after', ['typed'], 'Invented after words.');
  await flush();
  expect((await f.store.get('invented-before'))?.attempts[0]?.handedOrder).toBeLessThanOrEqual(
    f.store.sourceGapThrough,
  );
  expect((await f.store.get('invented-after'))?.attempts[0]?.handedOrder).toBeGreaterThan(f.store.sourceGapThrough);
  expect(f.port.requests).toHaveLength(2);
  f.ledger.dispose();
});

test('a failed gap write remains owed and must commit before the next hand', async () => {
  const f = rig({ process });
  await send(f, 'invented-before', ['typed'], 'Invented words.');
  const putGroup = f.store.putGroup.bind(f.store);
  let broken = true;
  f.store.putGroup = async (...args) => {
    if (broken) throw new Error('invented gap write failure');
    await putGroup(...args);
  };
  f.ledger.sourceGap();
  await flush();
  expect(f.store.sourceGapThrough).toBe(0);
  broken = false;
  f.port.onRequest = async () => {
    expect(f.store.sourceGapThrough).toBeGreaterThan(0);
  };
  await send(f, 'invented-after', ['typed'], 'Invented different words.');
  await f.clock.advance(1000);
  await flush();
  expect(f.port.requests).toHaveLength(2);
  f.ledger.dispose();
});

for (const reason of ['line-too-large', 'source-unreadable', 'source-rotated', 'reset'])
  test(`a ${reason} gap forbids negative ordering closure, including after restart; a later exact record still proves the old send`, async () => {
    let f = rig({ process });
    await send(f, 'invented-old', ['typed'], 'Invented old words.');
    f.port.settle(f.port.requests[0]!, { result: 'acked' });
    await flush();
    // The follower commits the boundary before restart or any later receipt.
    f.ledger.sourceGap();
    await flush();
    expect(f.store.sourceGapThrough).toBeGreaterThan(0);
    f.ledger.dispose();
    f = rig({ process }, f.store);
    await f.ledger.recover();
    await send(f, 'invented-new', ['typed'], 'Invented distinct words.');
    f.port.settle(f.port.requests[0]!, { result: 'acked' });
    await flush();
    await f.clock.advance(1);
    f.texts.set('invented-new-record', 'Invented distinct words.');
    f.sources.set('invented-new-record', {
      processId: process.id,
      position: 20,
      at: instantFromEpochMs(f.clock.nowMs()),
    });
    f.port.proof({ key: 'invented-new-key', recordId: 'invented-new-record', via: 'transcript' });
    await flush();
    expect((await f.ledger.status('invented-new'))?.state).toBe('proven');
    expect((await f.store.get('invented-old'))?.attempts[0]?.sourceClosedAfter).toBeUndefined();
    await f.ledger.drained(process.id);
    expect((await f.store.get('invented-old'))?.attempts[0]?.sourceDrained).toBeUndefined();
    await f.clock.advance(1);
    f.texts.set('invented-old-record', 'Invented old words.');
    f.sources.set('invented-old-record', {
      processId: process.id,
      position: 30,
      at: instantFromEpochMs(f.clock.nowMs()),
    });
    f.port.proof({ key: 'invented-old-key', recordId: 'invented-old-record', via: 'transcript' });
    await flush();
    expect((await f.ledger.status('invented-old'))?.state).toBe('proven');
    expect(f.port.requests).toHaveLength(1);
    f.ledger.dispose();
  });

test('an idle source gap writes nothing, and a persisted boundary floors later hand orders after restart', async () => {
  const f = rig({ process });
  const group = f.store.putGroup.bind(f.store);
  let writes = 0;
  f.store.putGroup = async (...args) => {
    writes += 1;
    await group(...args);
  };
  f.ledger.sourceGap();
  await flush();
  expect(writes).toBe(0);
  f.ledger.dispose();
  // Compaction may have removed the old entries; the metadata alone must still fence their hand orders.
  await group([], undefined, undefined, undefined, 100);
  const next = rig({ process }, f.store);
  await send(next, 'invented-next', ['typed'], 'Invented next words.');
  expect((await next.store.get('invented-next'))?.attempts[0]?.handedOrder).toBeGreaterThan(100);
  next.ledger.dispose();
});
