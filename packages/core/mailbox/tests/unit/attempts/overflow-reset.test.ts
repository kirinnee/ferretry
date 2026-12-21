import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { flush, proofOf, rig, send } from './support.ts';

async function overflow(identity: string | null = 'invented-old-process') {
  const state = { identity: identity ?? undefined };
  const r = rig({ cohortLimit: 1, ...(identity === null ? {} : { processIdentity: async () => state.identity }) });
  await send(r, 'a', ['typed'], 'invented first words');
  r.port.settle(r.port.requests[0]!, { result: 'acked' });
  await flush();
  await send(r, 'b', ['typed'], 'invented overflow words');
  expect(r.port.requests).toHaveLength(2);
  expect(r.store.wordsUntrusted).not.toBeNull();
  return { r, state };
}

test('a frozen empty frame of the barrier process cannot restore word proofs', async () => {
  const { r } = await overflow();
  await r.clock.advance(1);
  expect(
    await r.ledger.resetWordsAfterIdle({
      processIdentity: 'invented-old-process',
      at: r.clock.now(),
      queueEmpty: true,
    }),
  ).toBe(false);
  expect(r.store.wordsUntrusted).not.toBeNull();
  r.ledger.dispose();
});

test('unknown barrier identity, incomplete queue, and stale or future times never restore words', async () => {
  const unknown = await overflow(null);
  await unknown.r.clock.advance(1);
  expect(
    await unknown.r.ledger.resetWordsAfterIdle({
      processIdentity: 'invented-new-process',
      at: unknown.r.clock.now(),
      queueEmpty: true,
    }),
  ).toBe(false);
  unknown.r.ledger.dispose();
  const { r } = await overflow();
  const at = r.clock.now();
  await r.clock.advance(1);
  for (const time of [at, instantFromEpochMs(r.clock.nowMs() + 1), 'invalid' as typeof at]) {
    expect(
      await r.ledger.resetWordsAfterIdle({ processIdentity: 'invented-new-process', at: time, queueEmpty: true }),
    ).toBe(false);
  }
  expect(
    await r.ledger.resetWordsAfterIdle({
      processIdentity: 'invented-new-process',
      at: r.clock.now(),
      queueEmpty: false as true,
    }),
  ).toBe(false);
  r.ledger.dispose();
});

test('a new process whole-empty border survives recovery and lets future words be proven', async () => {
  const { r, state } = await overflow();
  r.port.settle(r.port.requests[1]!, { result: 'acked' });
  await flush();
  await r.clock.advance(1);
  state.identity = 'invented-new-process';
  expect(
    await r.ledger.resetWordsAfterIdle({ processIdentity: state.identity, at: r.clock.now(), queueEmpty: true }),
  ).toBe(true);
  expect(r.store.wordBarrier).toBeNull();
  expect(r.store.wordsUntrusted).toBeNull();
  const store = r.store;
  r.ledger.dispose();
  const next = rig({ cohortLimit: 1, processIdentity: async () => state.identity }, store);
  await next.clock.advance(r.clock.nowMs() - next.clock.nowMs() + 1);
  await next.ledger.recover();
  await send(next, 'c', ['typed'], 'invented future words');
  next.port.settle(next.port.requests[0]!, { result: 'acked' });
  await flush();
  next.texts.set('record-c', 'invented future words');
  next.sources.set('record-c', {
    processId: 'invented-file',
    position: 1,
    processIdentity: state.identity,
    at: next.clock.now(),
  });
  next.port.proof(proofOf('key-c', 'record-c'));
  await flush();
  expect((await next.ledger.status('c'))?.state).toBe('proven');
  expect(store.wordsUntrusted).toBeNull();
  expect(store.entries.get('a')?.words).toBeDefined();
  expect(
    await next.ledger.resetWordsAfterIdle({ processIdentity: 'another', at: next.clock.now(), queueEmpty: true }),
  ).toBe(false);
  next.ledger.dispose();
});

test('another disabled hand moves the barrier; an old late answer cannot roll it back', async () => {
  const { r, state } = await overflow();
  const old = r.port.requests[1]!;
  await r.clock.advance(1);
  state.identity = 'invented-new-process';
  await send(r, 'c', ['typed'], 'invented third words');
  const latest = r.clock.now();
  r.port.settle(old, { result: 'acked' });
  await flush();
  expect(r.store.wordBarrier).toEqual({ processIdentity: state.identity, at: latest });
  await r.clock.advance(1);
  expect(
    await r.ledger.resetWordsAfterIdle({ processIdentity: state.identity, at: r.clock.now(), queueEmpty: true }),
  ).toBe(false);
  expect(
    await r.ledger.resetWordsAfterIdle({ processIdentity: 'invented-third-process', at: latest, queueEmpty: true }),
  ).toBe(false);
  expect(
    await r.ledger.resetWordsAfterIdle({
      processIdentity: 'invented-third-process',
      at: r.clock.now(),
      queueEmpty: true,
    }),
  ).toBe(true);
  r.ledger.dispose();
});
