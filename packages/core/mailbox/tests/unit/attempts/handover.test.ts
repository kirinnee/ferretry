import { expect, test } from 'bun:test';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { flush, proofOf, rig, WINDOW_MS } from './support.ts';

test('the owner guard runs before handed is written; refusal stays prepared through release and recovery', async () => {
  let allow = false;
  let checks = 0;
  const beforeHand = async () => {
    checks += 1;
    return allow;
  };
  let r = rig({ beforeHand });
  await r.ledger.send({ sendId: 'invented-send', text: 'Invented words.', order: ['typed'] });
  expect(r.port.requests).toHaveLength(0);
  expect((await r.ledger.status('invented-send'))?.state).toBe('held');
  await r.ledger.release();
  r.ledger.dispose();
  r = rig({ beforeHand }, r.store);
  await r.ledger.recover();
  expect(r.port.requests).toHaveLength(0);
  expect(checks).toBe(3);
  allow = true;
  await r.ledger.release();
  expect(r.port.requests).toHaveLength(1);
  expect(r.store.entries.get('invented-send')?.attempts[0]?.phase).toBe('handed');
  r.ledger.dispose();
});

test('an ownership read failure sends nothing and leaves a recoverable prepared attempt', async () => {
  const r = rig({
    beforeHand: async () => {
      throw new Error('invented ownership read failure');
    },
  });
  await expect(r.ledger.send({ sendId: 'invented-send', text: 'Invented words.', order: ['typed'] })).rejects.toThrow(
    'ownership',
  );
  expect(r.port.requests).toHaveLength(0);
  expect((await r.ledger.status('invented-send'))?.state).toBe('held');
  r.ledger.dispose();
});

test('a refused channel preserves the masked fingerprint for typed fallback while sending raw outbound words', async () => {
  const r = rig();
  const raw = 'Invented key SAMPLE_VALUE';
  const masked = 'Invented key [masked]';
  await r.ledger.send({
    sendId: 'invented-send',
    text: raw,
    matchWords: wordKey(masked),
    order: ['mcp-channel', 'typed'],
  });
  r.port.settle(r.port.requests[0]!, { result: 'refused', reason: 'not listening' });
  await flush();
  expect(r.port.requests.map(request => request.text)).toEqual([raw, raw]);
  expect(r.store.entries.get('invented-send')?.words).toBe(wordKey(masked));
  r.port.settle(r.port.requests[1]!, { result: 'acked' });
  await flush();
  r.texts.set('invented-record', masked);
  r.port.proof(proofOf('invented-uuid', 'invented-record'));
  await flush();
  expect((await r.ledger.status('invented-send'))?.state).toBe('proven');
  expect(r.store.entries.get('invented-send')?.matchWords).toBeUndefined();
  r.ledger.dispose();
});

test('a changed secret set changes the transcript words: unconfirmed, never another send', async () => {
  const r = rig();
  await r.ledger.send({
    sendId: 'invented-send',
    text: 'Invented key SAMPLE_VALUE',
    matchWords: wordKey('Invented key [masked]'),
    order: ['typed'],
  });
  r.port.settle(r.port.requests[0]!, { result: 'acked' });
  await flush();
  r.texts.set('invented-record', 'Invented key SAMPLE_VALUE');
  r.port.proof(proofOf('invented-uuid', 'invented-record'));
  await flush();
  await r.clock.advance(WINDOW_MS);
  await flush();
  expect((await r.ledger.status('invented-send'))?.state).toBe('unconfirmed');
  expect(r.port.requests).toHaveLength(1);
  r.ledger.dispose();
});
