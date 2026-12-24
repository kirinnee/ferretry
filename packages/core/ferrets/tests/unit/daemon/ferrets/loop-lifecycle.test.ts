import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { FerretLoopRunFiles, PERSON_ORIGIN } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { loopStampStore } from '../../../../daemon/lib/ferrets/loop-stamp.ts';
import { additivesFixture } from './additives-fixture.ts';

const run = { task: 'F12', generation: 1, home: 'invented-home' };
const world = (empty = false) => {
  const w = additivesFixture({ empty });
  const disk = new MemoryStateFolder();
  const state = disk.port([FerretLoopRunFiles]);
  const stamp = loopStampStore(state, run.home);
  w.ports.loopStamp = stamp;
  w.ports.after = () => () => {};
  w.ports.stateHomeHolding = async () => undefined;
  w.ports.loopStart = () => ({ admit: async () => ({ allow: true }) });
  return { ...w, disk, state, stamp };
};

test('the run stamp is on disk before the first harness launch, including a restarted reader', async () => {
  const w = world(true);
  const save = w.ports.save;
  const seen: unknown[] = [];
  w.ports.save = async record => {
    seen.push((await w.stamp.read(record.id)).run);
    await save(record);
  };
  const started = await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run });
  expect(started.ok).toBe(true);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every(stamp => JSON.stringify(stamp) === JSON.stringify(run))).toBe(true);
  expect((await loopStampStore(w.state, 'new-home').read(w.id)).run).toEqual(run);
});

test('a running member cannot bypass the resume or message gate with the live-pane shortcut', async () => {
  const w = world();
  await w.stamp.write(w.id, run);
  w.registry.put({ ...w.registry.get(w.id)!, state: 'idle' });
  w.ports.loopStart = () => ({
    admit: async () => ({
      allow: false,
      sentence: 'Stopped at $3.12 of the $3.00 this run may use.',
      refusal: { kind: 'needs-yes', scope: 'run' },
    }),
  });
  const resumed = await w.service.resume(w.id, 'Please continue.', { origin: PERSON_ORIGIN });
  expect(resumed).toMatchObject({ ok: false, error: { code: 'refused', money: { kind: 'needs-yes' } } });
  if (!resumed.ok) expect(resumed.error.reason).toContain('$3.12');
});

test('changing login through a revive keeps the own stamp; Loops off refuses before runtime work', async () => {
  const w = world();
  await w.stamp.write(w.id, run);
  w.ports.loopStart = () => undefined;
  const resumed = await w.service.resume(w.id, undefined, {
    origin: PERSON_ORIGIN,
    target: { runtime: 'another-login', harness: 'claude-code' },
  });
  expect(resumed.ok).toBe(false);
  expect((await w.stamp.read(w.id)).run).toEqual(run);
});

test('a caller without a named parent inherits its own on-disk stamp at the real start door', async () => {
  const w = world();
  await w.stamp.write(w.id, run);
  const child = ferretId('child');
  w.ports.newId = () => child;
  w.ports.newName = () => 'child';
  let asked = false;
  w.ports.loopStart = () => ({
    admit: async input => {
      asked = true;
      expect(input.run).toEqual(run);
      return { allow: false, sentence: 'Money used.', refusal: { kind: 'needs-yes' } };
    },
  });
  const started = await w.service.start({ folder: '/work', by: 'ferret' }, { kind: 'agent', ferret: w.id });
  expect(started.ok).toBe(false);
  expect(asked).toBe(true);
  expect(w.registry.get(child)).toBeUndefined();
});

test('an unreadable caller stamp refuses a helper before any new ferret is recorded', async () => {
  const w = world();
  w.disk.plant(FerretLoopRunFiles, '{', w.id);
  const child = ferretId('child');
  w.ports.newId = () => child;
  w.ports.newName = () => 'child';
  const started = await w.service.start({ folder: '/work', by: 'ferret' }, { kind: 'agent', ferret: w.id });
  expect(started).toMatchObject({ ok: false, error: { money: { kind: 'unknown' } } });
  if (!started.ok) {
    expect(started.error.reason).toContain('start a new ferret there yourself');
    expect(started.error.reason).toContain(w.registry.get(w.id)?.folder ?? '/work');
    expect(started.error.reason).not.toContain('paired device');
  }
  expect(w.registry.get(child)).toBeUndefined();
});

test('R19: a damaged own mark names the kept folder and the available manual way on', async () => {
  const w = world();
  w.disk.plant(FerretLoopRunFiles, '{', w.id);
  const resumed = await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN });
  expect(resumed.ok).toBe(false);
  if (!resumed.ok) {
    expect(resumed.error.reason).toContain('start a new ferret there yourself');
    expect(resumed.error.reason).toContain(w.registry.get(w.id)?.folder ?? '/work');
    expect(resumed.error.reason).not.toContain('paired device');
  }
});

test('R6: cached ordinary and member reads never re-read the run stamp', async () => {
  const w = world();
  let reads = 0;
  const read = w.stamp.read;
  w.stamp.read = async id => {
    reads += 1;
    return await read(id);
  };
  await w.service.setLoopRun(w.id, run);
  reads = 0;
  for (let n = 0; n < 100; n += 1) expect((await w.service.get(w.id))?.loopRun).toEqual(run);
  expect(reads).toBe(0);
});

