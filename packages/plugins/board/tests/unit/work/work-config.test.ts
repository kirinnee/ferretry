import { describe, expect, test } from 'bun:test';
import {
  BoardConfigSchema,
  DEFAULT_WORK_CONFIG,
  MAX_USD_FIGURE,
  projectMaxRunning,
  projectUsdPerDay,
  type WorkConfig,
  WorkConfigSchema,
  workLoosenings,
} from '../../../contract/index.ts';

const config = (work: unknown): WorkConfig => WorkConfigSchema.parse(work);

describe('the Work settings', () => {
  test('a machine that says nothing gets 12 for the machine, 6 for a project, no spend limit and 0.50 a task', () => {
    expect(DEFAULT_WORK_CONFIG).toEqual({
      capacity: { machine: { maxRunning: 12 }, defaultProject: { maxRunning: 6 }, projects: {} },
      minCostUsd: 0.5,
      dispatch: 'off',
    });
    expect(BoardConfigSchema.parse({}).work).toEqual(DEFAULT_WORK_CONFIG);
  });

  test('a spend limit is never filled in: absent stays absent', () => {
    expect(DEFAULT_WORK_CONFIG.capacity.machine.usdPerDay).toBeUndefined();
    expect(projectUsdPerDay(DEFAULT_WORK_CONFIG, 'p')).toBeUndefined();
  });

  test('every project has a limit: its own, else the default', () => {
    const work = config({ capacity: { projects: { p: { maxRunning: 2, usdPerDay: 9 }, q: { usdPerDay: 1 } } } });
    expect(projectMaxRunning(work, 'p')).toBe(2);
    expect(projectMaxRunning(work, 'q')).toBe(6);
    expect(projectMaxRunning(work, 'nobody')).toBe(6);
    expect(projectUsdPerDay(work, 'p')).toBe(9);
    expect(projectUsdPerDay(work, 'nobody')).toBeUndefined();
  });

  test('a project called like an Object.prototype member is just a project', () => {
    expect(projectMaxRunning(DEFAULT_WORK_CONFIG, 'constructor')).toBe(6);
    expect(projectUsdPerDay(DEFAULT_WORK_CONFIG, 'toString')).toBeUndefined();
  });

  test('refuses a negative or fractional cap, a negative limit and a key it does not know', () => {
    for (const work of [
      { capacity: { machine: { maxRunning: -1 } } },
      { capacity: { machine: { maxRunning: 1.5 } } },
      { capacity: { machine: { usdPerDay: -1 } } },
      { capacity: { projects: { p: { maxRunning: -2 } } } },
      { capacity: { surprise: 1 } },
      { minCostUsd: -1 },
    ])
      expect(WorkConfigSchema.safeParse(work).success).toBe(false);
  });
});

describe('the one bound on every money figure', () => {
  test('a spend limit or a minimum cost past the bound is refused with a sentence, at the config', () => {
    for (const work of [
      { capacity: { machine: { usdPerDay: 10_000_000_000 } } },
      { capacity: { projects: { p: { usdPerDay: MAX_USD_FIGURE + 1 } } } },
      { minCostUsd: 10_000_000_000 },
    ]) {
      const parsed = WorkConfigSchema.safeParse(work);
      expect(parsed.success).toBe(false);
      expect(JSON.stringify(parsed.error?.issues)).toContain('a money figure may be at most 1,000,000,000 USD');
    }
    expect(
      BoardConfigSchema.safeParse({ work: { capacity: { machine: { usdPerDay: 10_000_000_000 } } } }).success,
    ).toBe(false);
  });

  test('the bound itself is accepted', () => {
    expect(
      config({ capacity: { machine: { usdPerDay: MAX_USD_FIGURE } }, minCostUsd: MAX_USD_FIGURE }).minCostUsd,
    ).toBe(MAX_USD_FIGURE);
  });
});

