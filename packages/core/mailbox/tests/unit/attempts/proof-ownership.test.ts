import { describe, expect, test } from 'bun:test';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

describe('one record proves one send', () => {
  for (const restart of [false, true]) {
    test(`an unknown attempt carrying its key is proven only by that key, restart=${restart}`, async () => {
      let r = rig();
      await send(r, 'keyed-unknown', ['app-server'], 'yes');
      const unknown = { result: 'unknown' as const, key: 'client-unknown', reason: 'answer lost after queue add' };
      r.port.settle(r.port.requests[0]!, unknown);
      await flush();
      if (restart) {
        r.ledger.dispose();
        r = rig({}, r.store);
        await r.ledger.recover();
      }
      await send(r, 'typed', ['typed'], 'yes');
      r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
      await flush();
      r.texts.set('unknown-record', 'yes');
      r.port.proof(proofOf('client-unknown', 'unknown-record'));
      await flush();
      expect((await r.ledger.status('keyed-unknown'))?.state).toBe('proven');
      expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
      expect(r.store.entries.get('keyed-unknown')?.words).toBeUndefined();
    });
  }
  test('a keyed proof belongs to the keyed send even when a typed send acked first', async () => {
    const r = rig();
    await send(r, 'typed', ['typed'], 'yes');
    await send(r, 'keyed', ['app-server'], 'yes');
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    r.port.settle(r.port.requests[1]!, { result: 'acked', key: 'client-1' });
    await flush();
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('client-1', 'record-1'));
    await flush();
    expect((await r.ledger.status('keyed'))?.state).toBe('proven');
    expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
  });

  test('a cached proof waits while its same-word keyed send has not answered', async () => {
    const r = rig();
    await send(r, 'typed', ['typed'], ' yes ');
    await send(r, 'keyed', ['app-server'], 'yes');
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('client-1', 'record-1'));
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
    r.port.settle(r.port.requests[1]!, { result: 'acked', key: 'client-1' });
    await flush();
    expect((await r.ledger.status('keyed'))?.state).toBe('proven');
    expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
  });

  test('all cached keys of a consumed record are discarded', async () => {
    const r = rig();
    await send(r, 'keyed', ['app-server'], 'yes');
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('client-1', 'record-1'));
    r.port.proof(proofOf('turn-1', 'record-1'));
    await flush();
    r.port.settle(r.port.requests[0]!, { result: 'acked', key: 'client-1' });
    await flush();
    await send(r, 'typed', ['typed'], 'yes');
    r.port.settle(r.port.requests[1]!, { result: 'acked' });
    await flush();
    expect((await r.ledger.status('keyed'))?.state).toBe('proven');
    expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
    expect(r.store.entries.get('keyed')?.attempts[0]).toMatchObject({ recordId: 'record-1' });
  });

  test('a re-read record stays consumed after a daemon restart', async () => {
    const first = rig();
    await send(first, 'first', ['typed'], 'yes');
    first.port.settle(first.port.requests[0]!, { result: 'acked' });
    await flush();
    first.texts.set('record-1', 'yes');
    first.port.proof(proofOf('uuid-1', 'record-1'));
    await flush();
    first.ledger.dispose();
    const r = rig({}, first.store);
    // Proof replay can start before recover, or even before the next send.
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('another-key', 'record-1'));
    await flush();
    await r.ledger.recover();
    await send(r, 'second', ['typed'], 'yes');
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    r.port.proof(proofOf('uuid-1', 'record-1'));
    await flush();
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('second'))?.state).toBe('unconfirmed');
    expect((await r.ledger.status('first'))?.state).toBe('proven');
  });

  test('two typed sends and one record leave the second unconfirmed, even with a burst of proofs', async () => {
    const r = rig();
    await send(r, 'first', ['typed'], 'yes');
    await send(r, 'second', ['typed'], 'yes');
    for (const request of r.port.requests) r.port.settle(request, { result: 'acked' });
    await flush();
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('uuid-1', 'record-1'));
    r.port.proof(proofOf('another-key', 'record-1'));
    await flush();
    r.port.proof(proofOf('uuid-1', 'record-1'));
    await flush();
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('first'))?.state).toBe('unconfirmed');
    expect((await r.ledger.status('second'))?.state).toBe('unconfirmed');
  });

  test('same-word typed sends take distinct records in ack order', async () => {
    const r = rig();
    await send(r, 'first-handed', ['typed'], 'yes');
    await send(r, 'first-acked', ['typed'], 'yes');
    r.port.settle(r.port.requests[1]!, { result: 'acked' });
    await flush();
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('uuid-1', 'record-1'));
    await flush();
    expect((await r.ledger.status('first-acked'))?.state).toBe('awaiting-proof');
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    r.texts.set('record-2', 'yes');
    r.port.proof(proofOf('uuid-2', 'record-2'));
    await flush();
    expect((await r.ledger.status('first-acked'))?.state).toBe('proven');
    expect((await r.ledger.status('first-handed'))?.state).toBe('proven');
    expect(new Set([...r.store.entries.values()].map(entry => entry.attempts[0]?.recordId)).size).toBe(2);
  });

  for (const result of ['refused', 'unknown'] as const) {
    test(`a handed keyed send settling ${result} frees the waiting words proof`, async () => {
      const r = rig();
      await send(r, 'typed', ['typed'], 'yes');
      await send(r, 'keyed', ['app-server'], 'yes');
      r.port.settle(r.port.requests[0]!, { result: 'acked' });
      await flush();
      r.texts.set('record-1', 'yes');
      r.port.proof(proofOf('uuid-1', 'record-1'));
      await flush();
      expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
      const answer = {
        result,
        reason: 'not confirmed by channel',
        ...(result === 'unknown' ? { key: 'protocol-id' } : {}),
      };
      r.port.settle(r.port.requests[1]!, answer);
      await flush();
      expect((await r.ledger.status('typed'))?.state).toBe('proven');
    });
  }

  test('recovery preserves ack order when sends were handed in the opposite order', async () => {
    const first = rig();
    await send(first, 'handed-first', ['typed'], 'yes');
    await send(first, 'acked-first', ['typed'], 'yes');
    first.port.settle(first.port.requests[1]!, { result: 'acked' });
    await flush();
    first.port.settle(first.port.requests[0]!, { result: 'acked' });
    await flush();
    first.ledger.dispose();
    const r = rig({}, first.store);
    await r.ledger.recover();
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('uuid-1', 'record-1'));
    await flush();
    expect((await r.ledger.status('acked-first'))?.state).toBe('awaiting-proof');
    expect((await r.ledger.status('handed-first'))?.state).toBe('awaiting-proof');
  });

  test('recovery registers every keyed owner before reading typed evidence', async () => {
    const first = rig();
    await send(first, 'typed', ['typed'], 'yes');
    await send(first, 'keyed', ['app-server'], 'yes');
    first.port.settle(first.port.requests[0]!, { result: 'acked' });
    await flush();
    first.port.settle(first.port.requests[1]!, { result: 'acked', key: 'client-1' });
    await flush();
    first.ledger.dispose();
    const r = rig({}, first.store);
    r.texts.set('record-1', 'yes');
    r.evidence = { kind: 'found', proof: proofOf('client-1', 'record-1') };
    await r.ledger.recover();
    expect((await r.ledger.status('keyed'))?.state).toBe('proven');
    expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
  });

  test('evidence can prove an expired recovered ack, but the same evidence cannot prove another send', async () => {
    const first = rig();
    await send(first, 'first', ['typed'], 'yes');
    first.port.settle(first.port.requests[0]!, { result: 'acked' });
    await flush();
    first.ledger.dispose();
    const r = rig({}, first.store);
    await r.clock.advance(WINDOW_MS * 2);
    r.texts.set('record-1', 'yes');
    r.evidence = { kind: 'found', proof: proofOf('uuid-1', 'record-1') };
    await r.ledger.recover();
    expect((await r.ledger.status('first'))?.state).toBe('proven');
    await send(r, 'second', ['typed'], 'yes');
    r.port.settle(r.port.requests[0]!, { result: 'unknown', reason: 'link lost' });
    await flush();
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('second'))?.state).toBe('unconfirmed');
  });

  test('a refused first channel that falls to a still-handed channel keeps words waiting', async () => {
    const r = rig();
    await send(r, 'typed', ['typed'], 'yes');
    await send(r, 'fallback', ['mcp-channel', 'typed'], 'yes');
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    r.texts.set('record-1', 'yes');
    r.port.proof(proofOf('uuid-1', 'record-1'));
    r.port.settle(r.port.requests[1]!, { result: 'refused', reason: 'no channel' });
    await flush();
    expect((await r.ledger.status('typed'))?.state).toBe('awaiting-proof');
    r.port.settle(r.port.requests[2]!, { result: 'refused', reason: 'nothing typed' });
    await flush();
    expect((await r.ledger.status('typed'))?.state).toBe('proven');
  });
});
