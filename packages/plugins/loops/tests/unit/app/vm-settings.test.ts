import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../../contract/index.ts';
import {
  MACHINE_SETTING_DEFS,
  PROJECT_SETTING_DEFS,
  buildPatch,
  raisesOf,
  settingRows,
  unitWords,
  valueAt,
} from '../../../app/lib/vm-settings.ts';

const settings = { ...DEFAULT_PROJECT_LOOP_SETTINGS };
const defaults = { ...DEFAULT_PROJECT_LOOP_SETTINGS };

describe('every limit with its default', () => {
  test('a project with no file shows the defaults, each marked default', () => {
    const rows = settingRows(PROJECT_SETTING_DEFS, settings, defaults);
    expect(rows).toHaveLength(11);
    expect(rows.find(row => row.key === 'run.minutes')).toMatchObject({
      value: 30,
      shown: '30 min',
      defaultShown: 'default 30 min',
      isDefault: true,
      optional: false,
    });
    expect(rows.find(row => row.key === 'run.usd')).toMatchObject({ shown: '$3' });
    expect(rows.find(row => row.key === 'haltAfter')).toMatchObject({ shown: '2' });
    expect(rows.find(row => row.key === 'usdPerDay')).toMatchObject({
      value: undefined,
      shown: 'no limit of its own',
      isDefault: true,
      optional: true,
    });
  });

  test('a changed value is not the default', () => {
    const rows = settingRows(PROJECT_SETTING_DEFS, { ...settings, run: { minutes: 15, usd: 3 } }, defaults);
    expect(rows.find(row => row.key === 'run.minutes')).toMatchObject({ shown: '15 min', isDefault: false });
  });

  test('the machine ceiling has five', () => {
    expect(
      settingRows(MACHINE_SETTING_DEFS, { ...DEFAULT_MACHINE_LOOP_CEILING }, { ...DEFAULT_MACHINE_LOOP_CEILING }),
    ).toHaveLength(5);
  });

  test('values at dotted keys', () => {
    expect(valueAt(settings, 'perLoop.maxRuns')).toBe(5);
    expect(valueAt(settings, 'perLoop.nope')).toBeUndefined();
    expect(valueAt(settings, 'nope.deeper')).toBeUndefined();
    expect(valueAt(settings, 'haltAfter')).toBe(2);
    expect(unitWords({ key: 'k', label: 'l', unit: 'usd' }, 2)).toBe('$2');
  });
});

describe('the patch an edit makes', () => {
  test('only changed numbers; blank or unchanged or nonsense is ignored', () => {
    const patch = buildPatch(PROJECT_SETTING_DEFS, settings, {
      'run.minutes': '15',
      haltAfter: '2',
      selfHalt: '',
      'run.usd': 'abc',
      'perLoop.maxRuns': '0',
      'perLoop.usdPerDay': ' 7.5 ',
    });
    expect(patch).toEqual({ set: { 'run.minutes': 15, 'perLoop.usdPerDay': 7.5 }, unset: [] });
  });

  test('a blank optional cap that was set is dropped; one that was never set is left', () => {
    expect(buildPatch(PROJECT_SETTING_DEFS, { ...settings, usdPerDay: 10 }, { usdPerDay: '' }).unset).toEqual([
      'usdPerDay',
    ]);
    expect(buildPatch(PROJECT_SETTING_DEFS, settings, { usdPerDay: '' }).unset).toEqual([]);
    expect(buildPatch(PROJECT_SETTING_DEFS, settings, {}).set).toEqual({});
  });
});

describe('what a raise waits for', () => {
  test('lowering applies at once: nothing waits', () => {
    expect(raisesOf('project', settings, { set: { 'run.minutes': 10 }, unset: [] })).toEqual([]);
    expect(raisesOf('machine', { ...DEFAULT_MACHINE_LOOP_CEILING }, { set: { usdPerDay: 10 }, unset: [] })).toEqual([]);
  });

  test('a raise, or dropping a cap, waits for the owner and names the number', () => {
    expect(raisesOf('project', settings, { set: { 'run.minutes': 45 }, unset: [] })).toEqual([
      'run.minutes goes up from 30 to 45',
    ]);
    expect(raisesOf('project', { ...settings, usdPerDay: 10 }, { set: {}, unset: ['usdPerDay'] })).toEqual([
      'usdPerDay was dropped',
    ]);
    expect(raisesOf('machine', { ...DEFAULT_MACHINE_LOOP_CEILING }, { set: { queueMax: 80 }, unset: [] })).toEqual([
      'queueMax goes up from 50 to 80',
    ]);
  });

  test('a section that was missing is made', () => {
    expect(
      raisesOf('project', { ...settings, perLoop: undefined }, { set: { 'perLoop.maxRuns': 3 }, unset: [] }),
    ).toEqual([]);
    expect(raisesOf('project', { ...settings, run: undefined }, { set: { 'run.minutes': 10 }, unset: [] })).toEqual([]);
  });
});
