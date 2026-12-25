/** Existing entry points only: these assertions also run unchanged against the pre-money base. */
import { describe, expect, test } from 'bun:test';
import {
  readMakeSpec,
  effectiveLimits,
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
} from '../../contract/index.ts';

const spec = '## Done when\n- G1: money stops work\n\n## Built check\n- run: bun test packages/example (proves G1)\n';
const read = (money: string) => readMakeSpec(`${spec}\n## Limits\n${money}\n`);

describe('the spec version names its amount', () => {
  test('a readable spec carries its exact money amount', () => {
    const result = read('- money: $25.01');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toHaveProperty('maxUsd', 25.01);
  });
  for (const money of [
    '- money: $0',
    '- money: tomorrow',
    '- money: $-25',
    '- money: $NaN',
    '- money: $25\n- money: $250',
    'money: $25',
    '- note: one amount\n  - money: $25',
  ]) {
    test(`unreadable amount refuses: ${money.replaceAll('\n', ' / ')}`, () => {
      const result = read(money);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.join(' ')).toContain('positive amount');
    });
  }
});

describe('one effective-limits rule for a proved owner amount', () => {
  test('only a proved owner amount replaces both run and task-day settings', () => {
    const got = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING, {
      maxUsd: 25,
      ownerMoneyApproved: true,
    });
    expect(got.runUsd).toEqual({ value: 25, setBy: 'spec' });
    expect(got.loopUsdPerDay).toEqual({ value: 25, setBy: 'spec' });
  });
  test('a lead approval can tighten the setting', () => {
    const got = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING, {
      maxUsd: 1,
      ownerMoneyApproved: false,
    });
    expect(got.runUsd).toEqual({ value: 1, setBy: 'spec' });
    expect(got.loopUsdPerDay).toEqual({ value: 1, setBy: 'spec' });
  });
  test('a proved amount leaves the project and machine day limits on top', () => {
    const got = effectiveLimits(
      { budget: {}, stop: {} },
      { ...DEFAULT_PROJECT_LOOP_SETTINGS, usdPerDay: 7 },
      { ...DEFAULT_MACHINE_LOOP_CEILING, usdPerDay: 8 },
      { maxUsd: 25, ownerMoneyApproved: true },
    );
    expect(got.runUsd).toEqual({ value: 25, setBy: 'spec' });
    expect(got.loopUsdPerDay).toEqual({ value: 7, setBy: 'project' });
    expect(got.projectUsdPerDay.value).toBe(7);
    expect(got.machineUsdPerDay.value).toBe(8);
  });
});
