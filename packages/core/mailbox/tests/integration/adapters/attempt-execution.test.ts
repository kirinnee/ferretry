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

test('two concurrent requests consume one durable physical permission, and a reopened executor returns its answer', async () => {
  const w = await world();
  await w.store.put(row());
  let sent = 0;
  const make = (store: AttemptStateStore) =>
    ledgerDelivery({
      owns: async () => true,
      open: async () => store,
      delivery: {
        deliver: async () => {
          expect((await store.get(request.sendId))?.attempts[0]?.execution).toEqual({ started: true });
          sent += 1;
          return answer;
        },
      },
    });
  const first = make(w.store);
  const results = await Promise.all([first.deliver(request), first.deliver(request)]);
  expect(results.filter(value => value.result === 'acked')).toHaveLength(1);
  expect(sent).toBe(1);
  const reopened = await AttemptStateStore.open(w.state, request.ferretId);
  expect(await make(reopened).deliver(request)).toEqual(answer);
  expect(sent).toBe(1);
});

test('a restart after the started write, before any answer, never runs the physical executor', async () => {
  const w = await world();
  await w.store.put(row());
  expect(await w.store.claimExecution(request)).toEqual({ kind: 'start' });
  const reopened = await AttemptStateStore.open(w.state, request.ferretId);
  expect(await reopened.claimExecution(request)).toMatchObject({ kind: 'answer', result: { result: 'unknown' } });
});

test('stale single and cohort writes preserve the started fence and its eventual answer through compaction', async () => {
  const w = await world();
  const store = await AttemptStateStore.open(w.state, request.ferretId, { slackLines: 0 });
  const stale = row();
  await store.put(stale);
  await store.claimExecution(request);
  await store.put(stale);
  await store.putGroup([stale]);
  expect(await store.claimExecution(request)).toMatchObject({ kind: 'answer', result: { result: 'unknown' } });
  await store.finishExecution(request, answer);
  await store.putGroup([{ ...stale, attempts: [{ ...stale.attempts[0]!, phase: 'proven', key: 'record-key' }] }]);
  const reopened = await AttemptStateStore.open(w.state, request.ferretId);
  expect(await reopened.claimExecution(request)).toEqual({ kind: 'answer', result: answer });
  expect((await reopened.get(request.sendId))?.attempts[0]?.phase).toBe('proven');
});

test('saving the physical answer keeps a proof written while execution was in flight, and the first answer wins', async () => {
  const w = await world();
  await w.store.put(row());
  await w.store.claimExecution(request);
  await w.store.put({
    ...row('proven'),
    text: undefined,
    attempts: [{ ...row().attempts[0]!, phase: 'proven', recordId: 'invented-record' }],
  });
  await w.store.finishExecution(request, answer);
  await w.store.finishExecution(request, { result: 'refused', reason: 'invented stale answer' });
  expect((await w.store.get(request.sendId))?.attempts[0]).toMatchObject({
    phase: 'proven',
    recordId: 'invented-record',
    execution: { started: true, result: answer },
  });
});

test('missing and evicted sends, mismatched attempts, altered text and every non-handed phase give no physical permission', async () => {
  const w = await world();
  expect(await w.store.claimExecution(request)).toMatchObject({ kind: 'answer', result: { result: 'unknown' } });
  for (const phase of ['prepared', 'acked', 'unknown', 'unconfirmed', 'refused', 'proven'] as const) {
    await w.store.put(row(phase));
    expect(await w.store.claimExecution(request)).toMatchObject({ kind: 'answer', result: { result: 'unknown' } });
  }
  await w.store.put(row());
  for (const change of [{ n: 2 }, { channel: 'app-server' as const }, { text: 'Different invented words.' }])
    expect(await w.store.claimExecution({ ...request, ...change })).toMatchObject({
      kind: 'answer',
      result: { result: 'unknown' },
    });
  await w.store.put({
    ...row(),
    attempts: [...row().attempts, { n: 2, channel: 'typed', phase: 'prepared', at: instantFromEpochMs(2000) }],
  });
  expect(await w.store.claimExecution(request)).toMatchObject({ kind: 'answer', result: { result: 'unknown' } });
  const compact = await AttemptStateStore.open(w.state, request.ferretId, { keepFinished: 0, slackLines: 0 });
  await compact.put(row('proven'));
  await compact.updateProofs([], []);
  expect(await compact.get(request.sendId)).toBeUndefined();
  expect(await compact.claimExecution(request)).toMatchObject({ kind: 'answer', result: { result: 'unknown' } });
});

test('no answer may be recorded for a missing or unstarted attempt', async () => {
  const w = await world();
  await expect(w.store.finishExecution(request, answer)).rejects.toThrow('claim');
  await w.store.put(row());
  await expect(w.store.finishExecution(request, answer)).rejects.toThrow('claim');
});