describe('what an edit of the Work settings loosens (held for the owner)', () => {
  const loose = (before: unknown, after: unknown): readonly string[] =>
    workLoosenings(before === undefined ? undefined : config(before), config(after));

  test('nothing changed, or the defaults written out, loosens nothing', () => {
    expect(loose({}, {})).toEqual([]);
    expect(loose(undefined, {})).toEqual([]);
  });

  test('turning dispatch ON loosens (it starts and stops real ferrets): held for the owner; turning it off, or leaving it off, applies at once', () => {
    expect(loose({}, { dispatch: 'on' })).toEqual(['the board starts and stops ferrets on its own from now on']);
    expect(loose(undefined, { dispatch: 'on' })).toHaveLength(1);
    expect(loose({ dispatch: 'off' }, { dispatch: 'on' })).toHaveLength(1);
    expect(loose({ dispatch: 'on' }, { dispatch: 'on' })).toEqual([]);
    expect(loose({ dispatch: 'on' }, { dispatch: 'off' })).toEqual([]);
    expect(loose({}, { dispatch: 'off' })).toEqual([]);
    expect(WorkConfigSchema.safeParse({ dispatch: 'maybe' }).success).toBe(false);
  });

  test('raising a cap loosens; lowering one tightens', () => {
    expect(loose({}, { capacity: { machine: { maxRunning: 20 } } })).toEqual([
      'the limit of ferrets the board runs at once on this machine goes up from 12 to 20',
    ]);
    expect(loose({}, { capacity: { defaultProject: { maxRunning: 9 } } })).toEqual([
      'the limit of ferrets the board runs at once in one project goes up from 6 to 9',
      // every project without an entry holds the default, and the ones the file names are compared one by one
    ]);
    expect(loose({}, { capacity: { machine: { maxRunning: 4 }, defaultProject: { maxRunning: 2 } } })).toEqual([]);
  });

  test('a project cap is compared by what it holds in force, entry or default', () => {
    expect(loose({}, { capacity: { projects: { p: { maxRunning: 10 } } } })).toEqual([
      'the limit of ferrets the board runs at once in the project p goes up from 6 to 10',
    ]);
    expect(
      loose(
        { capacity: { projects: { p: { maxRunning: 10 } } } },
        { capacity: { projects: { p: { maxRunning: 3 } } } },
      ),
    ).toEqual([]);
    expect(loose({ capacity: { projects: { p: { maxRunning: 3 } } } }, {})).toEqual([
      'the limit of ferrets the board runs at once in the project p goes up from 3 to 6',
    ]);
  });

  test('setting or lowering a spend limit tightens; raising or removing one loosens', () => {
    expect(loose({}, { capacity: { machine: { usdPerDay: 40 } } })).toEqual([]);
    expect(loose({ capacity: { machine: { usdPerDay: 40 } } }, { capacity: { machine: { usdPerDay: 20 } } })).toEqual(
      [],
    );
    expect(loose({ capacity: { machine: { usdPerDay: 40 } } }, { capacity: { machine: { usdPerDay: 50 } } })).toEqual([
      'the daily spending limit of the board on this machine goes up from $40.00 to $50.00',
    ]);
    expect(loose({ capacity: { machine: { usdPerDay: 40 } } }, {})).toEqual([
      'the daily spending limit of the board on this machine ($40.00) is removed: there would be no limit',
    ]);
    expect(
      loose({ capacity: { projects: { p: { usdPerDay: 5 } } } }, { capacity: { projects: { p: { usdPerDay: 6 } } } }),
    ).toEqual(['the daily spending limit of the board in the project p goes up from $5.00 to $6.00']);
    expect(loose({ capacity: { projects: { p: { usdPerDay: 5 } } } }, { capacity: { projects: { p: {} } } })).toEqual([
      'the daily spending limit of the board in the project p ($5.00) is removed: there would be no limit',
    ]);
    expect(loose({}, { capacity: { projects: { p: { usdPerDay: 5 } } } })).toEqual([]);
  });

  test('a lower minimum cost reserves less, so it loosens; a higher one tightens', () => {
    expect(loose({}, { minCostUsd: 0.25 })).toEqual([
      'the money set aside for each task goes down from $0.50 to $0.25',
    ]);
    expect(loose({}, { minCostUsd: 2 })).toEqual([]);
  });

  test('says every loosening, in a stable order', () => {
    expect(
      loose(
        { capacity: { machine: { usdPerDay: 1 }, projects: { b: { usdPerDay: 1 }, a: { usdPerDay: 1 } } } },
        { capacity: { machine: { maxRunning: 13 }, projects: { b: { usdPerDay: 2 }, a: { usdPerDay: 2 } } } },
      ),
    ).toEqual([
      'the limit of ferrets the board runs at once on this machine goes up from 12 to 13',
      'the daily spending limit of the board on this machine ($1.00) is removed: there would be no limit',
      'the daily spending limit of the board in the project a goes up from $1.00 to $2.00',
      'the daily spending limit of the board in the project b goes up from $1.00 to $2.00',
    ]);
  });
});
