import { expect, test } from 'bun:test';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { rig, flush } from './support.ts';

const words = 'Invented equal native and typed words.';

test('native-key-only composition never replaces a missing native key with matching words', async () => {
  const f = rig({ nativeKeysOnly: true });
  try {
    await f.ledger.send({ sendId: 'invented-native', text: words, matchWords: wordKey(words), order: ['app-server'] });
    f.port.settle(f.port.requests[0]!, { result: 'acked' });
    await flush();
    f.texts.set('invented-record', words);
    f.port.proof({ key: 'invented-unrelated-key', recordId: 'invented-record', via: 'transcript' });
    await flush();
    expect((await f.ledger.status('invented-native'))?.state).toBe('awaiting-proof');
    expect((await f.store.get('invented-native'))?.attempts[0]?.recordId).toBeUndefined();
  } finally {
    f.ledger.dispose();
  }
});

test('an unresolved native send reserves equal-word records until its exact key lets the remaining record prove the typed send', async () => {
  const f = rig({ nativeKeysOnly: true });
  try {
    await f.ledger.send({ sendId: 'invented-native', text: words, matchWords: wordKey(words), order: ['app-server'] });
    const native = f.port.requests[0]!;
    f.port.settle(native, { result: 'unknown', reason: 'invented interrupted native reply' });
    await flush();
    await f.ledger.send({ sendId: 'invented-typed', text: words, order: ['typed'] });
    f.port.settle(f.port.requests[1]!, { result: 'acked' });
    await flush();
    for (const recordId of ['invented-first-record', 'invented-second-record']) {
      f.texts.set(recordId, words);
      f.port.proof({ key: `unassigned-${recordId}`, recordId, via: 'transcript' });
      await flush();
    }
    expect((await f.ledger.status('invented-native'))?.state).toBe('unconfirmed');
    expect((await f.ledger.status('invented-typed'))?.state).toBe('awaiting-proof');
    f.port.settle(native, { result: 'acked', key: 'invented-native-key' });
    await flush();
    expect((await f.ledger.status('invented-native'))?.state).toBe('unconfirmed');
    expect((await f.ledger.status('invented-typed'))?.state).toBe('awaiting-proof');
    f.port.proof({ key: 'invented-native-key', recordId: 'invented-first-record', via: 'transcript' });
    await flush();
    expect((await f.ledger.status('invented-native'))?.state).toBe('proven');
    expect((await f.ledger.status('invented-typed'))?.state).toBe('proven');
    expect((await f.store.get('invented-native'))?.attempts[0]?.recordId).toBe('invented-first-record');
    expect((await f.store.get('invented-typed'))?.attempts[0]?.recordId).toBe('invented-second-record');
    expect(f.port.requests).toHaveLength(2);
  } finally {
    f.ledger.dispose();
  }
});
