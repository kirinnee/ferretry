import { expect, test } from 'bun:test';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { MoneyStore, type MoneyStop } from '../../daemon/lib/rounds/money-store.ts';
import { moneyWorld } from '../support/money-world.ts';

/** A store that reads two rows at a time, so five rows take three pages and every page edge is walked. */
async function pages() {
  const w = await moneyWorld();
  const small = new MoneyStore(new LoopsStore(w.r.w.db), w.r.w.db, 2);
  const tasks = ['F21', 'F22', 'F23', 'F24', 'F25'];
  for (const task of tasks) {
    const run = { ...w.run, task, generation: 1, startedAt: w.r.fakes.now };
    await small.rememberRun(run, '1:invented', 1);
    await small.admit({
      id: `ferret-${task}`,
      task,
      generation: 1,
      project: run.project,
      startedAt: w.r.fakes.now,
      endedAt: null,
      live: true,
    });
    const stop: MoneyStop = {
      key: `loops.money:${task}`,
      scope: 'run',
      subject: task,
      dayStart: 0,
      sentence: 'Invented stop.',
      at: w.r.fakes.now,
      runs: [{ task, generation: 1, folder: '/work/example' }],
      resetsAtMs: w.r.fakes.now + 1,
      timeZone: 'America/Los_Angeles',
    };
    await small.stop(stop, [run]);
  }
  return { w, small, tasks };
}

test('every read of the money tables walks all pages: runs, held runs, members and stops', async () => {
  const { w, small, tasks } = await pages();
  expect((await small.runs(0)).map(row => row.task).filter(task => tasks.includes(task))).toEqual(tasks);
  expect((await small.heldRuns()).map(row => row.task).filter(task => tasks.includes(task))).toEqual(tasks);
  expect(
    (await small.members(null, []))
      .map(row => row.task)
      .filter(task => tasks.includes(task))
      .sort(),
  ).toEqual(tasks);
  expect((await small.stops()).map(stop => stop.subject).filter(subject => tasks.includes(subject))).toEqual(tasks);
  expect(w.run.task).toBeDefined();
});

test('a history read that fails is tried again by the next call, not remembered as failed', async () => {
  const w = await moneyWorld();
  let calls = 0;
  const flaky = {
    read: async () => {
      calls += 1;
      return calls === 1 ? { ok: false, error: { kind: 'busy' } } : { ok: true, value: [] };
    },
  } as unknown as WorkerDb;
  const store = new MoneyStore(new LoopsStore(w.r.w.db), flaky);
  await expect(store.backfill()).rejects.toBeDefined();
  await store.backfill();
  expect(calls).toBe(2);
});
