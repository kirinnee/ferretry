import { expect, test } from 'bun:test';
import { roundsStops } from '@ferretry/plugin-board/contract';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { moneyViews } from '../../daemon/lib/rounds/money-view.ts';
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
    'Approve a new spec with a higher amount, then allow the run again on this page, then choose More rounds. What this task used today counts toward it.',
  );
  expect(item?.context).not.toContain('Allow more money');
});
test('R9: a day limit names Settings and reset, with no invented task reference', async () => {
  const item = await raised(stop('machine-day', []));
  expect(item?.context).toContain('Settings');
  expect(item?.context).toContain('The day turns');
  expect(item).not.toHaveProperty('about');
});
