import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  effectiveLimits,
  DEFAULT_MACHINE_LOOP_CEILING as MACHINE,
  DEFAULT_PROJECT_LOOP_SETTINGS as PROJECT,
} from '../../contract/index.ts';
import { decideMoney, type MoneyInput } from '../../daemon/lib/rounds/money.ts';
import { moneyWorld } from '../support/money-world.ts';

const run = { task: 'F12', generation: 1, project: 'unfiled', startedAt: 100 };
const reading = (limits: MoneyInput['limits']): MoneyInput => ({
  run,
  runs: [run],
  limits,
  now: 1000,
  day: { startMs: 0, endMs: 10000 },
  start: false,
  unknownForMs: 0,
  sessions: [{ ...run, id: 'member', endedAt: null, live: true, usdMicros: 1_100_000 }],
});
for (const [name, project, machine, spec, scope, kind] of [
  ['spec', PROJECT, MACHINE, { maxUsd: 1, ownerMoneyApproved: false }, 'run', 'needs-yes'],
  ['project run', { ...PROJECT, run: { ...PROJECT.run, usd: 1 } }, MACHINE, undefined, 'run', 'needs-yes'],
  ['project day', { ...PROJECT, usdPerDay: 1 }, MACHINE, undefined, 'project-day', 'later'],
  ['machine day', PROJECT, { ...MACHINE, usdPerDay: 1 }, undefined, 'machine-day', 'later'],
  [
    'run/task-day tie',
    { ...PROJECT, run: { ...PROJECT.run, usd: 1 }, perLoop: { ...PROJECT.perLoop, usdPerDay: 1 } },
    MACHINE,
    undefined,
    'run',
    'needs-yes',
  ],
] as const)
  test(`R14: ${name} tells the true scope and way on`, () => {
    const decision = decideMoney(reading(effectiveLimits({ budget: {}, stop: {} }, project, machine, spec)));
    expect(decision.kind).toBe('stop');
    if (decision.kind === 'allow') throw new Error('must stop');
    expect(decision.refusal).toMatchObject({ scope, kind });
    if (name === 'spec') expect(decision.sentence).toContain('The spec allows');
    else if (scope === 'run') expect(decision.sentence).toContain('The limit for one run');
  });

test('R16: a detached helper is never re-stamped and passes no membership to a new helper', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('missing facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1 });
  await w.add('builder', 0.1);
  await w.add('helper', 0.1, 'builder');
  await w.money.tick();
  await w.money.detach('F12', await w.money.snapshot('F12'), 'helper');
  const helper = w.records.get('helper');
  if (helper === undefined) throw new Error('missing helper');
  w.records.set('new-helper', { ...helper, id: 'new-helper' as FerretId, parent: 'helper' as FerretId });
  const spend = w.spends.get('builder');
  if (spend === undefined) throw new Error('missing spend');
  w.spends.set('new-helper', spend);
  let stamps = 0;
  const stamp = w.ferrets.setLoopRun?.bind(w.ferrets);
  w.ferrets.setLoopRun = async (...args) => {
    stamps += 1;
    await stamp?.(...args);
  };
  const warnings: string[] = [];
  w.deps.warn = message => {
    warnings.push(message);
  };
  for (let n = 0; n < 3; n += 1) await w.money.tick();
  expect(stamps).toBe(0);
  expect(warnings).toEqual([]);
  expect(w.records.get('helper')?.loopRun).toBeUndefined();
  expect(w.records.get('new-helper')?.loopRun).toBeUndefined();
  expect(await w.store.member('new-helper')).toBeUndefined();
});

test('R17: a never-answering first stop does not hold the other members or the next money tick', async () => {
  const w = await moneyWorld();
  await w.add('first', 3.1);
  await w.add('second', 0.1);
  await w.add('third', 0.1);
  const entered = Promise.withResolvers<void>();
  let attempts = 0;
  let reads = 0;
  const timers = new Set<() => void>();
  w.deps.after = (_ms: number, fire: () => void) => {
    timers.add(fire);
    return () => {
      timers.delete(fire);
    };
  };
  const stop = w.ferrets.stop.bind(w.ferrets);
  w.ferrets.stop = async (id, how, reason) => {
    if (id === 'first') {
      attempts += 1;
      entered.resolve();
      await new Promise<void>(() => {});
    } else await stop(id, how, reason);
  };
  const read = w.usage.sessionSpend.bind(w.usage);
  w.usage.sessionSpend = async ids => {
    reads += 1;
    return await read(ids);
  };
  const ticking = w.money.tick();
  await entered.promise;
  await Bun.sleep(0);
  expect(w.stopped.sort()).toEqual(['second', 'third']);
  for (const fire of [...timers]) fire();
  await ticking;
  const previousReads = reads;
  const next = w.money.tick();
  await Bun.sleep(0);
  expect(attempts).toBe(1);
  expect(reads).toBeGreaterThan(previousReads);
  for (const fire of [...timers]) fire();
  await next;
});

test('E2: after allow an old member is told to choose More rounds', async () => {
  const w = await moneyWorld();
  await w.add('builder', 3.1);
  await w.money.tick();
  await w.store.clearStop(w.run, w.r.fakes.now);
  const answer = await w.money.admit({
    ferret: 'builder',
    run: w.run,
    by: 'resume',
    signal: new AbortController().signal,
  });
  expect(answer).toMatchObject({
    allow: false,
    refusal: { kind: 'needs-yes' },
    sentence: 'More money is allowed. Choose More rounds on the task, or take this ferret out.',
  });
});
