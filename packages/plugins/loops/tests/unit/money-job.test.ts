import { expect, test } from 'bun:test';
import { seconds } from '@ferretry/std';
import { MONEY_JOB, moneyJob } from '../../daemon/lib/rounds/money-job.ts';
import { moneyWorld } from '../support/money-world.ts';

test('the money job looks every 15 s on its own: a run over its limit is stopped by it alone', async () => {
  const w = await moneyWorld();
  const job = moneyJob({ money: w.money, warn: () => {} });
  expect(job.id).toBe(MONEY_JOB);
  expect(job.schedule).toEqual({ every: seconds(15) });
  // Nothing else runs: the rounds job is busy awaiting a command that never ends.
  await w.add('builder', 3.1);
  await job.run();
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped.length).toBeGreaterThanOrEqual(1);
});

test('the job goes on looking when only a stopped run is left to settle, and says nothing twice', async () => {
  const w = await moneyWorld();
  const job = moneyJob({ money: w.money, warn: () => {} });
  await w.add('builder', 3.1);
  await job.run();
  await job.run();
  await job.run();
  expect(await w.store.stops()).toHaveLength(1);
});

test('two looks at the same moment are one shared look', async () => {
  const reads = async (times: number) => {
    const w = await moneyWorld();
    await w.add('builder', 0.5);
    let calls = 0;
    const read = w.usage.sessionSpend;
    w.usage.sessionSpend = async ids => {
      calls += 1;
      return await read(ids);
    };
    const job = moneyJob({ money: w.money, warn: () => {} });
    await Promise.all(Array.from({ length: times }, () => job.run()));
    return calls;
  };
  const once = await reads(1);
  expect(once).toBeGreaterThan(0);
  expect(await reads(3)).toBe(once);
});

test('a look that throws is said and the job goes on', async () => {
  const warned: string[] = [];
  const job = moneyJob({
    money: {
      tick: async () => {
        throw new Error('damaged');
      },
    },
    warn: what => warned.push(what),
  });
  await job.run();
  await job.run();
  expect(warned).toEqual([
    'money could not be looked at; each start still checks first',
    'money could not be looked at; each start still checks first',
  ]);
});
