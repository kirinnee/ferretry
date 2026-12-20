import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send } from './support.ts';

test('one thousand foreign user records with nothing open write no proof bytes and retain nothing', async () => {
  const r = rig();
  for (let at = 0; at < 1_000; at += 1) {
    r.texts.set(`foreign-${at}`, `invented foreign words ${at}`);
    r.port.proof(proofOf(`key-${at}`, `foreign-${at}`));
  }
  await flush();
  expect(r.store.proofWrites).toBe(0);
  expect(r.store.proofs).toHaveLength(0);
  expect(r.store.writes).toHaveLength(0);
});

test('a keyless protocol attempt that ended unknown fences identical typed words', async () => {
  const r = rig();
  await send(r, 'protocol', ['app-server'], 'continue');
  r.port.settle(r.port.requests[0]!, { result: 'unknown', reason: 'no answer and no key' });
  await flush();
  await send(r, 'typed', ['typed'], 'continue');
  r.port.settle(r.port.requests[1]!, { result: 'acked' });
  await flush();
  r.texts.set('protocol-record', 'continue');
  r.port.proof(proofOf('unreturned-client', 'protocol-record'));
  await flush();
  expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
  expect((await r.ledger.status('protocol'))?.state).toBe('unconfirmed');
});
