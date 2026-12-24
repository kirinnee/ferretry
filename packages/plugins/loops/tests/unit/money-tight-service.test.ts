import { expect, test } from 'bun:test';
import { ROUND_TIMES } from '../../contract/round-run.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

/** A builder that spent `usd` and ended: nobody works for the run, nothing can change its figure. */
async function endedBuilder(w: Awaited<ReturnType<typeof moneyWorld>>, usd: number) {
  await w.add('builder', usd);
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no builder');
  w.records.set('builder', { ...record, state: 'stopped', stateAt: new Date(w.r.fakes.now).toISOString() } as never);
  w.r.fakes.advance(1_000);
  await w.money.tick();
  await w.money.tick();
}

test('F1: $2.80 of $3.00 with nobody working: the runner’s check makes the ordinary stop, once, with true words', async () => {
  const w = await moneyWorld();
  await endedBuilder(w, 2.8);
  expect(await w.store.stops()).toHaveLength(0);
  const answer = await w.money.check(w.run, true);
  expect(answer.kind).toBe('stop');
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toBe('Used $2.80 of $3.00. The $0.20 left is too little to start the next ferret.');
  expect(stops[0]?.runs.map(each => each.task)).toEqual([w.run.task]);
  await w.money.check(w.run, true);
  expect(await w.store.stops()).toHaveLength(1);
});

test('F1: the door’s answer to a start (admit) never makes that stop: it refuses, and a reached limit is not claimed', async () => {
  const w = await moneyWorld();
  await endedBuilder(w, 2.8);
  const answer = await w.money.admit({
    ferret: 'helper',
    run: { task: w.run.task, generation: w.run.generation },
    by: 'start',
    signal: new AbortController().signal,
  });
  expect(answer.allow).toBe(false);
  expect(await w.store.stops()).toHaveLength(0);
});

test('A4: a member still living just under the limit is waited for one role time, then the same stop', async () => {
  const w = await moneyWorld();
  await w.add('builder', 2.8);
  expect((await w.money.check(w.run, true)).kind).toBe('refuse');
  expect(await w.store.stops()).toHaveLength(0);
  await elapse(w, ROUND_TIMES.reviewMs - 1_000, async () => {
    w.spends.set('builder', { ...(w.spends.get('builder') as object), readAtMs: w.r.fakes.now } as never);
    await w.money.tick();
  });
  expect((await w.money.check(w.run, true)).kind).toBe('refuse');
  w.r.fakes.advance(2_000);
  w.spends.set('builder', { ...(w.spends.get('builder') as object), readAtMs: w.r.fakes.now } as never);
  const last = await w.money.check(w.run, true);
  if (last.kind === 'allow') throw new Error('expected a stop');
  expect(last.kind).toBe('stop');
  expect(last.sentence).toBe('Used $2.80 of $3.00. The $0.20 left is too little to start the next ferret.');
  expect(await w.store.stops()).toHaveLength(1);
});

test('c2: a helper that stays in the line keeps its reserve: a later refused ask does not end its membership', async () => {
  const w = await moneyWorld();
  const run = { task: w.run.task, generation: w.run.generation };
  const first = await w.money.admit({ ferret: 'helper', run, by: 'start', signal: new AbortController().signal });
  expect(first.allow).toBe(true);
  // Its record is still a start in the line (no handle); another member's spend is not read yet, so the door refuses and passes.
  w.records.set('helper', {
    id: 'helper',
    name: 'Invented',
    role: 'helper',
    harness: 'fake',
    runner: 'tmux',
    folder: '/work/example',
    state: 'starting',
    createdAt: new Date(w.r.fakes.now).toISOString(),
    stateAt: new Date(w.r.fakes.now).toISOString(),
    loopRun: run,
  } as never);
  w.proof.set('helper', true);
  await w.add('builder', 0.5);
  w.spends.delete('builder');
  for (let times = 0; times < 2; times += 1) {
    const again = await w.money.admit({ ferret: 'helper', run, by: 'start', signal: new AbortController().signal });
    expect(again.allow).toBe(false);
    expect(again.allow === false && again.refusal?.kind).toBe('unknown');
    expect(again.allow === false && again.refusal?.passes).toBe(true);
  }
  const member = await w.store.member('helper', run);
  expect(member?.endedAt).toBeNull();
});

