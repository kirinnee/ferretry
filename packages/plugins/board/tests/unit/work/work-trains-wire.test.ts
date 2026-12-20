import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_TRAIN_CAP,
  type WorkTrain,
  type WorkTrainHeldUnit,
  WorkTrainHeldUnitSchema,
  WorkTrainSchema,
  WorkTrainsReportSchema,
  workTrainIdOf,
} from '../../../contract/work-trains.ts';

const train: WorkTrain = {
  id: 'train-1',
  units: [
    { unit: 'unit-F1', project: '11111111-1111-4111-8111-111111111111', tasks: ['F1', 'F2'], passed: [] },
    {
      unit: 'unit-F3',
      project: '11111111-1111-4111-8111-111111111111',
      tasks: ['F3'],
      passed: [{ train: 1, because: { kind: 'clash', with: 'unit-F1', path: 'a.ts' } }],
    },
  ],
  tasks: ['F1', 'F2', 'F3'],
  files: ['a.ts'],
};

describe('the work trains wire shape', () => {
  test('a train and a report of trains parse', () => {
    expect(WorkTrainSchema.parse(train)).toEqual(train);
    const held: WorkTrainHeldUnit = {
      unit: 'unit-F9',
      project: '11111111-1111-4111-8111-111111111111',
      tasks: ['F9'],
      why: { kind: 'building', tasks: ['F9'] },
    };
    const report = { at: '2026-12-20T10:00:00.000Z', cap: DEFAULT_TRAIN_CAP, trains: [train], held: [held] };
    expect(WorkTrainsReportSchema.parse(report)).toEqual(report);
  });

  test('says why a unit passed a train: it waits, is stacked, clashes or the train is full', () => {
    const because = [
      { kind: 'waits', on: 'unit-F1' },
      { kind: 'stacked', on: 'unit-F1' },
      { kind: 'clash', with: 'unit-F1', path: 'a' },
      { kind: 'full', used: 12, cap: 12 },
    ];
    for (const one of because) {
      const unit = {
        unit: 'unit-F2',
        project: '11111111-1111-4111-8111-111111111111',
        tasks: ['F2'],
        passed: [{ train: 1, because: one }],
      };
      expect(WorkTrainSchema.safeParse({ ...train, units: [unit] }).success).toBe(true);
    }
    const bad = {
      unit: 'unit-F2',
      project: '11111111-1111-4111-8111-111111111111',
      tasks: ['F2'],
      passed: [{ train: 0, because: because[0] }],
    };
    expect(WorkTrainSchema.safeParse({ ...train, units: [bad] }).success).toBe(false);
  });

  test('says why a unit is held: not built, an open wait, behind a held unit or a cycle', () => {
    const whys = [
      { kind: 'building', tasks: ['F1'] },
      { kind: 'open-wait', task: 'F1', on: 'F2' },
      { kind: 'behind', on: 'unit-F2' },
      { kind: 'cycle', tasks: ['F1', 'F2'] },
    ];
    for (const why of whys) {
      expect(
        WorkTrainHeldUnitSchema.safeParse({
          unit: 'unit-F1',
          project: '11111111-1111-4111-8111-111111111111',
          tasks: ['F1'],
          why,
        }).success,
      ).toBe(true);
    }
    expect(
      WorkTrainHeldUnitSchema.safeParse({
        unit: 'unit-F1',
        project: '11111111-1111-4111-8111-111111111111',
        tasks: ['F1'],
        why: { kind: 'later' },
      }).success,
    ).toBe(false);
  });

  test('refuses a train with no unit, an id that is not a train id, a task id that is not one, and a key it does not know', () => {
    expect(WorkTrainSchema.safeParse({ ...train, units: [] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, id: 'unit-F1' }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, tasks: ['nope'] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, extra: 1 }).success).toBe(false);
  });

  test('names a train for its place in the order', () => {
    expect(workTrainIdOf(3)).toBe('train-3');
    expect(() => workTrainIdOf(0)).toThrow();
  });
});
