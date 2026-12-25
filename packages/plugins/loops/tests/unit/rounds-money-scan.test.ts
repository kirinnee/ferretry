import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { moneyWorld } from '../support/money-world.ts';

// The same logical ended data on either reviewed schema: no production compatibility branch.
test('R5: 5000 closed members from older days add no rows or ferret reads to a tick', async () => {
  const w = await moneyWorld();
  w.r.fakes.now = Date.parse('2026-12-24T12:00:00.000Z');
  await w.add('current', 0.1);
  let rows = 0;
  let reads = 0;
  const members = w.store.members.bind(w.store);
  const get = w.ferrets.get.bind(w.ferrets);
  w.store.members = async (...args) => {
    const found = await members(...args);
    rows += found.length;
    return found;
  };
  w.ferrets.get = async id => {
    reads += 1;
    return await get(id);
  };
  await w.money.tick();
  const before = { rows, reads };
  const closed = w.r.w.db
    .rows<{ name: string }>('PRAGMA table_info(round_money_members)')
    .some(row => row.name === 'closed');
  w.r.w.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x < 5000)
    INSERT INTO round_money_members (ferret,task,generation,project,started_at,ended_at,final_usd_micros,${closed ? 'closed' : 'detached'})
    SELECT 'old-' || x, 'F99', 1, 'unfiled', 100, 200, 10000, 1 FROM n`);
  rows = 0;
  reads = 0;
  await w.money.tick();
  expect({ rows, reads }).toEqual(before);
});

test('R5: all active runs share one Usage snapshot in a money tick', async () => {
  const w = await moneyWorld();
  await w.add('first', 0.1);
  const initial = await w.deps.facts('F12');
  if (initial === undefined) throw new Error('no facts');
  w.deps.facts = async task => ({ ...initial, task });
  await w.r.runs.start('owner', 'second-run', {
    task: 'F13',
    project: 'unfiled',
    lead: w.run.lead,
    config: w.run.config,
    at: w.r.fakes.now,
  });
  w.records.set('second', {
    ...w.records.get('first'),
    id: 'second' as FerretId,
    loopRun: { task: 'F13', generation: 1 },
  } as FerretSummary);
  w.spends.set('second', w.spends.get('first')!);
  await w.store.admit({
    id: 'second',
    task: 'F13',
    generation: 1,
    project: 'unfiled',
    startedAt: w.r.fakes.now,
    endedAt: null,
    live: true,
  });
  let calls = 0;
  const read = w.usage.sessionSpend.bind(w.usage);
  w.usage.sessionSpend = async ids => {
    calls += 1;
    return await read(ids);
  };
  await w.money.tick();
  // One snapshot per tick: every member is asked ONCE (a call each, side by side), never once per run that counts it.
  expect(calls).toBe(2);
});
