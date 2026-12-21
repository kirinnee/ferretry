import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { flush, MemoryStore, proofOf, rig, send } from './support.ts';

test('canonical grouping retains the eligible proof key instead of borrowing another send’s old key', async () => {
  const store = new MemoryStore();
  await store.put({
    sendId: 'old',
    order: ['typed'],
    attempts: [
      { n: 1, channel: 'typed', phase: 'proven', key: 'old-key', recordId: 'old-record', at: instantFromEpochMs(0) },
    ],
  });
  const f = rig({}, store);
  await send(f, 'new', ['typed'], 'Invented new words.');
  f.port.settle(f.port.requests[0]!, { result: 'acked' });
  await flush();
  f.texts.set('new-record', 'Invented new words.');
  f.port.proof(proofOf('old-key', 'new-record'));
  await flush();
  expect((await f.ledger.status('new'))?.state).toBe('awaiting-proof');
  f.port.proof(proofOf('fresh-key', 'new-record'));
  await flush();
  expect((await f.ledger.status('new'))?.state).toBe('proven');
  expect((await f.ledger.status('new'))?.attempts[0]?.key).toBe('fresh-key');
  f.ledger.dispose();
});
