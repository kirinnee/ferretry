import { expect, test } from 'bun:test';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { MemoryStore, rig, flush } from './support.ts';

/** Fault injection at the real state port's 1 MiB encoded-record boundary. Every individual entry fits. */
class CappedStore extends MemoryStore {
  markerBytes = 0;
  override async putGroup(...args: Parameters<MemoryStore['putGroup']>): Promise<void> {
    const bytes = Buffer.byteLength(JSON.stringify({ entries: args[0], sourceGapThrough: args[4] }));
    if (args[4] !== undefined) this.markerBytes = bytes;
    if (bytes > 1024 * 1024) throw new Error('invented state port: the encoded record exceeds 1 MiB');
    await super.putGroup(...args);
  }
}

test('a source gap among many long prepared payloads stays within one record and never blocks all later hands', async () => {
  const store = new CappedStore();
  const f = rig(
    {
      prepareTyped: async entry => {
        const text = `Read the invented pointer for ${entry.sendId}.`;
        return { text, matchWords: wordKey(text) };
      },
    },
    store,
  );
  try {
    const text = 'Invented paragraph.\n'.repeat(5_000);
    for (let index = 0; index < 20; index += 1) {
      await f.ledger.send({ sendId: `invented-${index}`, text, order: ['typed'] });
      f.port.settle(f.port.requests.at(-1)!, { result: 'acked' });
      await flush();
    }
    f.ledger.sourceGap();
    await flush();
    const sent = await f.ledger
      .send({ sendId: 'invented-after-gap', text: 'Invented next words.', order: ['typed'] })
      .then(
        () => true,
        () => false,
      );
    expect(sent).toBe(true);
    expect(f.port.requests).toHaveLength(21);
    expect(store.markerBytes).toBeGreaterThan(0);
    expect(store.markerBytes).toBeLessThan(100);
    expect((await store.get('invented-0'))?.text).toBe(text);
    expect((await store.get('invented-after-gap'))?.attempts[0]?.handedOrder).toBeGreaterThan(store.sourceGapThrough);
  } finally {
    f.ledger.dispose();
  }
});

test('ambiguity display updates for twenty long native reservations never become an oversized cohort write', async () => {
  const store = new CappedStore();
  const f = rig({ nativeKeysOnly: true }, store);
  const text = 'Invented long native paragraph.\n'.repeat(3_000);
  try {
    for (let index = 0; index < 20; index += 1) {
      await f.ledger.send({ sendId: `invented-native-${index}`, text, order: ['app-server'] });
      f.port.settle(f.port.requests.at(-1)!, { result: 'unknown', reason: 'Invented missing native key.' });
      await flush();
    }
    // This USER is a reservation only: no native send may be proved from its words.
    f.texts.set('invented-native-record', text);
    f.port.proof({ key: 'invented-unassigned', recordId: 'invented-native-record', via: 'transcript' });
    await flush();
    const sent = await f.ledger
      .send({ sendId: 'invented-after-ambiguity', text: 'Invented distinct words.', order: ['app-server'] })
      .then(
        () => true,
        () => false,
      );
    expect(sent).toBe(true);
    expect(f.port.requests).toHaveLength(21);
    expect((await store.get('invented-native-0'))?.text).toBe(text);
    expect((await f.ledger.status('invented-native-0'))?.state).toBe('unconfirmed');
  } finally {
    f.ledger.dispose();
  }
});

test('idle and drain facts for twenty long claims stay bounded without dropping the original prose', async () => {
  const store = new CappedStore();
  const process = { id: '0123456789abcdef', orderedTyped: true };
  const f = rig(
    {
      process,
      processIdentity: async () => 'invented-old-process',
      prepareTyped: async entry => ({
        text: `Invented pointer ${entry.sendId}.`,
        matchWords: wordKey(`Invented pointer ${entry.sendId}.`),
      }),
    },
    store,
  );
  const text = 'Invented retained original.\n'.repeat(3500);
  try {
    for (let index = 0; index < 20; index += 1) {
      await f.ledger.send({ sendId: `invented-claim-${index}`, text, order: ['typed'] });
      f.port.settle(f.port.requests.at(-1)!, { result: 'acked' });
      await flush();
    }
    await f.clock.advance(60001);
    await flush();
    await f.ledger.idle(
      'invented-new-process',
      Array.from({ length: 20 }, (_, index) => ({ sendId: `invented-claim-${index}`, at: f.clock.now() })),
    );
    await f.ledger.drained(process.id);
    expect((await store.get('invented-claim-0'))?.text).toBe(text);
    expect((await store.get('invented-claim-19'))?.attempts[0]).toMatchObject({
      sourceDrained: true,
      idleFences: [{ processIdentity: 'invented-new-process', at: f.clock.now() }],
    });
    expect((await f.ledger.status('invented-claim-19'))?.state).toBe('unconfirmed');
  } finally {
    f.ledger.dispose();
  }
});