test('D1: a state change during a suspended stamp read is never overwritten by an old record', async () => {
  const w = world();
  w.registry.put({ ...w.registry.get(w.id)!, state: 'idle' });
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  w.ports.loopStamp = {
    ...w.stamp,
    read: async () => {
      entered.resolve();
      await released.promise;
      return { run };
    },
  };
  const resumed = w.service.resume(w.id, undefined, {
    origin: PERSON_ORIGIN,
    expect: record => record.state === 'idle',
  });
  await entered.promise;
  w.registry.put({ ...w.registry.get(w.id)!, state: 'stopped' });
  released.resolve();
  await resumed;
  expect(w.registry.get(w.id)?.state).toBe('stopped');
});

test('D1: a state change during a suspended stamp write keeps its new state', async () => {
  const w = world();
  w.registry.put({ ...w.registry.get(w.id)!, state: 'idle' });
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  w.ports.loopStamp = {
    ...w.stamp,
    write: async () => {
      entered.resolve();
      await released.promise;
      return run;
    },
  };
  const changed = w.service.setLoopRun(w.id, run);
  await entered.promise;
  w.registry.put({ ...w.registry.get(w.id)!, state: 'stopped' });
  released.resolve();
  await changed;
  expect(w.registry.get(w.id)?.state).toBe('stopped');
});

for (const by of ['resume', 'helper'] as const)
  test(`D2: deleting a known member stamp does not bypass the ${by} door`, async () => {
    const w = world();
    await w.service.setLoopRun(w.id, run);
    await w.state.remove(FerretLoopRunFiles, w.id);
    let asked = false;
    w.ports.loopStart = () => ({
      admit: async () => {
        asked = true;
        return { allow: false, sentence: 'Money used.', refusal: { kind: 'needs-yes' } };
      },
    });
    const answer = await (async () => {
      if (by === 'resume') return await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN });
      w.ports.newId = () => ferretId('child');
      w.ports.newName = () => 'child';
      return await w.service.start({ folder: '/work', by: 'ferret' }, { kind: 'agent', ferret: w.id });
    })();
    expect(asked).toBe(true);
    expect(answer.ok).toBe(false);
  });

test('the repair step restores a missing known stamp and a real ended stamp clears it', async () => {
  const w = world();
  await w.service.setLoopRun(w.id, run);
  await w.state.remove(FerretLoopRunFiles, w.id);
  expect(await w.service.refreshLoopRun(w.id)).toBe(true);
  expect(w.registry.get(w.id)?.loopRun).toEqual(run);
  await w.service.setLoopRun(w.id, run);
  expect(await w.state.read(FerretLoopRunFiles, w.id)).toMatchObject({ ok: true, value: { state: 'active', ...run } });
  await w.service.setLoopRun(w.id, undefined);
  expect(await w.service.refreshLoopRun(w.id)).toBe(false);
  expect((await w.service.get(w.id))?.loopRun).toBeUndefined();
});

test('the fresh read after repairing a damaged mark clears the ordinary cached summary too', async () => {
  const w = world();
  w.disk.plant(FerretLoopRunFiles, '{', w.id);
  await w.service.get(w.id, { forLaunch: true });
  expect((await w.service.get(w.id))?.loopRunUnreadable).toBe(true);
  await w.stamp.write(w.id, undefined);
  await w.service.get(w.id, { forLaunch: true });
  expect((await w.service.get(w.id))?.loopRunUnreadable).toBeUndefined();
});

test('R7: an ended-run answer clears the live resume stamp durably before the send shortcut', async () => {
  const w = world();
  await w.service.setLoopRun(w.id, run);
  const record = w.registry.get(w.id);
  if (record === undefined) throw new Error('missing fixture');
  w.registry.put({ ...record, state: 'idle' });
  w.ports.loopStart = () => ({ admit: async () => ({ allow: true, outside: true }) });
  expect((await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
  expect((await w.stamp.read(w.id)).run).toBeUndefined();
  expect(await w.state.read(FerretLoopRunFiles, w.id)).toMatchObject({ ok: true, value: { state: 'ended' } });
  expect(w.registry.get(w.id)?.loopRun).toBeUndefined();
  w.ports.loopStart = () => undefined;
  expect((await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
});

test('R7: a new helper never inherits the active stamp of a run Loops says ended normally', async () => {
  const w = world();
  await w.service.setLoopRun(w.id, run);
  const child = ferretId('outside-child');
  w.ports.newId = () => child;
  w.ports.newName = () => 'outside child';
  w.ports.loopStart = () => ({ admit: async () => ({ allow: true, outside: true }) });
  const answer = await w.service.start({ folder: '/work', parent: w.id, by: 'owner' }, PERSON_ORIGIN);
  expect(answer.ok).toBe(true);
  expect(w.registry.get(child)?.loopRun).toBeUndefined();
  expect(await w.state.read(FerretLoopRunFiles, child)).toMatchObject({ ok: true, value: { state: 'ended' } });
});
