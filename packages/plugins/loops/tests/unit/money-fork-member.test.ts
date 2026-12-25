import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { moneyWorld } from '../support/money-world.ts';

/**
 * D3. A ferret inside a run is forked (or copied to another login and continued): the new ferret is a member of the same run through
 * the same door, it is counted once, and what it copied of the first one's conversation is not counted a second time. Usage's own
 * reader excludes the copied part (rows in `fork-reading.test.ts`, with the real reader); the rows here prove what is Loops' share:
 * the new member's figure is its own, the run's sum is each member once, and a money stop reaches the fork.
 */

const whole = (usd: number, at: number): SessionSpend => ({
  status: 'read',
  readAtMs: at,
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

const limited = (runUsd: number) =>
  effectiveLimits(
    { budget: {}, stop: {} },
    {
      ...DEFAULT_PROJECT_LOOP_SETTINGS,
      run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: runUsd },
      perLoop: { ...DEFAULT_PROJECT_LOOP_SETTINGS.perLoop, usdPerDay: 40 },
    },
    DEFAULT_MACHINE_LOOP_CEILING,
  );

test('D3: a fork of a member goes through the door, is a member of the same run, and is counted once beside its source', async () => {
  const w = await moneyWorld();
  w.deps.limits = () => limited(1);
  await w.add('builder', 0.4);
  const run = { task: w.run.task, generation: w.run.generation };
  // The fork starts: the door says yes and the membership is written under the same run.
  const answer = await w.money.admit({ ferret: 'fork', run, by: 'start', signal: new AbortController().signal });
  expect(answer.allow).toBe(true);
  expect(await w.store.member('fork', run)).toMatchObject({ id: 'fork', task: run.task, generation: run.generation });
  w.records.set('fork', {
    id: 'fork' as FerretId,
    name: 'Invented',
    role: 'helper',
    harness: 'fake',
    runner: 'tmux',
    folder: '/work/example',
    state: 'working',
    parent: 'builder',
    createdAt: new Date(w.r.fakes.now).toISOString(),
    stateAt: new Date(w.r.fakes.now).toISOString(),
    loopRun: run,
  } as FerretSummary);
  // Usage reads the fork's OWN new requests ($0.20): its copied $0.40 stays with the source. $0.40 + $0.20 is under the $1.00 of the run.
  w.spends.set('fork', whole(0.2, w.r.fakes.now));
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
  expect(w.stopped).toEqual([]);
  // Counted twice it would be $0.40 + $0.20 + $0.40 = $1.00 and stop. It is not.
  w.r.fakes.advance(1_000);
  w.spends.set('builder', whole(0.4, w.r.fakes.now));
  w.spends.set('fork', whole(0.2, w.r.fakes.now));
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
});

test('D3: the fork is inside the run: its own spend plus its source reaches the limit and the money stop ends the fork too', async () => {
  const w = await moneyWorld();
  w.deps.limits = () => limited(1);
  await w.add('builder', 0.4);
  await w.add('fork', 0.7, 'builder');
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped).toContain('fork');
  expect(w.stopped).toContain('builder');
  expect((await w.store.stops())[0]?.sentence).toContain('Used $1.10');
});
