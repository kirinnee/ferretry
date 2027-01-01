import { expect, test } from 'bun:test';
import type { CallContext } from '../../../contract/route.ts';
import type { SocketHandler } from '../../../contract/socket.ts';
import { syncAccept, type SyncSources } from '../../../host/sync/lib/socket.ts';
import { syncSources } from '../../../host/sync/lib/sources.ts';
import {
  SYNC_CLOSES,
  SYNC_MAX_BUFFER_BYTES,
  SYNC_MAX_OBJECTS,
  SYNC_MAX_TOLD,
  SYNC_PACE_BYTES,
} from '../../../host/sync/lib/limits.ts';
import { request } from '../host/fixtures.ts';
import { append, FakeDownstream, FakeSource, PacedDownstream, text } from './support.ts';

async function attach(
  sources: SyncSources,
  down: FakeDownstream = new FakeDownstream(),
): Promise<{ handler: SocketHandler; down: FakeDownstream; send(frame: unknown): void }> {
  const accept = syncAccept(sources);
  const attachment = await accept({ request: request('GET', '/v1/sync') } as unknown as CallContext);
  const handler = await attachment(down);
  await handler.open();
  return { handler, down, send: frame => handler.fromClient(JSON.stringify(frame)) };
}
const sub = (id: string, from: unknown = 'none') => ({ t: 'sync-subscribe', objects: [{ id, from }] });

test('subscribe, then live changes: reset, then each change once', async () => {
  const source = new FakeSource();
  source.push(append('a'));
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  source.push(text('hi'));
  expect(down.frames.map(frame => (frame as { t: string }).t)).toEqual(['sync-reset', 'sync-change']);
});

test('an unknown kind and a refused object both answer gone, and are indistinguishable', async () => {
  const source = new FakeSource();
  source.allowed = false;
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('nokind:1'));
  send(sub('thing:1'));
  expect(down.frames).toEqual([
    { t: 'sync-gone', object: 'nokind:1' },
    { t: 'sync-gone', object: 'thing:1' },
  ]);
});

test('a source that throws in its guard is a no', async () => {
  const source = new FakeSource();
  source.allows = () => {
    throw new Error('boom');
  };
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  expect(down.frames).toEqual([{ t: 'sync-gone', object: 'thing:1' }]);
});

test('the guard is asked again just before each frame is written: a lost grant writes nothing more', async () => {
  const source = new FakeSource();
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  source.allowed = false;
  source.push(append('secret'));
  // The denied frame's bytes never leave; only its object is told it is gone.
  expect(down.frames.map(frame => (frame as { t: string }).t)).toEqual(['sync-reset', 'sync-gone']);
  expect(JSON.stringify(down.frames)).not.toContain('secret');
  expect(down.refused).toBe(1);
  expect(down.closes).toEqual([]);
});

test('a recheck (lease renewal or grant change) ends every object the caller lost, with gone', async () => {
  const kept = Object.assign(new FakeSource(), { kind: 'kept' });
  const lost = Object.assign(new FakeSource(), { kind: 'lost' });
  let recheck: (() => void) | undefined;
  let cancelled = 0;
  const { handler, down, send } = await attach({
    sources: () => [kept, lost],
    rechecks: listener => {
      recheck = listener;
      return () => {
        cancelled += 1;
      };
    },
  });
  send({
    t: 'sync-subscribe',
    objects: [
      { id: 'kept:1', from: 'none' },
      { id: 'lost:1', from: 'none' },
    ],
  });
  lost.allowed = false;
  recheck?.();
  expect(down.of('sync-gone')).toEqual([{ t: 'sync-gone', object: 'lost:1' }]);
  lost.allowed = true;
  lost.push(append('x'));
  expect(lost.listeners.size).toBe(0);
  kept.push(append('y'));
  expect(down.of('sync-change')).toHaveLength(1);
  handler.close();
  recheck?.();
  expect(cancelled).toBe(1);
});

test('a recheck also drops an object whose kind is no longer contributed', async () => {
  const source = new FakeSource();
  let live: FakeSource[] = [source];
  let recheck: (() => void) | undefined;
  const { down, send } = await attach({
    sources: () => live,
    rechecks: listener => {
      recheck = listener;
      return () => undefined;
    },
  });
  send(sub('thing:1'));
  live = [];
  recheck?.();
  expect(down.of('sync-gone')).toHaveLength(1);
});

