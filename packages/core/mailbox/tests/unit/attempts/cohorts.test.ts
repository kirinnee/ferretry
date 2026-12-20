import { describe, expect, test } from 'bun:test';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

describe('same-word candidates outlive their display window', () => {
  test('an unrelated record cached before a typed handover cannot prove that later send', async () => {
    const r = rig();
    r.texts.set('old-record', 'continue');
    r.port.proof(proofOf('old-uuid', 'old-record'));
    await flush();
    await send(r, 'new-send', ['typed'], 'continue');
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    expect((await r.ledger.status('new-send'))?.state).toBe('awaiting-proof');
  });
  for (const restart of [false, true]) {
    for (const arrived of ['older', 'newer', 'both'] as const) {
      test(`${arrived} arrived, restart=${restart}: a partial cohort proves nobody`, async () => {
        let r = rig();
        await send(r, 'older', ['typed'], 'continue');
        r.port.settle(r.port.requests[0]!, { result: 'acked' });
        await flush();
        await r.clock.advance(WINDOW_MS);
        await flush();
        if (restart) {
          r.ledger.dispose();
          r = rig({}, r.store);
          await r.ledger.recover();
        }
        await send(r, 'newer', ['typed'], 'continue');
        r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
        await flush();
        r.texts.set('record-1', 'continue');
        r.port.proof(proofOf('uuid-1', 'record-1'));
        await flush();
        expect((await r.ledger.status('older'))?.state).toBe('unconfirmed');
        expect((await r.ledger.status('newer'))?.state).toBe('awaiting-proof');
        if (arrived === 'both') {
          r.texts.set('record-2', 'continue');
          r.port.proof(proofOf('uuid-2', 'record-2'));
          await flush();
          expect((await r.ledger.status('older'))?.state).toBe('proven');
          expect((await r.ledger.status('newer'))?.state).toBe('proven');
          expect(new Set([...r.store.entries.values()].map(entry => entry.attempts[0]?.recordId)).size).toBe(2);
        } else {
          await r.clock.advance(WINDOW_MS);
          await flush();
          for (const id of ['older', 'newer']) {
            expect((await r.ledger.status(id))?.state).toBe('unconfirmed');
            expect((await r.ledger.status(id))?.attempts[0]?.reason).toContain('same text');
          }
        }
        expect(
          r.store.writes.filter(entry => entry.sendId === 'older' && entry.attempts[0]?.phase === 'handed'),
        ).toHaveLength(1);
      });
    }
  }

  test('three identical continues require three different records, never three keys of one record', async () => {
    const r = rig();
    for (const id of ['a', 'b', 'c']) await send(r, id, ['typed'], 'continue');
    for (const request of r.port.requests) r.port.settle(request, { result: 'acked' });
    await flush();
    r.texts.set('record-1', 'continue');
    r.texts.set('record-2', 'continue');
    r.port.proof(proofOf('uuid-1', 'record-1'));
    r.port.proof(proofOf('uuid-2', 'record-2'));
    r.port.proof(proofOf('another-key', 'record-1'));
    await flush();
    for (const id of ['a', 'b', 'c']) expect((await r.ledger.status(id))?.state).toBe('awaiting-proof');
    r.texts.set('record-3', 'continue');
    r.port.proof(proofOf('uuid-3', 'record-3'));
    await flush();
    for (const id of ['a', 'b', 'c']) expect((await r.ledger.status(id))?.state).toBe('proven');
  });

  test('a keyed record with identical words is never counted for keyless candidates', async () => {
    const r = rig();
    await send(r, 'a', ['typed'], 'continue');
    await send(r, 'b', ['typed'], 'continue');
    await send(r, 'keyed', ['app-server'], 'continue');
    for (const request of r.port.requests)
      r.port.settle(request, request.sendId === 'keyed' ? { result: 'acked', key: 'client-1' } : { result: 'acked' });
    await flush();
    r.texts.set('record-1', 'continue');
    r.port.proof(proofOf('client-1', 'record-1'));
    r.port.proof(proofOf('other-key', 'record-1'));
    await flush();
    expect((await r.ledger.status('keyed'))?.state).toBe('proven');
    for (const id of ['a', 'b']) expect((await r.ledger.status(id))?.state).toBe('awaiting-proof');
  });

  test('a partial cohort record survives restart, so its second distinct record proves the group', async () => {
    const first = rig();
    await send(first, 'a', ['typed'], 'continue');
    await send(first, 'b', ['typed'], 'continue');
    for (const request of first.port.requests) first.port.settle(request, { result: 'acked' });
    await flush();
    first.texts.set('record-1', 'continue');
    first.sources.set('record-1', { processId: 'unscoped', position: 1 });
    first.port.proof(proofOf('uuid-1', 'record-1'));
    await flush();
    first.ledger.dispose();
    const r = rig({}, first.store);
    r.texts.set('record-2', 'continue');
    r.sources.set('record-2', { processId: 'unscoped', position: 2 });
    await r.ledger.recover();
    r.port.proof(proofOf('uuid-2', 'record-2'));
    await flush();
    for (const id of ['a', 'b']) expect((await r.ledger.status(id))?.state).toBe('proven');
  });
});
