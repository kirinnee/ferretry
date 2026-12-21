import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

test('evicting a deferred ordering check says less: its positive fact never closes an older send', async () => {
  const r = rig({ process: { id: 'invented-file', orderedTyped: true } });
  try {
    await send(r, 'old', ['typed'], 'Invented older words.');
    r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
    await flush();
    for (let n = 0; n < 257; n += 1) {
      await send(r, `b-${n}`, ['typed'], 'Invented equal later words.');
      r.port.settle(r.port.requests.at(-1)!, { result: 'acked', key: `key-b-${n}` });
      await flush();
      // Only the first, eventually evicted fact has source order that could close the older send.
      r.sources.set(`record-b-${n}`, {
        processId: n === 0 ? 'invented-file' : 'another-invented-file',
        position: n + 10,
      });
    }
    await send(r, 'blocker', ['typed'], 'Invented blocker words.');
    const put = r.store.put.bind(r.store);
    let blocked = true;
    r.store.put = async entry => {
      if (blocked) throw new Error('invented disk full');
      await put(entry);
    };
    r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
    await flush();
    blocked = false;
    r.evidence = async query =>
      query.sendId.startsWith('b-')
        ? { kind: 'found', proof: proofOf(`key-${query.sendId}`, `record-${query.sendId}`) }
        : { kind: 'unknown' };
    await r.ledger.recover();
    expect([...r.store.entries.values()].filter(entry => entry.attempts.at(-1)?.phase === 'proven')).toHaveLength(257);
    expect((await r.ledger.status('old'))?.state).toBe('awaiting-proof');
    const get = r.store.get.bind(r.store);
    const rechecked: string[] = [];
    r.store.get = async sendId => {
      if (sendId.startsWith('b-')) rechecked.push(sendId);
      return await get(sendId);
    };
    await r.clock.advance(1_000);
    await flush();
    expect(rechecked).toHaveLength(256);
    expect(rechecked).not.toContain('b-0');
    expect((await r.ledger.status('old'))?.state).toBe('awaiting-proof');
    expect(r.port.requests).toHaveLength(259);
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('old'))?.state).toBe('unconfirmed');
  } finally {
    r.ledger.dispose();
  }
});
