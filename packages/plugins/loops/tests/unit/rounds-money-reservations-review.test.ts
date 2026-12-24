import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';

test('D6: an expired resume admission restores the ended membership and final reading', async () => {
  const w = await moneyWorld();
  await w.add('resume', 0.1);
  const run = await w.r.run();
  if (run === undefined) throw new Error('missing run');
  await w.store.rememberRun(run, w.r.fakes.task?.specDigest);
  const member = {
    id: 'resume',
    task: run.task,
    generation: run.generation,
    project: run.project,
    startedAt: w.r.fakes.now - 1000,
    endedAt: null,
    live: true,
  };
  await w.store.admit(member);
  await w.store.observed(member);
  await w.store.ended(member, w.r.fakes.now - 100);
  await w.store.final({ ...member, endedAt: w.r.fakes.now - 100 }, 100000);
  const before = await w.store.member('resume', run);
  const record = w.records.get('resume');
  if (record === undefined) throw new Error('missing ferret');
  w.records.set('resume', { ...record, state: 'stopped' });
  const controller = new AbortController();
  const admit = w.store.admit.bind(w.store);
  w.store.admit = async (...args) => {
    await admit(...args);
    controller.abort();
  };
  const answer = await w.money.admit({
    ferret: 'resume',
    run: { task: run.task, generation: run.generation },
    by: 'resume',
    signal: controller.signal,
  });
  expect(answer.allow).toBe(false);
  expect(await w.store.member('resume', run)).toEqual(before);
});

test('S2: releasing run A never deletes the same ferret’s reservation in B', async () => {
  const w = await moneyWorld();
  const member = {
    id: 'shared',
    task: 'F12',
    generation: 1,
    project: 'unfiled',
    startedAt: w.r.fakes.now,
    endedAt: null,
    live: true,
  };
  await w.store.admit(member);
  await w.store.admit({ ...member, task: 'F13' });
  await w.store.release('shared', member);
  expect(await w.store.member('shared', { task: 'F12', generation: 1 })).toBeUndefined();
  expect(await w.store.member('shared', { task: 'F13', generation: 1 })).toBeDefined();
});

test('S5: backfill is one successful initialization per store, even for concurrent reads', async () => {
  const w = await moneyWorld();
  let writes = 0;
  const mutate = w.r.w.db.mutate.bind(w.r.w.db);
  w.r.w.db.mutate = async input => {
    writes += 1;
    return await mutate(input);
  };
  await w.store.backfill();
  const first = writes;
  await Promise.all([w.store.backfill(), w.store.backfill()]);
  expect(writes).toBe(first);
});