test('subscribing again resumes that object from the new version; unsubscribe stops it without a word', async () => {
  const source = new FakeSource();
  source.push(append('a'));
  source.push(append('b'));
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  send(sub('thing:1', { epoch: 1, seq: 1 }));
  expect(down.frames.map(frame => (frame as { t: string }).t)).toEqual(['sync-reset', 'sync-change', 'sync-idle']);
  expect(source.listeners.size).toBe(1);
  send({ t: 'sync-unsubscribe', objects: ['thing:1', 'thing:never'] });
  expect(source.listeners.size).toBe(0);
  expect(down.frames).toHaveLength(3);
});

test('a socket follows at most so many objects; the next is a close, not a silent drop', async () => {
  const source = new FakeSource();
  const { down, send } = await attach({ sources: () => [source] });
  for (let n = 0; n < SYNC_MAX_OBJECTS; n += 1) send(sub(`thing:${n}`));
  send(sub('thing:over'));
  expect(down.closes).toEqual([SYNC_CLOSES.tooMany]);
  expect(source.listeners.size).toBe(0);
});

test('a frame that is not understood, or is binary, closes the socket', async () => {
  const a = await attach({ sources: () => [] });
  a.handler.fromClient('{"t":"nope"}');
  expect(a.down.closes).toEqual([SYNC_CLOSES.badFrame]);
  a.handler.fromClient('{"t":"nope"}');
  expect(a.down.closes).toHaveLength(1);
  const b = await attach({ sources: () => [] });
  b.handler.fromClient(new Uint8Array([1]));
  expect(b.down.closes).toEqual([SYNC_CLOSES.binary]);
});

test('a reader that falls behind is closed, not buffered without end', async () => {
  const source = new FakeSource();
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  down.buffered = SYNC_MAX_BUFFER_BYTES + 1;
  source.push(append('a'));
  expect(down.closes).toEqual([SYNC_CLOSES.slowReader]);
  source.push(append('b'));
  expect(down.frames).toHaveLength(2);
});

