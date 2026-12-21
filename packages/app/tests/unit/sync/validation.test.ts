import { expect, test } from 'bun:test';
import { type HeldObject, MemorySyncCache } from '../../../src/sync/cache.ts';
import { SyncStore, type SyncStoreDeps } from '../../../src/sync/store.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

const version = (seq: number) => ({ epoch: 1, seq });
const good = { count: 1 };
const reset = (snapshot: unknown, seq = 1, object = 'doc:a') => ({
  t: 'sync-reset',
  object,
  snapshot,
  version: version(seq),
  more: false,
});

function rig(
  kinds = {
    doc: {
      requestIds: () => [],
      validate: (value: unknown) =>
        typeof value === 'object' && value !== null && typeof (value as { count?: unknown }).count === 'number',
    },
  },
  cache = new MemorySyncCache(),
) {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const store = new SyncStore({
    daemonId: 'machine',
    transport,
    cache,
    timers,
    wake: new ManualWake(),
    now: () => 1,
    random: () => 1,
    kinds,
  } as SyncStoreDeps);
  return { store, transport, timers, cache };
}

test('a rejected document never becomes a resume point or a saved value; a second fresh reset is unsupported', async () => {
  const { store, transport, cache, timers } = rig();
  await store.start();
  store.follow('doc:a');
  store.follow('other:b');
  transport.last.open();
  transport.last.frame(reset(good));
  await store.flush();
  transport.last.frame(reset({ futureShape: true }, 2));
  expect(store.get('doc:a')).toMatchObject({ status: 'unreadable', value: good, version: undefined });
  expect(JSON.parse(transport.last.sent.at(-1)!).objects).toEqual([{ id: 'doc:a', from: 'none' }]);
  await store.flush();
  expect((await cache.load('machine'))[0]?.version).toEqual(version(1));
  transport.last.frame(reset({ futureShape: true }, 2));
  expect(store.get('doc:a')?.status).toBe('unsupported');
  const sent = transport.last.sent.length;
  transport.last.frame(reset(good, 3));
  transport.last.frame({ t: 'sync-idle', object: 'doc:a', version: version(2) });
  expect(store.get('doc:a')?.status).toBe('unsupported');
  expect(transport.last.sent).toHaveLength(sent);
  transport.last.frame(reset('other', 1, 'other:b'));
  expect(store.get('other:b')).toMatchObject({ status: 'live', value: 'other' });
  expect(store.connection()).toBe('live');
  await store.stop();
  expect(timers.pending).toBe(0);
});

test('the result of a change is validated, and a valid fresh reset recovers from unreadable', async () => {
  const { store, transport } = rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame(reset(good));
  transport.last.frame({
    t: 'sync-change',
    object: 'doc:a',
    version: version(2),
    change: { op: 'patch', patch: [{ op: 'replace', path: '/count', value: 'future' }] },
  });
  expect(store.get('doc:a')).toMatchObject({ status: 'unreadable', value: good, version: undefined });
  transport.last.frame(reset({ count: 2 }, 2));
  expect(store.get('doc:a')).toMatchObject({ status: 'live', value: { count: 2 }, version: version(2) });
  transport.last.frame(reset('unreadable', 3));
  expect(store.get('doc:a')?.status).toBe('unreadable');
  await store.stop();
});

test('invalid cached documents and a throwing validator are ignored before asking from none', async () => {
  for (const validate of [
    () => false,
    () => {
      throw new Error('unknown document');
    },
  ]) {
    const cache = new MemorySyncCache();
    const row: HeldObject = {
      id: 'doc:a',
      version: version(9),
      value: 'old-shape',
      asOf: 1,
      usedAt: 1,
      more: false,
      gaps: [],
    };
    await cache.commit('machine', [row], []);
    const { store, transport } = rig({ doc: { requestIds: () => [], validate } }, cache);
    const starting = store.start();
    store.follow('doc:a');
    await starting;
    expect(store.get('doc:a')).toMatchObject({ status: 'loading', value: undefined, version: undefined });
    transport.last.open();
    expect(JSON.parse(transport.last.sent[0]!).objects[0].from).toBe('none');
    transport.last.frame(reset(good));
    expect(store.get('doc:a')?.status).toBe('unreadable');
    await store.stop();
  }
});

test.each(['retry', 'reconnect'] as const)('unsupported ends on %s and asks only this object afresh', async action => {
  const { store, transport, timers } = rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame(reset('future'));
  transport.last.frame(reset('future'));
  expect(store.get('doc:a')?.status).toBe('unsupported');
  if (action === 'retry') store.retry();
  else {
    transport.last.drop();
    timers.advance(1000);
    transport.last.open();
  }
  expect(store.get('doc:a')?.status).toBe('loading');
  expect(JSON.parse(transport.last.sent.at(-1)!).objects).toEqual([{ id: 'doc:a', from: 'none' }]);
  transport.last.frame(reset(good));
  expect(store.get('doc:a')?.status).toBe('live');
  await store.stop();
});

test('not ready has no frame: an unanswered subscribe stays loading without a retry timer', async () => {
  const { store, transport, timers } = rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  timers.advance(10_000);
  expect(store.get('doc:a')).toMatchObject({ status: 'loading', value: undefined, version: undefined });
  expect(timers.pending).toBe(0);
  expect(transport.last.sent).toHaveLength(1);
  transport.last.frame(reset(good));
  expect(store.get('doc:a')?.status).toBe('live');
  await store.stop();
});
