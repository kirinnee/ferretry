import { expect, test } from 'bun:test';
import { roundsStops } from '@ferretry/plugin-board/contract';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { moneyViews } from '../../daemon/lib/rounds/money-view.ts';
import { loopsAskCardOf } from '../../contract/ask-keys.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';
import type { MoneyStop } from '../../daemon/lib/rounds/money-store.ts';

const allowance = {
  requestedUsd: 25,
  settingUsd: 3,
  maximumUsd: 25,
  settingMaximumUsd: 3,
  source: 'spec',
  settingSource: 'the project’s setting',
};
test('R10: a lift invitation distinguishes the app passkey from every other yes', () => {
  const words = roundsStops(allowance);
  expect(words).toContain('any other yes allows $3.00');
  expect(words).toContain('passkey');
});
test('R12: an unreadable spec amount is refused on the approval screen', () => {
  const money = moneyViews({ project: () => undefined, machine: () => undefined }).view.read(
    'unfiled',
    '## Limits\n- money: 25 dollars\n',
  );
  expect(roundsStops(money)).toContain('positive amount');
});
const stop = (
  scope: MoneyStop['scope'],
  runs = [{ task: 'F12', generation: 1, folder: '/work/example' }],
): MoneyStop => ({
  key: 'invented',
  scope,
  subject: 'machine',
  dayStart: 1,
  sentence: 'Spend could not be read.',
  at: 2,
  runs,
  resetsAtMs: 2000000,
  timeZone: 'America/Los_Angeles',
});
const raised = async (value: MoneyStop) => {
  const seen: Record<string, unknown>[] = [];
  await moneyItems({
    displayZone: () => undefined,
    asks: () =>
      ({
        find: async () => ({ rows: [] }),
        raise: async (input: Record<string, unknown>) => {
          seen.push(input);
          return 'A1';
        },
        show: async () => undefined,
        close: async () => undefined,
      }) as never,
  }).reconcile([value]);
  return seen[0];
};
test('R9: unread spend names its own cause and Usage, never raising the limit', async () => {
  const item = await raised(stop('unknown'));
  expect(item?.title).toContain('could not be read');
  expect(item?.context).toContain('Usage');
  expect(item?.context).not.toContain('Raise the limit');
});
test('R9: a run limit offers more money or a new spec', async () => {
  const item = await raised(stop('run'));
  expect(item?.context).toContain('new spec with a higher amount');
  expect(item?.context).not.toContain('Raise the limit in Settings');
});
test('R18: a spec limit names new spec, paired-device allow and More rounds in order', async () => {
  const item = await raised({ ...stop('run'), setBy: 'spec' });
  expect(item?.context).toContain(
    '1. Press New spec.\n2. Approve it with a higher amount.\n3. Come back here and press Go on.\nWhat this task used today counts toward the new amount.',
  );
  expect(item?.context).not.toContain('Allow more money');
});
test('R9: a day limit names the confirmed file raise and reset, with no invented task reference', async () => {
  const item = await raised(stop('machine-day', []));
  expect(item?.context).toContain('ask a ferret to raise the limit: you confirm it here in the app.');
  expect(item?.context).toContain('The day starts again');
  expect(item).not.toHaveProperty('about');
});

test('R19: an allowed item stays open while its second step is pending, then closes', async () => {
  let pending = true;
  const closed: string[] = [];
  const items = moneyItems({
    displayZone: () => undefined,
    recoveryPending: async () => pending,
    asks: () =>
      ({
        find: async (query: { keyPrefix?: string }) => ({ rows: query.keyPrefix ? [{ id: 'A1' }] : [] }),
        show: async () => ({ raiseKey: 'loops.money:invented' }),
        close: async () => {
          closed.push('A1');
        },
        raise: async () => 'A1',
      }) as never,
  });
  await items.reconcile([]);
  expect(closed).toEqual([]);
  pending = false;
  await items.reconcile([]);
  expect(closed).toEqual(['A1']);
});

test('R19: an ended task closes its item even while the durable money stop remains', async () => {
  const value = stop('run');
  const closed: string[] = [];
  const items = moneyItems({
    displayZone: () => undefined,
    recoveryPending: async () => false,
    asks: () =>
      ({
        find: async () => ({ rows: [{ id: 'A1' }] }),
        show: async () => ({ raiseKey: `loops.money:${value.key}` }),
        close: async () => {
          closed.push('A1');
        },
        raise: async () => 'A1',
      }) as never,
  });
  await items.reconcile([value]);
  expect(closed).toEqual(['A1']);
});

test('R19 keys: every actual run, task-day, project-day, machine-day and unknown stop round-trips through its card key', async () => {
  for (const scope of ['run', 'task-day', 'project-day', 'machine-day', 'unknown'] as const) {
    const w = await moneyWorld();
    const limits = w.deps.limits();
    const field =
      scope === 'task-day'
        ? 'loopUsdPerDay'
        : scope === 'project-day'
          ? 'projectUsdPerDay'
          : scope === 'machine-day'
            ? 'machineUsdPerDay'
            : 'runUsd';
    w.deps.limits = () => ({ ...limits, [field]: { value: 1, setBy: 'project' } });
    await w.add('builder', 1.12);
    if (scope === 'unknown') {
      w.spends.delete('builder');
      await w.money.tick();
      await elapse(w, 5 * 60_000, () => w.money.tick());
    }
    await w.money.tick();
    const saved = (await w.store.stops())[0];
    expect(saved?.scope).toBe(scope);
    if (saved === undefined) throw new Error('no stop');
    const keys: string[] = [];
    await moneyItems({
      displayZone: () => undefined,
      asks: () =>
        ({
          find: async () => ({ rows: [] }),
          show: async () => undefined,
          close: async () => {},
          raise: async (_value: unknown, options: { raiseKey: string }) => {
            keys.push(options.raiseKey);
            return 'A1';
          },
        }) as never,
    }).reconcile([saved]);
    expect(keys).toEqual([`loops.money:${saved.key}`]);
    expect(loopsAskCardOf(keys[0])).toEqual({ kind: 'money', key: saved.key });
  }
});
