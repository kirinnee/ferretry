import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  DEFAULT_MACHINE_LOOP_CEILING as MACHINE,
  DEFAULT_PROJECT_LOOP_SETTINGS as PROJECT,
  effectiveLimits,
} from '../../contract/index.ts';
import { moneyWorld } from '../support/money-world.ts';

async function specWorld() {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('missing facts');
  let amount = 1;
  let current = { ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true, ownerMoneyApproved: false };
  w.deps.facts = async () => current;
  w.deps.limits = () =>
    effectiveLimits({ budget: {}, stop: {} }, PROJECT, MACHINE, { maxUsd: amount, ownerMoneyApproved: false });
  await w.add('builder', 1.12);
  await w.money.tick();
  return {
    ...w,
    newer: () => {
      amount = 2;
      current = { ...current, specVersion: 2, specDigest: '2:invented' };
      return current;
    },
  };
}

test('R18/F3: a spec stop remembers its source and names the task day, not a new run’s spend', async () => {
  const w = await specWorld();
  expect((await w.store.stops())[0]).toMatchObject({
    setBy: 'spec',
    sentence: 'This task has used $1.12 of the $1.00 its spec allows.',
  });
});

test('R18: the old spec offers a new spec first; a lead’s new approval alone never clears the money hold', async () => {
  const w = await specWorld();
  expect(await w.money.snapshot('F12')).toMatchObject({ allowAvailable: false });
  const answer = await w.money.admit({
    ferret: 'builder',
    run: w.run,
    by: 'resume',
    signal: new AbortController().signal,
  });
  expect(answer.allow).toBe(false);
  if (answer.allow) throw new Error('must refuse');
  expect(answer.sentence).toContain('Approve a new spec with a higher amount, then allow the run again');
  expect(answer.sentence).not.toContain('Allow more money');
  const nextFacts = w.newer();
  expect(await w.money.snapshot('F12')).toMatchObject({ allowAvailable: true });
  await expect(w.money.start(nextFacts, async () => true)).rejects.toMatchObject({ code: 'money_refused' });
  expect((await w.store.run('F12', 1))?.stopKey).not.toBeNull();
  await w.money.allow('F12', await w.money.snapshot('F12'));
  await w.money.start(
    nextFacts,
    async () =>
      await w.r.runs.start('owner', 'second-spec', {
        task: 'F12',
        project: w.run.project,
        lead: w.run.lead,
        config: w.run.config,
        at: w.r.fakes.now,
        specVersion: 2,
        specDigest: '2:invented',
      }),
  );
  const next = await w.r.runs.get('F12');
  if (next === undefined) throw new Error('missing next run');
  const old = w.records.get('builder');
  if (old === undefined) throw new Error('missing builder');
  w.records.set('next-builder', {
    ...old,
    id: 'next-builder' as FerretId,
    state: 'working',
    loopRun: { task: next.task, generation: next.generation },
  });
  const spend = w.spends.get('builder');
  if (spend?.status !== 'read') throw new Error('missing read');
  w.spends.set('next-builder', { ...spend, cost: { usdMicros: 870_000, unpricedCalls: 0 } });
  await w.store.admit({
    id: 'next-builder',
    task: next.task,
    generation: next.generation,
    project: next.project,
    startedAt: w.r.fakes.now,
    endedAt: null,
    live: true,
  });
  expect((await w.money.check(next, false)).kind).toBe('allow');
  w.spends.set('next-builder', { ...spend, cost: { usdMicros: 880_000, unpricedCalls: 0 } });
  const decision = await w.money.check(next, false);
  expect(decision).toMatchObject({ kind: 'stop', sentence: 'This task has used $2.00 of the $2.00 its spec allows.' });
});

test('S6: a timed-out member settlement stays single until its underlying work ends; then it may retry', async () => {
  const w = await moneyWorld();
  await w.add('builder', 3.1);
  const gate = Promise.withResolvers<void>();
  const timers = new Set<() => void>();
  w.deps.after = (_ms: number, fire: () => void) => {
    timers.add(fire);
    return () => {
      timers.delete(fire);
    };
  };
  const stop = w.ferrets.stop.bind(w.ferrets);
  let attempts = 0;
  w.ferrets.stop = async (...args) => {
    attempts += 1;
    if (attempts === 1) {
      await gate.promise;
      throw new Error('delayed failure');
    }
    await stop(...args);
  };
  const first = w.money.tick();
  await Bun.sleep(0);
  for (const fire of [...timers]) fire();
  await first;
  for (let n = 0; n < 3; n += 1) {
    const next = w.money.tick();
    await Bun.sleep(0);
    for (const fire of [...timers]) fire();
    await next;
  }
  expect(attempts).toBe(1);
  gate.resolve();
  await Bun.sleep(0);
  await w.money.tick();
  expect(attempts).toBe(2);
  expect(w.stopped).toEqual(['builder']);
});
