import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { flush, proofOf, rig, WINDOW_MS, type Rig } from './support.ts';

const process = { id: 'invented-source', orderedTyped: true };
const identity = 'invented-process';
const oldWords = 'Invented older words.';
const newWords = 'Invented newer words.';
const source = (r: Rig, position: number) => ({
  processId: process.id,
  processIdentity: identity,
  position,
  at: r.clock.now(),
});

async function acknowledged(r: Rig, sendId: string, text: string) {
  await r.ledger.send({ sendId, text, order: ['typed'] });
  r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
  await flush();
}

test('a receipt heard after both acknowledgements holds the older fate until its own text arrives', async () => {
  const r = rig({ process, processIdentity: async () => identity });
  try {
    await acknowledged(r, 'a', oldWords);
    await acknowledged(r, 'b', newWords);
    r.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    r.texts.set('b-record', newWords);
    r.sources.set('b-record', source(r, 2));
    r.port.proof(proofOf('b-key', 'b-record'));
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    r.texts.set('a-record', oldWords);
    r.sources.set('a-record', source(r, 1));
    r.port.proof(proofOf('a-key', 'a-record'));
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('proven');
    expect((await r.ledger.status('b'))?.state).toBe('proven');
  } finally {
    r.ledger.dispose();
  }
});

for (const restart of [false, true])
  test(`overflow never converts an evicted unknown receipt into negative evidence, restart=${restart}`, async () => {
    let r = rig({ process, processIdentity: async () => identity });
    try {
      await acknowledged(r, 'a', oldWords);
      await acknowledged(r, 'b', newWords);
      for (let i = 0; i < 257; i += 1) {
        r.sources.set(`missing-${i}`, source(r, i + 1));
        r.port.proof(proofOf(`missing-key-${i}`, `missing-${i}`));
        await flush();
      }
      // All retained placeholders are now known to be unrelated; the first one is still unidentified beyond the cap.
      for (let i = 1; i < 257; i += 1) {
        r.texts.set(`missing-${i}`, `Invented unrelated words ${i}.`);
        r.port.proof(proofOf(`missing-key-${i}`, `missing-${i}`));
        await flush();
      }
      if (restart) {
        const store = r.store;
        const at = r.clock.nowMs();
        r.ledger.dispose();
        r = rig({ process, processIdentity: async () => identity }, store);
        await r.clock.advance(at - r.clock.nowMs());
        await r.ledger.recover();
      }
      r.texts.set('b-record', newWords);
      r.sources.set('b-record', source(r, 300));
      r.port.proof(proofOf('b-key', 'b-record'));
      await flush();
      expect((await r.ledger.status('b'))?.state).toBe('proven');
      expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
      await r.clock.advance(WINDOW_MS + 1);
      await flush();
      await acknowledged(r, 'c', 'Invented final words.');
      r.texts.set('c-record', 'Invented final words.');
      r.sources.set('c-record', { ...source(r, 400), at: instantFromEpochMs(r.clock.nowMs()) });
      r.port.proof(proofOf('c-key', 'c-record'));
      await flush();
      expect((await r.ledger.status('c'))?.state).toBe('proven');
      expect((await r.store.get('a'))?.attempts[0]?.sourceClosedAfter).toBe(400);
    } finally {
      r.ledger.dispose();
    }
  });
