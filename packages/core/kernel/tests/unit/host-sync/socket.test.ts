import { expect, test } from 'bun:test';
import type { CallContext } from '../../../contract/route.ts';
import type { SocketHandler } from '../../../contract/socket.ts';
import { syncAccept, type SyncSources } from '../../../host/sync/lib/socket.ts';
import { syncSources } from '../../../host/sync/lib/sources.ts';
import { SYNC_CLOSES, SYNC_MAX_BUFFER_BYTES, SYNC_MAX_OBJECTS } from '../../../host/sync/lib/limits.ts';
import { request } from '../host/fixtures.ts';
import { append, FakeDownstream, FakeSource, text } from './support.ts';

async function attach(
  sources: SyncSources,
): Promise<{ handler: SocketHandler; down: FakeDownstream; send(frame: unknown): void }> {
  const accept = syncAccept(sources);
  const attachment = await accept({ request: request('GET', '/v1/sync') } as unknown as CallContext);
  const down = new FakeDownstream();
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
  expect(down.frames).toHaveLength(1);
  expect(down.refused).toBe(1);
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
