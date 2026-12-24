import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { moneyLimitSentence } from '../../contract/money-words.ts';

async function stopped(amount = 3.1) {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', amount);
  await w.money.tick();
  return w;
}

test('W3: a $3 new run with $1.20 left in the project day reports $1.20 more', async () => {
  const w = await stopped();
  const limits = w.deps.limits();
  w.deps.limits = () => ({ ...limits, projectUsdPerDay: { value: 4.3, setBy: 'project' } });
  expect(await w.money.snapshot('F12')).toMatchObject({ amountUsd: 3, leftUsd: 1.2, allowAvailable: true });
});

test('W3: a new $2 spec after this task used $1.12 reports $0.88 more', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  let version = 1;
  let amount = 1;
  const limits = w.deps.limits();
  w.deps.facts = async () => ({
    ...facts,
    specVersion: version,
    specDigest: `${version}:invented`,
    specApproved: true,
  });
  w.deps.limits = () => ({
    ...limits,
    runUsd: { value: amount, setBy: 'spec' },
    loopUsdPerDay: { value: amount, setBy: 'spec' },
  });
  await w.add('builder', 1.12);
  await w.money.tick();
  version = 2;
  amount = 2;
  expect(await w.money.snapshot('F12')).toMatchObject({ amountUsd: 2, leftUsd: 0.88, allowAvailable: true });
});

test('W7: one scope sentence is stored with the exact figures the card can draw', async () => {
  const w = await stopped();
  expect((await w.store.stops())[0]).toMatchObject({
    sentence: 'Used $3.10. The limit for one run is $3.00.',
    usedUsd: 3.1,
    limitUsd: 3,
  });
});

test('W6: one task is named in its title; a shared stop counts tasks and never uses an id', async () => {
  const w = await stopped();
  const saved = (await w.store.stops())[0];
  if (saved === undefined) throw new Error('no stop');
  const titles: string[] = [];
  const items = moneyItems({
    displayZone: () => undefined,
    asks: () =>
      ({
        find: async () => ({ rows: [] }),
        raise: async (value: { title: string }) => {
          titles.push(value.title);
          return 'A1';
        },
        show: async () => undefined,
        close: async () => {},
      }) as never,
  });
  await items.reconcile([{ ...saved, runs: [{ ...saved.runs[0]!, title: 'Sort the pine ledger' }] } as never]);
  await items.reconcile([{ ...saved, runs: [...saved.runs, { task: 'F13', generation: 1, folder: '/work/cedar' }] }]);
  expect(titles).toEqual(['Sort the pine ledger reached its money limit', '2 tasks reached a money limit']);
});

test('Leave stopped: snooze keeps the same open money item and reconciliation raises no replacement', async () => {
  const w = await stopped();
  const saved = (await w.store.stops())[0];
  if (saved === undefined) throw new Error('no stop');
  const store = new StubAsksV2Store();
  const asks = store.view('loops');
  const items = moneyItems({ displayZone: () => undefined, recoveryPending: async () => true, asks: () => asks });
  await items.reconcile([saved]);
  const first = (await asks.find({ state: ['open'] })).rows[0];
  if (first === undefined) throw new Error('no item');
  await store
    .view('host')
    .snooze(first.id, { until: '2030-01-01T09:00:00.000Z' as never }, { requestId: 'leave-invented' });
  await items.reconcile([saved]);
  expect((await asks.find({ state: ['open'] })).rows.map(row => row.id)).toEqual([first.id]);
  expect(await asks.show(first.id)).toMatchObject({
    state: 'open',
    waiting: 'snoozed',
    raiseKey: `loops.money:${saved.key}`,
  });
});

test('W6: long and missing task names keep money-item titles within fifty characters', async () => {
  const w = await stopped();
  const saved = (await w.store.stops())[0];
  if (saved === undefined) throw new Error('no stop');
  for (const scope of ['run', 'unknown'] as const)
    for (const title of ['A very long invented pine ledger task '.repeat(20), undefined]) {
      const asks = new StubAsksV2Store().view('loops');
      await moneyItems({ displayZone: () => undefined, recoveryPending: async () => true, asks: () => asks }).reconcile(
        [
          {
            ...saved,
            scope,
            runs: [{ task: 'F12', generation: 1, folder: '/work/pine', ...(title === undefined ? {} : { title }) }],
          },
        ],
      );
      const item = (await asks.find({ state: ['open'] })).rows[0];
      expect(item?.title.length).toBeLessThanOrEqual(50);
      expect(item?.title).not.toContain('F12');
    }
});

test('E4/E11: a day cause names today and the day limit in its sentence and title', async () => {
  expect(moneyLimitSentence('project-day', 15.12, 15, 'project')).toBe(
    'This project used $15.12 today. Its limit is $15.00 a day.',
  );
  const w = await stopped();
  const saved = (await w.store.stops())[0];
  if (saved === undefined) throw new Error('no stop');
  const asks = new StubAsksV2Store().view('loops');
  await moneyItems({ displayZone: () => undefined, recoveryPending: async () => true, asks: () => asks }).reconcile([
    {
      ...saved,
      scope: 'project-day',
      runs: [{ task: 'F12', generation: 1, folder: '/work/pine', title: 'Pine ledger' }],
    },
  ]);
  expect((await asks.find({ state: ['open'] })).rows[0]?.title).toBe('Pine ledger stopped: day limit reached');
});

test('E13: money recovery and approval words never promise a missing Settings page', async () => {
  for (const path of [
    'packages/plugins/loops/daemon/lib/items/money-items.ts',
    'packages/plugins/loops/daemon/lib/rounds/money-recovery.ts',
    'packages/plugins/loops/app/features/ask-cards/money-card.tsx',
    'packages/plugins/board/app/views/detail/work-sections.tsx',
    'docs/loops-money.md',
  ]) {
    expect(await Bun.file(path).text(), path).not.toContain('Settings');
  }
});

test('Without a recovery check an open money item is closed when its stop is gone, and kept while the stop stands', async () => {
  const w = await stopped();
  const saved = (await w.store.stops())[0];
  if (saved === undefined) throw new Error('no stop');
  const store = new StubAsksV2Store();
  const asks = store.view('loops');
  const items = moneyItems({ displayZone: () => undefined, asks: () => asks });
  await items.reconcile([saved]);
  await items.reconcile([saved]);
  expect((await asks.find({ state: ['open'] })).rows).toHaveLength(1);
  await items.reconcile([]);
  expect((await asks.find({ state: ['open'] })).rows).toHaveLength(0);
});