test('d1: just under the limit with a living builder, a helper asked at the door every ten minutes does not restart the wait: stopped after one role time all the same', async () => {
  const w = await moneyWorld();
  const run = { task: w.run.task, generation: w.run.generation };
  await w.add('builder', 2.8);
  expect((await w.money.check(w.run, true)).kind).toBe('refuse');
  const fresh = () =>
    w.spends.set('builder', { ...(w.spends.get('builder') as object), readAtMs: w.r.fakes.now } as never);
  for (let waited = 0; waited < ROUND_TIMES.reviewMs; waited += 600_000) {
    w.r.fakes.advance(Math.min(600_000, ROUND_TIMES.reviewMs - waited));
    fresh();
    const asked = await w.money.admit({
      ferret: `helper-${String(waited)}`,
      run,
      by: 'start',
      signal: new AbortController().signal,
    });
    expect(asked.allow).toBe(false);
  }
  w.r.fakes.advance(1_000);
  fresh();
  const last = await w.money.check(w.run, true);
  expect(last.kind).toBe('stop');
  expect(await w.store.stops()).toHaveLength(1);
});

test('k1: the 45 minutes belong to the SEAT: another seat’s first refusal begins its own wait', async () => {
  const w = await moneyWorld();
  await w.add('builder', 2.8);
  const fresh = () =>
    w.spends.set('builder', { ...(w.spends.get('builder') as object), readAtMs: w.r.fakes.now } as never);
  expect((await w.money.check(w.run, true, 'seat-A')).kind).toBe('refuse');
  // Nobody asks for 46 minutes (the reviewers read), then ANOTHER seat is due: it waits its own time, never an old one's.
  w.r.fakes.advance(ROUND_TIMES.reviewMs + 60_000);
  fresh();
  expect((await w.money.check(w.run, true, 'seat-B')).kind).toBe('refuse');
  expect(await w.store.stops()).toHaveLength(0);
  w.r.fakes.advance(ROUND_TIMES.reviewMs + 1_000);
  fresh();
  expect((await w.money.check(w.run, true, 'seat-B')).kind).toBe('stop');
  expect(await w.store.stops()).toHaveLength(1);
});

test('k6/g1: $2.50 with a living reviewer: refused at 0 and after the role time one stop and one item, in true words', async () => {
  const w = await moneyWorld();
  await w.add('builder', 2.4);
  const builder = w.records.get('builder');
  if (builder === undefined) throw new Error('no builder');
  w.records.set('builder', { ...builder, state: 'stopped', stateAt: new Date(w.r.fakes.now).toISOString() } as never);
  await w.add('reviewer', 0.1);
  const fresh = () =>
    w.spends.set('reviewer', { ...(w.spends.get('reviewer') as object), readAtMs: w.r.fakes.now } as never);
  expect((await w.money.check(w.run, true, 'seat-2')).kind).toBe('refuse');
  w.r.fakes.advance(ROUND_TIMES.reviewMs + 1_000);
  fresh();
  const last = await w.money.check(w.run, true, 'seat-2');
  if (last.kind === 'allow') throw new Error('expected a stop');
  expect(last.kind).toBe('stop');
  expect(last.sentence).toBe(
    "Used $2.50 of $3.00. The rest is set aside for this task's ferrets that have already started. When they are done, press Go on here.",
  );
  expect(await w.store.stops()).toHaveLength(1);
});

test('g2: a look with unknown spend does not reset the wait either: stopped after one role time all the same', async () => {
  const w = await moneyWorld();
  await w.add('builder', 2.8);
  expect((await w.money.check(w.run, true)).kind).toBe('refuse');
  const fresh = () =>
    w.spends.set('builder', { ...(w.spends.get('builder') as object), readAtMs: w.r.fakes.now } as never);
  w.r.fakes.advance(ROUND_TIMES.reviewMs - 60_000);
  fresh();
  // One look where Usage cannot say what the builder spent (unknown), then the figure is back.
  w.spends.delete('builder');
  expect((await w.money.check(w.run, true)).kind).not.toBe('allow');
  w.r.fakes.advance(61_000);
  w.spends.set('builder', {
    status: 'read',
    cost: { usdMicros: 2_800_000, unpricedCalls: 0 },
    readAtMs: w.r.fakes.now,
  } as never);
  const last = await w.money.check(w.run, true);
  expect(last.kind).toBe('stop');
});
