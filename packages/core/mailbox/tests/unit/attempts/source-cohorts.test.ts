import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

test('a changed source does not close an expired same-word candidate without a drain', async () => {
  const first = rig({ process: { id: 'old-invented-source', orderedTyped: true } });
  await send(first, 'a', ['typed'], 'Invented equal words.');
  first.port.settle(first.port.requests[0]!, { result: 'acked' });
  await flush();
  await first.clock.advance(WINDOW_MS);
  await flush();
  first.ledger.dispose();
  const next = rig({ process: { id: 'new-invented-source', orderedTyped: true } }, first.store);
  await next.ledger.recover();
  await send(next, 'b', ['typed'], 'Invented equal words.');
  next.port.settle(next.port.requests[0]!, { result: 'acked' });
  await flush();
  next.texts.set('new-record', 'Invented equal words.');
  next.sources.set('new-record', { processId: 'new-invented-source', position: 1 });
  next.port.proof(proofOf('new-uuid', 'new-record'));
  await flush();
  expect((await next.ledger.status('a'))?.state).toBe('unconfirmed');
  expect((await next.ledger.status('b'))?.state).toBe('awaiting-proof');
  next.ledger.dispose();
});
