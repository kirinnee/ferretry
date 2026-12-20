import { expect, test } from 'bun:test';
import type { AttemptResult, TailDeliveryRequest } from '@ferretry/core-ferrets/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore } from '../../../daemon/adapters/attempt-store.ts';
import type { SendEntry, StoredAttempt } from '../../../daemon/lib/attempts/rules.ts';
import { ledgerDelivery } from '../../../daemon/lib/attempts/executor.ts';

const request: TailDeliveryRequest = {
  ferretId: 'invented-ferret',
  sendId: 'invented-send',
  n: 1,
  channel: 'typed',
  text: 'Invented words.',
};
const answer: AttemptResult = { result: 'acked', key: 'invented-key' };
const row = (phase: StoredAttempt['phase'] = 'handed'): SendEntry => ({
  sendId: request.sendId,
  text: request.text,
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', phase, at: instantFromEpochMs(1000) }],
});
const world = async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AttemptsFile]);
  const store = await AttemptStateStore.open(state, request.ferretId);
  return { state, store, folder };
};

test('concurrent requests consume one durable physical permission; only the running executor keeps its answer', async () => {
  const w = await world();
  await w.store.put(row());
  const before = w.folder.raw(AttemptsFile, request.ferretId);
  expect(await w.store.canExecute(request)).toBe(true);
  expect(await w.store.canExecute(request)).toBe(true);
  expect(w.folder.raw(AttemptsFile, request.ferretId)).toEqual(before);
  let sent = 0;
  let release!: () => void;
  let entered!: () => void;
  const physical = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const make = (store: AttemptStateStore) =>
    ledgerDelivery({
      owns: async () => true,
      open: async () => store,
      delivery: start => ({
        deliver: async request => {
          await start(request);
          expect((await store.get(request.sendId))?.attempts[0]?.execution).toEqual({ started: true });
          sent += 1;
          entered();
          await gate;
          return answer;
        },
      }),
    });
  const executor = make(w.store);
  const first = executor.deliver(request);
  await physical;
  expect(await executor.deliver(request)).toMatchObject({ result: 'unknown' });
  release();
  expect(await first).toEqual(answer);
  expect(await executor.deliver(request)).toEqual(answer);
  const reopened = await AttemptStateStore.open(w.state, request.ferretId);
  expect(await make(reopened).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(sent).toBe(1);
  expect(await reopened.canExecute(request)).toBe(false);
});

test('a restart after the started write, before any answer, never runs the physical executor', async () => {
  const w = await world();
  await w.store.put(row());
  expect(await w.store.claimExecution(request)).toBe(true);
  const reopened = await AttemptStateStore.open(w.state, request.ferretId);
  expect(await reopened.claimExecution(request)).toBe(false);
});

test('stale single and cohort writes preserve the started fence and a proof through compaction and restart', async () => {
  const w = await world();
  const store = await AttemptStateStore.open(w.state, request.ferretId, { slackLines: 0 });
  const stale = row();
  await store.put(stale);
  await store.claimExecution(request);
  await store.put(stale);
  await store.putGroup([stale]);
  expect(await store.claimExecution(request)).toBe(false);
  await store.putGroup([{ ...stale, attempts: [{ ...stale.attempts[0]!, phase: 'proven', key: 'record-key' }] }]);
  const reopened = await AttemptStateStore.open(w.state, request.ferretId);
  expect(await reopened.claimExecution(request)).toBe(false);
  expect((await reopened.get(request.sendId))?.attempts[0]).toMatchObject({
    phase: 'proven',
    key: 'record-key',
    execution: { started: true },
  });
});

test('missing and evicted sends, mismatched attempts, altered text and every non-handed phase give no physical permission', async () => {
  const w = await world();
  expect(await w.store.canExecute(request)).toBe(false);
  expect(await w.store.claimExecution(request)).toBe(false);
  for (const phase of ['prepared', 'acked', 'unknown', 'unconfirmed', 'refused', 'proven'] as const) {
    await w.store.put(row(phase));
    expect(await w.store.claimExecution(request)).toBe(false);
  }
  await w.store.put(row());
  for (const change of [{ n: 2 }, { channel: 'app-server' as const }, { text: 'Different invented words.' }])
    expect(await w.store.claimExecution({ ...request, ...change })).toBe(false);
  await w.store.put({
    ...row(),
    attempts: [...row().attempts, { n: 2, channel: 'typed', phase: 'prepared', at: instantFromEpochMs(2000) }],
  });
  expect(await w.store.claimExecution(request)).toBe(false);
  const compact = await AttemptStateStore.open(w.state, request.ferretId, { keepFinished: 0, slackLines: 0 });
  await compact.put(row('proven'));
  await compact.updateProofs([], []);
  expect(await compact.get(request.sendId)).toBeUndefined();
  expect(await compact.claimExecution(request)).toBe(false);
});
