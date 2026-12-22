import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send } from './support.ts';

test('one thousand foreign user records with nothing open write no proof bytes and retain nothing', async () => {
  const r = rig();
  let groupWrites = 0;
  const putGroup = r.store.putGroup.bind(r.store);
  r.store.putGroup = (...args) => {
    groupWrites += 1;
    return putGroup(...args);
  };
  for (let at = 0; at < 1_000; at += 1) {
    r.texts.set(`foreign-${at}`, `invented foreign words ${at}`);
    r.port.proof(proofOf(`key-${at}`, `foreign-${at}`));
  }
  await flush();
  expect(r.store.proofWrites).toBe(0);
  expect(r.store.proofs).toHaveLength(0);
  expect(r.store.writes).toHaveLength(0);
  expect(groupWrites).toBe(0);
  expect(r.store.proofGapUntil).toBeNull();
  r.ledger.dispose();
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

for (const text of [undefined, '[masked invented words]', 'clipped\n…\nwords']) {
  for (const result of ['acked', 'unknown'] as const) {
    test(`a keyed ${result} can follow its proof with ${text === undefined ? 'unavailable' : 'different'} text`, async () => {
      const r = rig();
      await send(r, 'keyed', ['app-server'], 'the complete invented words');
      if (text !== undefined) r.texts.set('record-1', text);
      r.port.proof(proofOf('client-1', 'record-1'));
      await flush();
      expect(r.store.proofWrites).toBe(0); // An unassigned early proof lives in memory only.
      const answer =
        result === 'acked'
          ? { result, key: 'client-1' }
          : { result, key: 'client-1', reason: 'answer lost after handover' };
      r.port.settle(r.port.requests[0]!, answer);
      await flush();
      expect((await r.ledger.status('keyed'))?.state).toBe('proven');
    });
  }
}

test('unowned early proofs leave memory without a disk write once all handovers settle', async () => {
  const r = rig();
  await send(r, 'keyed', ['app-server'], 'invented words');
  r.port.proof(proofOf('foreign', 'foreign-record'));
  await flush();
  r.port.settle(r.port.requests[0]!, { result: 'refused', reason: 'nothing left' });
  await flush();
  expect(r.store.proofWrites).toBe(0);
  expect(r.store.proofs).toHaveLength(0);
});
