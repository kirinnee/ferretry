import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
const service = () =>
  new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
beforeAll(async () => {
  rig = await asksRig();
});
afterAll(async () => await rig.dispose());

const TOPIC = { topic: { title: 'T', premise: 'P', context: '', tabs: [] }, urgency: 1 };

test('after a restart (no memory of the request) a retry of a write is answered from the store, once', async () => {
  const first = service();
  const made = await first.createTopic('asks', TOPIC, { requestId: 'c1', by: 'host' });
  const restarted = service();
  expect(await restarted.createTopic('asks', TOPIC, { requestId: 'c1', by: 'host' })).toEqual(made);
  const other = await restarted
    .createTopic('asks', { ...TOPIC, urgency: 2 }, { requestId: 'c1', by: 'host' })
    .catch((error: Error) => error.message);
  expect(other).toContain('already used');

  const replace = { etag: made.etag, topic: { ...TOPIC.topic, premise: 'Q' } };
  const done = await first.replaceTopic('asks', made.id, replace, { requestId: 'c2', by: 'host' });
  expect(done.changed).toBe(true);
  expect(await restarted.replaceTopic('asks', made.id, replace, { requestId: 'c2', by: 'host' })).toEqual(done);
  const changed = { ...replace, topic: { ...TOPIC.topic, premise: 'R' } };
  const refused = await restarted
    .replaceTopic('asks', made.id, changed, { requestId: 'c2', by: 'host' })
    .catch((error: Error) => error.message);
  expect(refused).toContain('already used');
});

test('a write that loses a race to another write is refused stale, never half applied', async () => {
  const real = rig.store();
  const losing = new TopicsService({
    store: new Proxy(real, {
      get: (target, key) => {
        if (key === 'commit') return async () => ({ ok: false, error: { kind: 'stale', statement: 0 } });
        const value = (target as never)[key as never] as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  const made = await service().createTopic('asks', TOPIC, { requestId: 'r1', by: 'host' });
  const raced = await losing
    .replaceTopic(
      'asks',
      made.id,
      { etag: made.etag, topic: { ...TOPIC.topic, premise: 'Z' } },
      { requestId: 'r2', by: 'host' },
    )
    .catch((error: Error) => error.message);
  expect(raced).toContain('changed while you wrote it');
  // an insert whose guard refuses (the ferret already holds the most open asks) is said so
  const full = await losing
    .createTopic('asks', TOPIC, { requestId: 'r3', by: 'host' })
    .catch((error: Error) => error.message);
  expect(full).toContain('most open asks');
});

test('a request id the store has stamped for another request is refused, whatever this process remembers', async () => {
  const stamped = new TopicsService({
    store: new Proxy(rig.store(), {
      get: (target, key) => {
        if (key === 'seen') return async () => ({ digest: 'another-request', result: '{}' });
        const value = (target as never)[key as never] as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  const made = await service().createTopic('asks', TOPIC, { requestId: 'd1', by: 'host' });
  const create = await stamped
    .createTopic('asks', TOPIC, { requestId: 'd2', by: 'host' })
    .catch((error: Error) => error.message);
  expect(create).toContain('already used for a different request');
  const replace = { etag: made.etag, topic: { ...TOPIC.topic, premise: 'S' } };
  const write = await stamped
    .replaceTopic('asks', made.id, replace, { requestId: 'd3', by: 'host' })
    .catch((error: Error) => error.message);
  expect(write).toContain('already used for a different request');
});
