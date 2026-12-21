import { expect, test } from 'bun:test';
import { flush, rig, send } from './support.ts';

test('a final source drain while a typed hand is unanswered waits for its real settlement', async () => {
  const f = rig({ process: { id: 'invented-source', orderedTyped: true } });
  await send(f, 'invented-send', ['typed'], 'Invented words.');
  expect(
    await f.ledger.drained('invented-source').then(
      () => 'kept',
      () => 'rejected',
    ),
  ).toBe('kept');
  expect((await f.ledger.status('invented-send'))?.state).toBe('in-flight');
  expect((await f.store.get('invented-send'))?.words).toBeDefined();
  f.port.settle(f.port.requests[0]!, { result: 'acked' });
  await flush();
  expect((await f.ledger.status('invented-send'))?.state).toBe('unconfirmed');
  expect((await f.store.get('invented-send'))?.words).toBeDefined();
  expect((await f.store.get('invented-send'))?.attempts[0]?.sourceDrained).toBe(true);
  expect(f.port.requests).toHaveLength(1);
  f.ledger.dispose();
});

test('a restart between drain and answer recovers unknown, settles fate, and keeps the possible inherited claim', async () => {
  const first = rig({ process: { id: 'invented-source', orderedTyped: true } });
  await send(first, 'invented-send', ['typed'], 'Invented words.');
  await first.ledger.drained('invented-source');
  first.ledger.dispose();
  const f = rig({ process: { id: 'invented-new-source', orderedTyped: true } }, first.store);
  await f.ledger.recover();
  expect((await f.ledger.status('invented-send'))?.state).toBe('unconfirmed');
  expect((await f.store.get('invented-send'))?.words).toBeDefined();
  expect((await f.store.get('invented-send'))?.attempts[0]?.sourceDrained).toBe(true);
  expect(f.port.requests).toHaveLength(0);
  const writes = f.store.writes.length;
  await f.ledger.drained('invented-source');
  await f.ledger.recover();
  expect(f.store.writes).toHaveLength(writes);
  f.ledger.dispose();
});

test('a real refusal after a drain can hand a fresh attempt without inheriting the old drain mark', async () => {
  const process = { id: 'invented-source', orderedTyped: true };
  const f = rig({ process });
  await send(f, 'invented-send', ['typed', 'typed'], 'Invented words.');
  await f.ledger.drained(process.id);
  process.id = 'invented-new-source';
  f.port.settle(f.port.requests[0]!, { result: 'refused', reason: 'nothing was written' });
  await flush();
  expect(f.port.requests).toHaveLength(2);
  expect((await f.store.get('invented-send'))?.attempts[1]?.sourceDrained).toBeUndefined();
  expect((await f.store.get('invented-send'))?.attempts[1]?.processId).toBe(process.id);
  f.ledger.dispose();
});

test('the final buffered proof is assigned before the drain settles the unanswered remainder', async () => {
  const f = rig({ process: { id: 'invented-source', orderedTyped: true } });
  await send(f, 'invented-send', ['typed'], 'Invented words.');
  await f.ledger.drained('invented-source');
  f.texts.set('record', 'Invented words.');
  f.port.proof({ key: 'native-id', recordId: 'record', via: 'transcript' });
  await flush();
  f.port.settle(f.port.requests[0]!, { result: 'acked' });
  await flush();
  expect((await f.ledger.status('invented-send'))?.state).toBe('proven');
  f.ledger.dispose();
});

test('a drain adds no mark to sends already proven or refused', async () => {
  const f = rig({ process: { id: 'invented-source', orderedTyped: true } });
  await send(f, 'proven', ['typed'], 'Invented words.');
  f.port.settle(f.port.requests[0]!, { result: 'acked' });
  f.texts.set('record', 'Invented words.');
  f.port.proof({ key: 'native', recordId: 'record', via: 'transcript' });
  await flush();
  await send(f, 'refused', ['typed'], 'Invented refused words.');
  f.port.settle(f.port.requests[1]!, { result: 'refused', reason: 'nothing was written' });
  await flush();
  const writes = f.store.writes.length;
  await f.ledger.drained('invented-source');
  expect(f.store.writes).toHaveLength(writes);
  f.ledger.dispose();
});
