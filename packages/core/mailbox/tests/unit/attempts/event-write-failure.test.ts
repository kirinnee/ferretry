import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send, WINDOW_MS, type MemoryStore } from './support.ts';

function failWrites(store: MemoryStore) {
  let failing = true;
  const put = store.put.bind(store);
  const group = store.putGroup.bind(store);
  const proofs = store.updateProofs.bind(store);
  const check = () => {
    if (failing) throw new Error('invented disk full');
  };
  store.put = async entry => {
    check();
    await put(entry);
  };
  store.putGroup = async (...args) => {
    check();
    await group(...args);
  };
  store.updateProofs = async (...args) => {
    check();
    await proofs(...args);
  };
  return () => {
    failing = false;
  };
}

test('a failed ack stays handed on disk, retries in its lane, warns once and never sends twice', async () => {
  const r = rig();
  try {
    await send(r, 'a', ['typed']);
    const restore = failWrites(r.store);
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('in-flight');
    await r.clock.advance(999);
    await flush();
    expect(r.anomalies).toHaveLength(1);
    await r.clock.advance(1);
    await flush();
    restore();
    await r.clock.advance(1_999);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('in-flight');
    await r.clock.advance(1);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    expect(r.port.requests).toHaveLength(1);
    expect(r.anomalies).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});

test('a proof whose cohort write failed is retried without a second transcript event', async () => {
  const r = rig();
  try {
    await send(r, 'a', ['typed']);
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    r.texts.set('a-record', 'words of a');
    const restore = failWrites(r.store);
    r.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    restore();
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('proven');
    expect(r.port.requests).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});

test('a failed expiry write is owned and retried, with its last committed ack still visible', async () => {
  const r = rig();
  try {
    await send(r, 'a', ['typed']);
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    const restore = failWrites(r.store);
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    restore();
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('unconfirmed');
    expect(r.anomalies).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});

test('a restart during write failure recovers handed as unknown, without resending', async () => {
  const r = rig();
  await send(r, 'a', ['typed']);
  const restore = failWrites(r.store);
  r.port.settle(r.port.requests[0]!, { result: 'acked' });
  await flush();
  r.ledger.dispose();
  restore();
  const next = rig({}, r.store);
  try {
    await next.ledger.recover();
    expect((await next.ledger.status('a'))?.state).toBe('unconfirmed');
    expect(next.port.requests).toHaveLength(0);
    await r.clock.advance(40_000);
    await flush();
    expect((await next.ledger.status('a'))?.state).toBe('unconfirmed');
  } finally {
    next.ledger.dispose();
  }
});

for (const result of ['refused', 'unknown'] as const)
  test(`retry continues a partially committed ${result} answer from its durable phase`, async () => {
    const r = rig();
    try {
      await send(r, 'a');
      const put = r.store.put.bind(r.store);
      let fail = true;
      r.store.put = async entry => {
        const phase = entry.attempts.at(-1)?.phase;
        if (fail && (phase === 'prepared' || phase === 'unconfirmed')) {
          fail = false;
          throw new Error('disk full');
        }
        await put(entry);
      };
      r.port.settle(r.port.requests[0]!, { result, reason: 'invented answer' });
      await flush();
      expect((await r.store.get('a'))?.attempts.at(-1)?.phase).toBe(result);
      await r.clock.advance(1_000);
      await flush();
      expect((await r.store.get('a'))?.attempts.at(-1)?.phase).toBe(result === 'refused' ? 'handed' : 'unconfirmed');
      expect(r.port.requests).toHaveLength(result === 'refused' ? 2 : 1);
    } finally {
      r.ledger.dispose();
    }
  });

test('retry of a committed ack still applies the shared-turn rule after its second write failed', async () => {
  const r = rig();
  try {
    await send(r, 'a');
    r.port.settle(r.port.requests[0]!, { result: 'acked', key: 'shared-key' });
    await flush();
    await send(r, 'b');
    const put = r.store.put.bind(r.store);
    let fail = true;
    r.store.put = async entry => {
      if (entry.sendId === 'b' && entry.attempts.at(-1)?.phase === 'unconfirmed' && fail) {
        fail = false;
        throw new Error('disk full');
      }
      await put(entry);
    };
    r.port.settle(r.port.requests[1]!, { result: 'acked', key: 'shared-key' });
    await flush();
    expect((await r.ledger.status('b'))?.state).toBe('awaiting-proof');
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('b'))?.state).toBe('unconfirmed');
    expect(r.port.requests).toHaveLength(2);
  } finally {
    r.ledger.dispose();
  }
});

test('a receipt queued behind a failed event keeps its arrival before a later hand', async () => {
  const r = rig();
  try {
    await send(r, 'a', ['typed']);
    const restore = failWrites(r.store);
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    r.texts.set('earlier-record', 'words of b');
    r.port.proof(proofOf('earlier-key', 'earlier-record'));
    await flush();
    restore();
    await send(r, 'b', ['typed']);
    r.port.settle(r.port.requests[1]!, { result: 'acked' });
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('b'))?.state).toBe('awaiting-proof');
    expect(r.port.requests).toHaveLength(2);
  } finally {
    r.ledger.dispose();
  }
});
