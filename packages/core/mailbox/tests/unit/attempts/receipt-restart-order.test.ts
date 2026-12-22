import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send } from './support.ts';

test('the first receipt after restart follows the persisted hand even before explicit recovery', async () => {
  const first = rig();
  await send(first, 'a', ['typed']);
  first.port.settle(first.port.requests[0]!, { result: 'acked' });
  await flush();
  first.ledger.dispose();
  const next = rig({}, first.store);
  try {
    next.texts.set('a-record', 'words of a');
    next.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    expect((await next.ledger.status('a'))?.state).toBe('proven');
    expect(next.port.requests).toHaveLength(0);
  } finally {
    next.ledger.dispose();
  }
});
