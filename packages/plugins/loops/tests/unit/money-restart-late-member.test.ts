import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { moneyWorld } from '../support/money-world.ts';

/**
 * After a COMPUTER restart Ferretry brings a member back late (the money door passed it again and again). If the run was stopped for
 * money in between, the member that comes back is stopped at the very next look (15 s): the tick settles every member of a stopped run,
 * whatever way its record came up (see money-admit-race.test.ts for a member that appears at a start).
 */
test('a member that comes back after the restart, once the run was stopped for money, is stopped at the next look', async () => {
  const w = await moneyWorld();
  const ferret = 'back';
  const base = {
    id: ferret as FerretId,
    name: 'Invented',
    role: 'helper',
    harness: 'fake',
    runner: 'tmux',
    folder: '/work/example',
    createdAt: new Date(w.r.fakes.now).toISOString(),
    stateAt: new Date(w.r.fakes.now).toISOString(),
    loopRun: { task: w.run.task, generation: w.run.generation },
  };
  // It is a member of the run (the one yes of its start), and it was running before the computer restarted.
  const admitted = await w.money.admit({
    ferret,
    run: { task: w.run.task, generation: w.run.generation },
    by: 'start',
    signal: new AbortController().signal,
  });
  expect(admitted.allow).toBe(true);
  w.records.set(ferret, { ...base, state: 'working' } as FerretSummary);
  w.proof.set(ferret, true);
  await w.money.tick();
  // Down since the restart: its terminal is gone and nothing runs.
  w.records.set(ferret, { ...base, state: 'stopped', cause: { kind: 'terminal_gone' } } as FerretSummary);
  await w.add('builder', 3.1);
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped).not.toContain(ferret);
  // Ferretry's resume lands now, after the stop.
  w.records.set(ferret, { ...base, state: 'working' } as FerretSummary);
  w.proof.set(ferret, true);
  await w.money.tick();
  expect(w.stopped).toContain(ferret);
});
