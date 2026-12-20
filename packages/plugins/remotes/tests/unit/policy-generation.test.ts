import { describe, expect, test } from 'bun:test';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';
import { remotesApi } from '../../daemon/lib/port.ts';
import { hubOver, linkedWorker, manualClock } from '../support/far-end.ts';

const inherited = '{"v":1,"identity":"work"}';
const direct = '{"v":1,"identity":"work","proxy":"direct"}';
const off = '{"v":2,"state":"off","generation":1,"scope":["browsers"]}';
const settle = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};

describe('current-link proxy acknowledgments at the production channel entry', () => {
  test('an acknowledged off policy stops admitting inherited starts synchronously when replacement begins', async () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    const far = linkedWorker(registry, 'w1', 'mac-mini', ['browser', 'proxy']);
    const opening = hub.open('w1', 'proxy', off);
    far.say({ t: 'opened', ch: 1 });
    const held = await opening;
    expect(held.ok).toBe(true);
    const first = hub.open('w1', 'browser', inherited);
    far.say({ t: 'opened', ch: 2 });
    expect((await first).ok).toBe(true);
    const api = remotesApi(registry, hub);
    const retired = api.retireProxy!('w1', api.linked()[0]!.linkToken);
    expect(await hub.open('w1', 'browser', inherited)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('current machine proxy policy'),
    });
    expect(far.heard.at(-1)).toEqual({ t: 'close', ch: 1 });
    let ended = false;
    void retired.then(() => {
      ended = true;
    });
    await settle();
    expect(ended).toBe(false);
    far.say({ t: 'ended', ch: 1, code: 0 });
    await retired;
    expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
    const next = hub.open('w1', 'proxy', off.replace('"generation":1', '"generation":2'));
    expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
    far.say({ t: 'opened', ch: 3 });
    expect((await next).ok).toBe(true);
    const ready = hub.open('w1', 'browser', inherited);
    far.say({ t: 'opened', ch: 4 });
    expect((await ready).ok).toBe(true);
    far.drop();
  });

  test('a late policy acknowledgment never revives a retired generation', async () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    const far = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
    const opening = hub.open('w1', 'proxy', off);
    const retiring = hub.retireProxy('w1');
    far.say({ t: 'opened', ch: 1 });
    expect(await opening).toMatchObject({ ok: false });
    expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
    far.say({ t: 'ended', ch: 1, code: 0 });
    await retiring;
    far.drop();
  });

  test('a v1 worker stays usable with its own proxy or explicit direct but is refused inherited traffic', async () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    const far = linkedWorker(registry, 'w1', 'old box', ['browser', 'proxy'], null);
    expect(await hub.open('w1', 'browser', inherited)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('Update this worker'),
    });
    expect(await hub.open('w1', 'proxy', off)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('Update this worker'),
    });
    for (const launch of [direct, '{"v":1,"proxy":{"url":"http://own.example"}}']) {
      const opening = hub.open('w1', 'browser', launch);
      const frame = far.heard.at(-1)!;
      far.say({ t: 'opened', ch: frame.ch });
      expect((await opening).ok).toBe(true);
    }
    far.drop();
  });

  test('an audited open for a replaced link cannot be retargeted to its successor', async () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    const first = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
    const token = registry.get('w1')!;
    let release!: () => void;
    const audit = new Promise<void>(resolve => {
      release = resolve;
    });
    const opening = hub.open('w1', 'proxy', off, { linkToken: token, before: () => audit });
    const next = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
    release();
    expect(await opening).toMatchObject({ ok: false });
    expect(first.heard).toEqual([]);
    expect(next.heard).toEqual([]);
    expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
    expect(await hub.open('w1', 'proxy', off, { linkToken: token })).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('link changed'),
    });
    await hub.retireProxy('w1', token);
    next.drop();
  });
});

test('a worker that never acknowledges policy retirement loses its link rather than keeping admission open', async () => {
  const registry = new WorkerRegistry();
  const clock = manualClock();
  const hub = hubOver(registry, clock);
  const far = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
  const opening = hub.open('w1', 'proxy', off);
  far.say({ t: 'opened', ch: 1 });
  expect((await opening).ok).toBe(true);
  const previousEnded = hub.retireProxy('w1');
  clock.fire();
  await previousEnded;
  expect(far.ended[0]?.reason).toContain('did not acknowledge retirement');
  expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
});

test('malformed or non-object launches cannot bypass the inherited-policy gate', async () => {
  const registry = new WorkerRegistry();
  const hub = hubOver(registry);
  const far = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
  const api = remotesApi(registry, hub);
  for (const launch of ['not-json', 'null', '1', '[]'])
    expect(await api.open('w1', 'browser', launch)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('current machine proxy policy'),
    });
  expect(far.heard).toEqual([]);
  far.drop();
});

test.each(['browser', 'proxy'] as const)('a %s waiting for its audit cannot outlive policy retirement', async kind => {
  const registry = new WorkerRegistry();
  const hub = hubOver(registry);
  const far = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
  const policy = hub.open('w1', 'proxy', off);
  far.say({ t: 'opened', ch: 1 });
  expect((await policy).ok).toBe(true);
  let release!: () => void;
  const audit = new Promise<void>(resolve => {
    release = resolve;
  });
  const opening = hub.open('w1', kind, kind === 'browser' ? inherited : off, { before: () => audit });
  const retiring = hub.retireProxy('w1');
  far.say({ t: 'ended', ch: 1, code: 0 });
  await retiring;
  release();
  expect(await opening).toMatchObject({ ok: false, sentence: expect.stringContaining('policy changed') });
  expect(far.heard.map(frame => frame.t)).toEqual(['open', 'close']);
  far.drop();
});

test('a worker that never acknowledges a new policy loses its link and settles the opening', async () => {
  const registry = new WorkerRegistry();
  const clock = manualClock();
  const hub = hubOver(registry, clock);
  const far = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
  const opening = hub.open('w1', 'proxy', off);
  clock.fire();
  expect(await opening).toMatchObject({ ok: false, sentence: expect.stringContaining('did not answer in time') });
  expect(far.ended[0]?.reason).toContain('did not acknowledge its current proxy policy');
  expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
});

test('a link that drops synchronously while an open is written settles without stranding admission', async () => {
  const registry = new WorkerRegistry();
  const hub = hubOver(registry);
  const far = linkedWorker(registry, 'w1', 'box', ['browser', 'proxy']);
  far.far.onFrame(() => far.drop());
  expect(await hub.open('w1', 'proxy', off)).toMatchObject({ ok: false, sentence: expect.stringContaining('link') });
  expect(await hub.open('w1', 'browser', inherited)).toMatchObject({ ok: false });
  expect(far.ended).toHaveLength(1);
});