test('a socket with no recheck signal still works, and closing it releases every source', async () => {
  const source = new FakeSource();
  const { handler, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  handler.close();
  expect(source.listeners.size).toBe(0);
  handler.fromClient(JSON.stringify(sub('thing:1')));
  expect(source.listeners.size).toBe(0);
});

test('a socket closed before it opened never subscribes to rechecks', async () => {
  let subscribed = 0;
  const accept = syncAccept({
    sources: () => [],
    rechecks: () => {
      subscribed += 1;
      return () => undefined;
    },
  });
  const attachment = await accept({ request: request('GET', '/v1/sync') } as unknown as CallContext);
  const handler = await attachment(new FakeDownstream());
  handler.close();
  await handler.open();
  expect(subscribed).toBe(0);
});

test('sources come from the hook, and a grant change on the bus is a recheck; with no hooks nothing is served', () => {
  const source = new FakeSource();
  const listeners = new Set<(name: string, payload: unknown) => void>();
  const bus = {
    subscribe: (listener: (name: string, payload: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const hooks = { contributions: () => [{ id: 'ferrets', item: source }] };
  const wired = syncSources(hooks as never, bus);
  expect(wired.sources()).toEqual([source]);
  let rechecks = 0;
  const cancel = wired.rechecks?.(() => (rechecks += 1));
  for (const listener of listeners) listener('gate.policy-changed', {});
  for (const listener of listeners) listener('kernel.plugins-changed', {});
  expect(rechecks).toBe(1);
  cancel?.();
  expect(listeners.size).toBe(0);
  expect(syncSources(undefined, bus).sources()).toEqual([]);
});

test('a feed that ends itself leaves the map: 64 followers gone, a replacement is still followed', async () => {
  const source = new FakeSource();
  source.overrides.snapshot = () => undefined;
  const { down, send } = await attach({ sources: () => [source] });
  for (let n = 0; n < SYNC_MAX_OBJECTS; n += 1) send(sub(`thing:${n}`, { epoch: 1, seq: 0 }));
  // A hole in the live run makes every follower ask for a reset, which the source cannot give: each ends itself.
  for (const listener of [...source.listeners]) listener({ version: { epoch: 1, seq: 99 }, change: append('hole') });
  expect(down.of('sync-gone')).toHaveLength(SYNC_MAX_OBJECTS);
  source.overrides.snapshot = undefined;
  send(sub('thing:replacement'));
  expect(down.closes).toEqual([]);
  expect(down.of('sync-reset')).toHaveLength(1);
});

test('a feed that ends during its own subscription is not kept either', async () => {
  const source = new FakeSource();
  source.exists = false;
  const { down, send } = await attach({ sources: () => [source] });
  for (let n = 0; n <= SYNC_MAX_OBJECTS; n += 1) send(sub(`thing:${n}`));
  expect(down.closes).toEqual([]);
  expect(down.of('sync-gone')).toHaveLength(SYNC_MAX_OBJECTS + 1);
});

/** Each object's reset page is about this big, so a handful of them fill the pace window. */
const paged = (source: FakeSource, bytes: number): void => {
  source.overrides.snapshot = () => ({
    version: source.head() ?? { epoch: 1, seq: 0 },
    page: 'x'.repeat(bytes),
    more: false,
  });
};
const objects = (n: number): string[] => Array.from({ length: n }, (_, i) => `thing:${i}`);

test('a paced downstream is written to only while it has room; the rest waits for its drain', async () => {
  const source = new FakeSource();
  paged(source, 30_000);
  const down = new PacedDownstream();
  const { send } = await attach({ sources: () => [source] }, down);
  send({ t: 'sync-subscribe', objects: objects(12).map(id => ({ id, from: 'none' })) });
  // 30 KB pages: eight fit under the 256 KiB window, the ninth waits, and no catch-up is started past what is queued.
  const first = down.frames.length;
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(12);
  expect(down.waiters).toHaveLength(1);
  for (let round = 0; round < 12 && down.of('sync-reset').length < 12; round += 1) down.release();
  expect(down.of('sync-reset').map(frame => (frame as { object: string }).object)).toEqual(objects(12));
  expect(down.closes).toEqual([]);
});

test('catch-ups start one window at a time: a slow reader is asked of only what it can hold', async () => {
  const source = new FakeSource();
  let snapshots = 0;
  source.overrides.snapshot = () => {
    snapshots += 1;
    return { version: source.head() ?? { epoch: 1, seq: 0 }, page: 'x'.repeat(30_000), more: false };
  };
  const down = new PacedDownstream();
  const { send } = await attach({ sources: () => [source] }, down);
  send({ t: 'sync-subscribe', objects: objects(SYNC_MAX_OBJECTS).map(id => ({ id, from: 'none' })) });
  expect(snapshots).toBeLessThan(SYNC_MAX_OBJECTS);
  expect(down.buffered).toBeLessThanOrEqual(SYNC_PACE_BYTES + 30_100);
});

test('an object denied while it waits to start is told gone, and one unsubscribed is never started', async () => {
  const kept = Object.assign(new FakeSource(), { kind: 'kept' });
  const lost = Object.assign(new FakeSource(), { kind: 'lost' });
  const dropped = Object.assign(new FakeSource(), { kind: 'dropped' });
  paged(kept, 60_000);
  let recheck: (() => void) | undefined;
  const down = new PacedDownstream();
  const { send } = await attach(
    {
      sources: () => [kept, lost, dropped],
      rechecks: listener => {
        recheck = listener;
        return () => {};
      },
    },
    down,
  );
  const ids = Array.from({ length: 14 }, (_, n) => `kept:${n}`);
  send({ t: 'sync-subscribe', objects: [...ids, 'lost:1', 'dropped:1'].map(id => ({ id, from: 'none' })) });
  expect(down.of('sync-reset').length).toBeLessThan(14);
  lost.allowed = false;
  send({ t: 'sync-unsubscribe', objects: ['dropped:1'] });
  recheck?.();
  for (let round = 0; round < 30; round += 1) down.release();
  expect(down.of('sync-reset').map(frame => (frame as { object: string }).object)).toEqual(ids);
  expect(down.of('sync-gone')).toEqual([{ t: 'sync-gone', object: 'lost:1' }]);
  expect(JSON.stringify(down.frames)).not.toContain('dropped:1');
});

test('an object that is denied by the time its catch-up would start is told gone instead', async () => {
  const source = new FakeSource();
  paged(source, 60_000);
  const down = new PacedDownstream();
  const { send } = await attach({ sources: () => [source] }, down);
  send({ t: 'sync-subscribe', objects: objects(14).map(id => ({ id, from: 'none' })) });
  source.allowed = false;
  for (let round = 0; round < 30; round += 1) down.release();
  expect(down.of('sync-gone').length).toBeGreaterThan(0);
  expect(down.of('sync-reset').length + down.of('sync-gone').length).toBe(14);
});

test('frames queued for an object that was dropped are never written', async () => {
  const source = new FakeSource();
  paged(source, 30_000);
  const down = new PacedDownstream();
  const { send } = await attach({ sources: () => [source] }, down);
  send({ t: 'sync-subscribe', objects: [{ id: 'thing:a', from: 'none' }] });
  down.buffered = SYNC_PACE_BYTES;
  for (let n = 0; n < 6; n += 1) source.push(append(`live-${n}`));
  send({ t: 'sync-unsubscribe', objects: ['thing:a'] });
  const before = down.frames.length;
  down.release();
  expect(down.frames).toHaveLength(before);
});

test('a reader that falls behind the queue is closed 1013, and closing cancels its wait for the drain', async () => {
  const source = new FakeSource();
  paged(source, 1_000);
  const down = new PacedDownstream();
  const { send, handler } = await attach({ sources: () => [source] }, down);
  send(sub('thing:a'));
  down.buffered = SYNC_PACE_BYTES;
  let n = 0;
  while (down.closes.length === 0 && n < 400) {
    source.push(append('y'.repeat(30_000)));
    n += 1;
  }
  expect(down.closes).toEqual([SYNC_CLOSES.slowReader]);
  expect(down.cancelled).toBe(1);
  handler.close();
});

test('a denied frame in a stale feed (already replaced) says nothing; the current feed is the one that is ended', async () => {
  const source = new FakeSource();
  const down = new PacedDownstream();
  const { send } = await attach({ sources: () => [source] }, down);
  send(sub('thing:a'));
  send(sub('thing:a'));
  source.allowed = false;
  source.push(append('secret'));
  expect(down.of('sync-gone')).toHaveLength(1);
  expect(JSON.stringify(down.frames)).not.toContain('secret');
});

/** A source that is not ready until the test says so. */
function slowSource() {
  const source = new FakeSource();
  let open: () => void = () => undefined;
  const ready = new Promise<void>(resolve => {
    open = resolve;
  });
  return Object.assign(source, { ready: () => ready, open });
}
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

test('a source that is not ready is neither asked nor answered: no frame, then the reset once it is', async () => {
  const source = slowSource();
  source.push(append('a'));
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  await settle();
  expect(down.frames).toEqual([]);
  expect(source.asked).toEqual([]);
  source.open();
  await settle();
  expect(down.frames.map(frame => (frame as { t: string }).t)).toEqual(['sync-reset']);
  expect(source.asked.length).toBeGreaterThan(0);
});

test('the guard is asked with the grants of the moment the source is ready: a grant lost while waiting is gone', async () => {
  const source = slowSource();
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  source.allowed = false;
  source.open();
  await settle();
  expect(down.frames).toEqual([{ t: 'sync-gone', object: 'thing:1' }]);
});

test('an unsubscribe, a re-subscribe or a close while waiting leaves nothing behind', async () => {
  const source = slowSource();
  const { handler, down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  send({ t: 'sync-unsubscribe', objects: ['thing:1'] });
  send(sub('thing:2'));
  send(sub('thing:2'));
  send(sub('thing:3'));
  handler.close();
  source.open();
  await settle();
  expect(down.frames).toEqual([]);
});

test('an object waits for itself alone: another one that is not ready holds nothing back', async () => {
  const source = new FakeSource();
  source.push(append('a'));
  const opened: string[] = [];
  let open: () => void = () => undefined;
  const slow = new Promise<void>(resolve => {
    open = resolve;
  });
  Object.assign(source, {
    ready: async (id: string): Promise<void> => {
      opened.push(id);
      if (id === 'thing:slow') await slow;
    },
  });
  const { down, send } = await attach({ sources: () => [source] });
  const told = (): string[] => down.frames.map(frame => (frame as { object: string }).object);
  send(sub('thing:slow'));
  send(sub('thing:quick'));
  await settle();
  const early = told();
  open();
  await settle();
  expect(opened).toEqual(['thing:slow', 'thing:quick']);
  expect([early, told()]).toEqual([['thing:quick'], ['thing:quick', 'thing:slow']]);
});

test('a source is asked at most a socketful of questions at a time however often objects are asked for and dropped; a grant lost while waiting ends the wait with gone', async () => {
  const source = slowSource();
  let reads = 0;
  const first = source.ready;
  source.ready = () => {
    reads += 1;
    return first();
  };
  const { down, send } = await attach({ sources: () => [source] });
  for (let at = 0; at < 100; at += 1) {
    send(sub('thing:' + at));
    send({ t: 'sync-unsubscribe', objects: ['thing:' + at] });
  }
  send(sub('thing:keep'));
  send(sub('thing:keep'));
  expect(reads).toBe(SYNC_MAX_OBJECTS);
  source.allowed = false;
  source.open();
  // The questions that hold the places are answered first, then the one that waited for a place.
  await settle();
  await settle();
  expect(down.frames).toEqual([{ t: 'sync-gone', object: 'thing:keep' }]);
});

test('an unsubscribe alone drops only that wait', async () => {
  const source = slowSource();
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  send(sub('thing:2'));
  send({ t: 'sync-unsubscribe', objects: ['thing:1'] });
  source.open();
  await settle();
  expect(down.frames.map(frame => (frame as { object: string }).object)).toEqual(['thing:2']);
});

test('a source whose ready fails is asked after all, as a source that is ready (it is not to reject)', async () => {
  const source = Object.assign(new FakeSource(), {
    ready: async (): Promise<void> => {
      throw new Error('boom');
    },
  });
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  await settle();
  expect(down.frames.map(frame => (frame as { t: string }).t)).toEqual(['sync-reset']);
});

test('waiting objects count against the most one socket may follow', async () => {
  const source = slowSource();
  const { down, send } = await attach({ sources: () => [source] });
  for (let at = 0; at <= SYNC_MAX_OBJECTS; at += 1) send(sub(`thing:${at}`));
  expect(down.closes[0]?.code).toBe(SYNC_CLOSES.tooMany.code);
});

interface Told {
  readonly t: string;
  readonly object: string;
  readonly version: { readonly seq: number };
  readonly change?: { readonly op: string; readonly items: readonly string[] };
}
/** What a device holds after these frames: it takes a change that is newer than what it holds and drops any other. */
const heldAfter = (frames: readonly unknown[], from: number): readonly string[] => {
  let at = from;
  const rows: string[] = [];
  for (const { t, version, change } of frames as readonly Told[]) {
    if (t !== 'sync-change' || version.seq <= at) continue;
    rows.push(...(change?.items ?? []));
    at = version.seq;
  }
  return rows;
};
const unsub = (...objects: string[]) => ({ t: 'sync-unsubscribe', objects });

test('let go and asked for again while the first answer is still on its way: each row once, whatever of it arrived', async () => {
  // Arrange: the device holds one row, asks, is answered with four more, and lets go before the answer is there.
  const source = new FakeSource();
  for (const item of ['1', '2', '3', '4', '5']) source.push(append(item));
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1', { epoch: 1, seq: 1 }));
  const first = [...down.frames];
  expect(first).toHaveLength(2);
  send(unsub('thing:1'));
  for (const item of ['6', '7', '8']) source.push(append(item));
  // Act: it asks again from what it holds, which is still one row.
  send(sub('thing:1', { epoch: 1, seq: 1 }));
  const second = down.frames.slice(first.length);
  // Assert
  const missed = ['2', '3', '4', '5', '6', '7', '8'];
  expect(heldAfter([...first, ...second], 1)).toEqual(missed);
  expect(heldAfter(second, 1)).toEqual(missed);
  // What it was never told of goes as one.
  expect((second as Told[]).filter(({ t }) => t === 'sync-change').map(({ version }) => version.seq)).toEqual([
    2, 3, 4, 5, 8,
  ]);
});

test('asked for again from the last version told, as a page that was hidden does: what was missed is one message', async () => {
  const source = new FakeSource();
  source.push(append('1'));
  const { down, send } = await attach({ sources: () => [source] });
  send(sub('thing:1'));
  send(unsub('thing:1'));
  for (const item of ['2', '3', '4']) source.push(append(item));
  send(sub('thing:1', { epoch: 1, seq: 1 }));
  expect(down.frames.slice(1)).toMatchObject([
    { t: 'sync-change', version: { seq: 4 }, change: { op: 'append', items: ['2', '3', '4'] } },
    { t: 'sync-idle', version: { seq: 4 } },
  ]);
});

test('a socket that was told of more objects than it remembers joins nothing for one it does not know', async () => {
  const source = new FakeSource();
  for (const item of ['1', '2', '3']) source.push(append(item));
  const { down, send } = await attach({ sources: () => [source] });
  for (let n = 0; n < SYNC_MAX_TOLD; n += 1) {
    send(sub(`thing:${n}`));
    send(unsub(`thing:${n}`));
  }
  const before = down.frames.length;
  send(sub('thing:new', { epoch: 1, seq: 1 }));
  send(sub('thing:0', { epoch: 1, seq: 3 }));
  source.push(append('4'));
  expect((down.frames.slice(before) as Told[]).map(({ t, object, version }) => [t, object, version.seq])).toEqual([
    ['sync-change', 'thing:new', 2],
    ['sync-change', 'thing:new', 3],
    ['sync-idle', 'thing:new', 3],
    ['sync-idle', 'thing:0', 3],
    ['sync-change', 'thing:new', 4],
    ['sync-change', 'thing:0', 4],
  ]);
});
