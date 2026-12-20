import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore } from '../../../daemon/adapters/attempt-store.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

const at = instantFromEpochMs(1_800_000_000_000);
const proven = (sendId: string, recordId = `record-${sendId}`): SendEntry => ({
  sendId,
  order: ['mcp-channel'],
  attempts: [{ n: 1, channel: 'mcp-channel', phase: 'proven', at, key: sendId, recordId }],
});
const options = { keepFinished: 0, slackLines: 0, trackProjection: true };

test('unpublished fates survive the finished-row cap, compaction and restart until their exact snapshot is acknowledged', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AttemptsFile]);
  const store = await AttemptStateStore.open(state, 'invented-ferret', options);
  for (let n = 0; n < 205; n += 1) await store.put(proven(`send-${n}`));
  let reopened = await AttemptStateStore.open(state, 'invented-ferret', options);
  expect(await reopened.pendingProjections()).toHaveLength(205);
  const first = (await reopened.get('send-0'))!;
  expect(first.projectionPending).toBe(true);
  expect(await reopened.acknowledgeProjection(first)).toBe(true);
  reopened = await AttemptStateStore.open(state, 'invented-ferret', options);
  expect(await reopened.pendingProjections()).toHaveLength(204);
  expect(await reopened.get('send-0')).toBeUndefined();
  expect((await reopened.snapshot()).consumedRecords).toContain('record-send-0');
});

test('an ack of an older snapshot never clears a newer fate or a later proof', async () => {
  const folder = new MemoryStateFolder();
  const store = await AttemptStateStore.open(folder.port([AttemptsFile]), 'invented-ferret', options);
  await store.put({ ...proven('a'), attempts: [{ n: 1, channel: 'mcp-channel', phase: 'unconfirmed', at }] });
  const uncertain = (await store.get('a'))!;
  await store.put(proven('a'));
  expect(await store.acknowledgeProjection(uncertain)).toBe(false);
  const delivered = (await store.get('a'))!;
  expect(delivered.attempts[0]?.phase).toBe('proven');
  expect(delivered.projectionPending).toBe(true);
  expect(await store.acknowledgeProjection(delivered)).toBe(true);
  expect(await store.acknowledgeProjection(delivered)).toBe(false);
  expect(await store.pendingProjections()).toEqual([]);
});

test('a failed projection acknowledgement leaves the same durable debt after restart', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AttemptsFile]);
  let blocked = false;
  let changes = 0;
  const store = await AttemptStateStore.open(
    {
      ...state,
      append: async (...args) => {
        if (blocked) throw new Error('invented disk full');
        return await state.append(...args);
      },
    },
    'invented-ferret',
    {
      ...options,
      changed: () => {
        changes += 1;
      },
    },
  );
  await store.putGroup([proven('a'), proven('b')]);
  expect(changes).toBe(1);
  const expected = (await store.get('a'))!;
  blocked = true;
  await expect(store.acknowledgeProjection(expected)).rejects.toThrow('invented disk full');
  expect(changes).toBe(1);
  const reopened = await AttemptStateStore.open(state, 'invented-ferret', options);
  expect((await reopened.pendingProjections()).map(entry => entry.sendId)).toEqual(['a', 'b']);
});

test('normal stores and non-final moves incur no projection debt, and a broken change listener cannot undo a committed fate', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AttemptsFile]);
  const ordinary = await AttemptStateStore.open(state, 'ordinary');
  await ordinary.put(proven('a'));
  expect(await ordinary.pendingProjections()).toEqual([]);
  expect(await ordinary.acknowledgeProjection((await ordinary.get('a'))!)).toBe(false);
  const tracked = await AttemptStateStore.open(state, 'tracked', {
    trackProjection: true,
    changed: () => {
      throw new Error('listener failed');
    },
  });
  await tracked.put({ ...proven('b'), attempts: [{ n: 1, channel: 'mcp-channel', phase: 'handed', at }] });
  expect(await tracked.pendingProjections()).toEqual([]);
  await tracked.putGroup([proven('b')]);
  expect((await tracked.pendingProjections()).map(entry => entry.sendId)).toEqual(['b']);
});
