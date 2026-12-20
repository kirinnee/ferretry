import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

test('a proof heard before its mirrored record is enriched when that same record arrives', async () => {
  const r = rig();
  await send(r, 'invented-send', ['typed'], 'Invented words.');
  await send(r, 'another-send', ['typed'], 'Other invented words.');
  r.port.proof(proofOf('invented-uuid', 'invented-record'));
  await flush();
  r.port.settle(r.port.requests[0]!, { result: 'acked' });
  await flush();
  expect((await r.ledger.status('invented-send'))?.state).toBe('awaiting-proof');
  r.texts.set('invented-record', 'Invented words.');
  r.port.proof(proofOf('invented-uuid', 'invented-record'));
  await flush();
  expect((await r.ledger.status('invented-send'))?.state).toBe('proven');
  r.ledger.dispose();
});

test('a later complete record cannot close an older send while an unidentified proof still awaits its text', async () => {
  const r = rig({ process: { id: 'invented-source', orderedTyped: true } });
  await send(r, 'a', ['typed'], 'First invented words.');
  r.port.settle(r.port.requests[0]!, { result: 'acked' });
  await flush();
  await send(r, 'b', ['typed'], 'Later invented words.');
  r.port.proof(proofOf('uuid-a', 'record-a'));
  await flush();
  r.texts.set('record-b', 'Later invented words.');
  r.sources.set('record-b', { processId: 'invented-source', position: 2 });
  r.port.proof(proofOf('uuid-b', 'record-b'));
  r.port.settle(r.port.requests[1]!, { result: 'acked' });
  await flush();
  expect((await r.ledger.status('b'))?.state).toBe('proven');
  expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
  r.texts.set('record-a', 'First invented words.');
  r.sources.set('record-a', { processId: 'invented-source', position: 1 });
  r.port.proof(proofOf('uuid-a', 'record-a'));
  await flush();
  expect((await r.ledger.status('a'))?.state).toBe('proven');
  r.ledger.dispose();
});

for (const unanswered of [false, true])
  test(`a missing text expires with its window, another handed=${unanswered}`, async () => {
    const r = rig({ process: { id: 'invented-source', orderedTyped: true } });
    await send(r, 'a', ['typed'], 'First invented words.');
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    await send(r, 'b', ['typed'], 'Other invented words.');
    r.port.proof(proofOf('never-shown', 'missing-record'));
    await flush();
    if (!unanswered) r.port.settle(r.port.requests[1]!, { result: 'unknown', reason: 'answer lost' });
    await flush();
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('unconfirmed');
    await send(r, 'c', ['typed'], 'Later invented words.');
    r.port.settle(r.port.requests[2]!, { result: 'acked' });
    await flush();
    r.texts.set('record-c', 'Later invented words.');
    r.sources.set('record-c', { processId: 'invented-source', position: 3 });
    r.port.proof(proofOf('uuid-c', 'record-c'));
    await flush();
    expect((await r.ledger.status('c'))?.state).toBe('proven');
    expect(r.store.entries.get('a')?.words).toBeDefined();
    expect(r.store.entries.get('a')?.attempts.at(-1)?.sourceClosedAfter).toBe(3);
    r.ledger.dispose();
  });

test('enriching an older proof keeps its original arrival fence; it cannot prove a later send', async () => {
  const r = rig();
  await send(r, 'another-send', ['typed'], 'Other invented words.');
  r.port.proof(proofOf('invented-uuid', 'invented-record'));
  await flush();
  await send(r, 'invented-send', ['typed'], 'Invented words.');
  r.port.settle(r.port.requests[1]!, { result: 'acked' });
  await flush();
  r.texts.set('invented-record', 'Invented words.');
  r.port.proof(proofOf('invented-uuid', 'invented-record'));
  await flush();
  expect((await r.ledger.status('invented-send'))?.state).toBe('awaiting-proof');
  r.ledger.dispose();
});

test('the placeholder expiry clock stays in memory and adds no field to durable cohort proofs', async () => {
  const r = rig();
  await send(r, 'a', ['typed'], 'Invented equal words.');
  await send(r, 'b', ['typed'], 'Invented equal words.');
  for (const request of r.port.requests) r.port.settle(request, { result: 'acked' });
  await flush();
  r.texts.set('record-a', 'Invented equal words.');
  r.port.proof(proofOf('uuid-a', 'record-a'));
  await flush();
  expect(r.store.proofs).toHaveLength(1);
  expect('receivedAt' in r.store.proofs[0]!).toBe(false);
  r.ledger.dispose();
});
