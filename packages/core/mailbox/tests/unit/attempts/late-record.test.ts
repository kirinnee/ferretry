import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send } from './support.ts';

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
