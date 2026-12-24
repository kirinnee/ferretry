import { expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../contract/index.ts';
import { moneyViews } from '../../daemon/lib/rounds/money-view.ts';

const SPEC = (usd: number) => `## Limits\n\n- money: $${String(usd)}\n`;

test('the view names who sets the amount: the spec, the project or the machine', () => {
  const plain = moneyViews({ project: () => undefined, machine: () => undefined }).view;
  const spec = plain.read('unfiled', SPEC(1));
  expect(spec).toMatchObject({ requestedUsd: 1, source: 'spec' });
  const project = moneyViews({
    project: () => ({ ...DEFAULT_PROJECT_LOOP_SETTINGS, usdPerDay: 1.5 }),
    machine: () => undefined,
  }).view.read('unfiled', SPEC(25));
  expect(project).toMatchObject({ settingSource: 'the project’s setting', maximumUsd: 1.5 });
  const machine = moneyViews({
    project: () => undefined,
    machine: () => ({ ...DEFAULT_MACHINE_LOOP_CEILING, usdPerDay: 0.5 }),
  }).view.read('unfiled', SPEC(25));
  expect(machine).toMatchObject({ settingSource: 'the machine’s day limit', maximumUsd: 0.5 });
  expect(plain.read('unfiled', '## Limits\n\n- money: lots\n')?.refusal).toContain('positive amount');
});
