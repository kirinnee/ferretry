import { expect, test } from 'bun:test';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { MemoryStore, rig, flush } from './support.ts';

/** Fault injection at the real state port's 1 MiB encoded-record boundary. Every individual entry fits. */
class CappedStore extends MemoryStore {
  override async putGroup(...args: Parameters<MemoryStore['putGroup']>): Promise<void> {
    if (Buffer.byteLength(JSON.stringify({ entries: args[0] })) > 1024 * 1024)
      throw new Error('invented state port: the encoded record exceeds 1 MiB');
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
  } finally {
    f.ledger.dispose();
  }
});
