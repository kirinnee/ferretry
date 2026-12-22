import { expect, test } from 'bun:test';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { flush, proofOf, rig, WINDOW_MS } from './support.ts';

const raw = 'Invented full prose with a secret-shaped example and several paragraphs.';
const pointer = 'Read the invented turn file /invented/turn-004.md.';
const maskedPointer = 'Read the invented turn file /invented/masked-turn.md.';
const payload = { text: pointer, matchWords: wordKey(maskedPointer) };

test('typed fallback persists its actual pointer and masked fingerprint before any hand', async () => {
  let prepared = 0;
  const r = rig({
    prepareTyped: async () => {
      prepared += 1;
      return payload;
    },
  });
  await r.ledger.send({
    sendId: 'a',
    text: raw,
    matchWords: wordKey('Invented masked prose.'),
    order: ['mcp-channel', 'typed'],
  });
  expect(r.port.requests[0]!.text).toBe(raw);
  expect(prepared).toBe(0);
  r.port.onRequest = async request => {
    const saved = await r.store.get('a');
    expect(request.text).toBe(pointer);
    expect(saved!.attempts.at(-1)).toMatchObject({ typedText: pointer, typedWords: payload.matchWords });
    expect(saved!.words).toBe(payload.matchWords);
    expect(saved!.text).toBe(raw);
  };
  r.port.settle(r.port.requests[0]!, { result: 'refused', reason: 'invented missing native channel' });
  await flush();
  expect(prepared).toBe(1);
  expect(r.port.requests).toHaveLength(2);
  r.port.settle(r.port.requests[1]!, { result: 'acked' });
  await flush();
  r.texts.set('pointer-record', maskedPointer);
  r.port.proof(proofOf('pointer-key', 'pointer-record'));
  await flush();
  expect((await r.ledger.status('a'))?.state).toBe('proven');
  expect((await r.store.get('a'))!.attempts.at(-1)?.typedText).toBeUndefined();
  r.ledger.dispose();
});

test('an acknowledged native attempt never prepares or types a fallback document', async () => {
  let prepared = 0;
  const r = rig({
    prepareTyped: async () => {
      prepared += 1;
      return payload;
    },
  });
  await r.ledger.send({ sendId: 'a', text: raw, order: ['mcp-channel', 'typed'] });
  r.port.settle(r.port.requests[0]!, { result: 'acked', key: 'native-key' });
  r.port.proof(proofOf('native-key', 'native-record'));
  await flush();
  expect(prepared).toBe(0);
  expect(r.port.requests.map(request => request.text)).toEqual([raw]);
  expect((await r.ledger.status('a'))?.state).toBe('proven');
  r.ledger.dispose();
});

test('a failed document write leaves a prepared send and no bytes; release can prepare it once it succeeds', async () => {
  let fail = true;
  const r = rig({
    prepareTyped: async () => {
      if (fail) throw new Error('invented file failure');
      return payload;
    },
  });
  await expect(r.ledger.send({ sendId: 'a', text: raw, order: ['typed'] })).rejects.toThrow('invented file failure');
  expect((await r.store.get('a'))?.attempts.at(-1)?.phase).toBe('prepared');
  expect(r.port.requests).toHaveLength(0);
  fail = false;
  await r.ledger.release();
  expect(r.port.requests.map(request => request.text)).toEqual([pointer]);
  r.ledger.dispose();
});

test('a saved prepared pointer survives daemon recovery without writing a second document', async () => {
  let identity: string | undefined;
  let prepared = 0;
  const deps = {
    prepareTyped: async () => {
      prepared += 1;
      return payload;
    },
    processIdentity: async () => identity,
  };
  const first = rig(deps);
  await first.ledger.send({ sendId: 'a', text: raw, order: ['typed'] });
  expect(first.port.requests).toHaveLength(0);
  expect((await first.store.get('a'))?.attempts[0]?.typedText).toBe(pointer);
  first.ledger.dispose();
  identity = 'invented-ready-process';
  const next = rig(deps, first.store);
  await next.ledger.recover();
  expect(prepared).toBe(1);
  expect(next.port.requests.map(request => request.text)).toEqual([pointer]);
  next.ledger.dispose();
});

test('expiry keeps the actual typed pointer while its word claim survives; later proof drops both in one write', async () => {
  const r = rig({ prepareTyped: async () => payload });
  try {
    await r.ledger.send({ sendId: 'a', text: raw, order: ['typed'] });
    r.port.settle(r.port.requests[0]!, { result: 'acked' });
    await flush();
    await r.clock.advance(WINDOW_MS + 1);
    await flush();
    expect((await r.ledger.status('a'))?.state).toBe('unconfirmed');
    expect((await r.store.get('a'))?.attempts[0]?.typedText).toBe(pointer);
    r.texts.set('pointer-record', maskedPointer);
    r.port.proof(proofOf('pointer-key', 'pointer-record'));
    await flush();
    const proven = (await r.store.get('a'))!;
    expect(proven.attempts[0]?.phase).toBe('proven');
    expect(proven.words).toBeUndefined();
    expect(proven.text).toBeUndefined();
    expect(proven.attempts[0]?.typedText).toBeUndefined();
  } finally {
    r.ledger.dispose();
  }
});
