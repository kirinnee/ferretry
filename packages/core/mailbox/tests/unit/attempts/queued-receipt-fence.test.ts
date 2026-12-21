import { expect, test } from 'bun:test';
import { flush, proofOf, rig, send, type Rig } from './support.ts';

test('a receipt waiting behind a failed write fences overtaking during a public recovery pass', async () => {
  const r = rig({ process: { id: 'invented-file', orderedTyped: true } });
  try {
    for (const id of ['a', 'b']) {
      await send(r, id, ['typed']);
      r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
      await flush();
    }
    await send(r, 'c', ['typed']);
    const put = r.store.put.bind(r.store);
    let fail = true;
    r.store.put = async entry => {
      if (fail) throw new Error('invented disk full');
      await put(entry);
    };
    r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
    await flush();
    r.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    fail = false;
    r.texts.set('b-record', 'words of b');
    r.sources.set('b-record', { processId: 'invented-file', position: 2 });
    r.evidence = async query =>
      query.sendId === 'b' ? { kind: 'found', proof: proofOf('b-key', 'b-record') } : { kind: 'unknown' };
    await r.ledger.recover();
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    expect((await r.ledger.status('b'))?.state).toBe('proven');
    r.texts.set('a-record', 'words of a');
    r.sources.set('a-record', { processId: 'invented-file', position: 1 });
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('proven');
  } finally {
    r.ledger.dispose();
  }
});

async function blockedQueue() {
  const r = rig({ process: { id: 'invented-file', orderedTyped: true } });
  for (const id of ['a', 'b']) {
    await send(r, id, ['typed']);
    r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
    await flush();
  }
  await send(r, 'c', ['typed']);
  const put = r.store.put.bind(r.store);
  let blocked = true;
  r.store.put = async entry => {
    if (blocked) throw new Error('invented disk full');
    await put(entry);
  };
  r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
  await flush();
  r.texts.set('b-record', 'words of b');
  r.sources.set('b-record', { processId: 'invented-file', position: 2 });
  return {
    r,
    unblock: () => {
      blocked = false;
    },
  };
}

const recoverB = (r: Rig) => {
  r.evidence = async query =>
    query.sendId === 'b' ? { kind: 'found', proof: proofOf('b-key', 'b-record') } : { kind: 'unknown' };
  return r.ledger.recover();
};

for (const failedRecheck of [false, true])
  test(`emptying the queue rechecks the missed ordering proof without another receipt, failed recheck=${failedRecheck}`, async () => {
    const { r, unblock } = await blockedQueue();
    try {
      unblock();
      await recoverB(r);
      expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
      const group = r.store.putGroup.bind(r.store);
      let fail = failedRecheck;
      r.store.putGroup = async (...args) => {
        if (fail && args[0].some(entry => entry.sendId === 'a' && entry.attempts.at(-1)?.phase === 'unconfirmed')) {
          fail = false;
          throw new Error('invented second disk failure');
        }
        await group(...args);
      };
      await r.clock.advance(1_000);
      await flush();
      if (failedRecheck) {
        expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
        await r.clock.advance(1_000);
        await flush();
      }
      expect((await r.ledger.status('a'))?.state).toBe('unconfirmed');
      expect((await r.store.get('a'))?.attempts[0]?.sourceClosedAfter).toBe(2);
      expect(r.port.requests).toHaveLength(3);
    } finally {
      r.ledger.dispose();
    }
  });

test('the event proving B waits for a later queued unidentified receipt before ordering closes A', async () => {
  const { r, unblock } = await blockedQueue();
  try {
    r.port.proof(proofOf('b-key', 'b-record'));
    r.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    unblock();
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('b'))?.state).toBe('proven');
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    r.texts.set('a-record', 'words of a');
    r.sources.set('a-record', { processId: 'invented-file', position: 1 });
    r.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('proven');
  } finally {
    r.ledger.dispose();
  }
});

test('event overflow persists a negative-evidence gap before recovery and keeps positive proof', async () => {
  const { r, unblock } = await blockedQueue();
  try {
    for (let n = 0; n < 205; n += 1) {
      r.texts.set(`foreign-${n}`, `Invented unrelated words ${n}.`);
      r.port.proof(proofOf(`foreign-key-${n}`, `foreign-${n}`));
    }
    unblock();
    await recoverB(r);
    await r.clock.advance(1_000);
    await flush();
    expect((await r.ledger.status('b'))?.state).toBe('proven');
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    expect(r.store.proofGapUntil).not.toBeNull();
    r.ledger.dispose();
    const next = rig({ process: { id: 'invented-file', orderedTyped: true } }, r.store);
    try {
      await next.clock.advance(1_000);
      await next.ledger.recover();
      await send(next, 'd', ['typed']);
      next.port.settle(next.port.requests[0]!, { result: 'acked' });
      await flush();
      next.texts.set('d-record', 'words of d');
      next.sources.set('d-record', { processId: 'invented-file', position: 4 });
      next.port.proof(proofOf('d-key', 'd-record'));
      await flush();
      expect((await next.ledger.status('d'))?.state).toBe('proven');
      expect((await next.ledger.status('a'))?.state).toBe('awaiting-proof');
    } finally {
      next.ledger.dispose();
    }
  } finally {
    r.ledger.dispose();
  }
});
