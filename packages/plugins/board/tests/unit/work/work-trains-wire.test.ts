import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_TRAIN_CAP,
  type WorkTrain,
  type WorkTrainHeldGroup,
  WorkTrainHeldGroupSchema,
  WorkTrainSchema,
  WorkTrainsReportSchema,
  workMergeIdOf,
  workTrainIdOf,
} from '../../../contract/work-trains.ts';

const project = '11111111-1111-4111-8111-111111111111';
const pr = 'https://github.com/o/r/pull/1';

const train: WorkTrain = {
  id: 'train-1',
  groups: [
    { group: 'merge-F1', project, tasks: ['F1', 'F2'], prs: [pr], passed: [] },
    {
      group: 'merge-F3',
      project,
      tasks: ['F3'],
      prs: [],
      passed: [{ train: 1, because: { kind: 'clash', with: 'merge-F1', path: 'a.ts' } }],
    },
  ],
  tasks: ['F1', 'F2', 'F3'],
  prs: [pr],
  files: ['a.ts'],
};

describe('the work trains wire shape', () => {
  test('a train and a report of trains parse', () => {
    expect(WorkTrainSchema.parse(train)).toEqual(train);
    const held: WorkTrainHeldGroup = {
      group: 'merge-F9',
      project,
      tasks: ['F9'],
      prs: [pr],
      why: { kind: 'building', tasks: ['F9'] },
    };
    const report = { at: '2026-12-20T10:00:00.000Z', cap: DEFAULT_TRAIN_CAP, trains: [train], held: [held] };
    expect(WorkTrainsReportSchema.parse(report)).toEqual(report);
  });

  test('says why a group passed a train: it waits, is stacked, clashes or the train is full', () => {
    const because = [
      { kind: 'waits', on: 'merge-F1' },
      { kind: 'stacked', on: 'merge-F1' },
      { kind: 'clash', with: 'merge-F1', path: 'a' },
      { kind: 'full', used: 12, cap: 12 },
    ];
    for (const one of because) {
      const group = { group: 'merge-F2', project, tasks: ['F2'], prs: [], passed: [{ train: 1, because: one }] };
      expect(WorkTrainSchema.safeParse({ ...train, groups: [group] }).success).toBe(true);
    }
    const bad = { group: 'merge-F2', project, tasks: ['F2'], prs: [], passed: [{ train: 0, because: because[0] }] };
    expect(WorkTrainSchema.safeParse({ ...train, groups: [bad] }).success).toBe(false);
  });

  test('says why a group is held: not ready, an open wait, behind a held group, a cycle or over the cap', () => {
    const whys = [
      { kind: 'building', tasks: ['F1'] },
      { kind: 'open-wait', task: 'F1', on: 'F2' },
      { kind: 'behind', on: 'merge-F2' },
      { kind: 'cycle', tasks: ['F1', 'F2'] },
      { kind: 'oversize', size: 13, cap: 12 },
    ];
    for (const why of whys) {
      expect(
        WorkTrainHeldGroupSchema.safeParse({ group: 'merge-F1', project, tasks: ['F1'], prs: [], why }).success,
      ).toBe(true);
    }
    const unknown = { group: 'merge-F1', project, tasks: ['F1'], prs: [], why: { kind: 'later' } };
    expect(WorkTrainHeldGroupSchema.safeParse(unknown).success).toBe(false);
  });

  test('refuses a train with no group, an id that is not a train id, a task id that is not one, and a key it does not know', () => {
    expect(WorkTrainSchema.safeParse({ ...train, groups: [] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, id: 'merge-F1' }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, tasks: ['nope'] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, extra: 1 }).success).toBe(false);
  });

  test('names a train for its place in the order and a group for its first task', () => {
    expect(workTrainIdOf(3)).toBe('train-3');
    expect(() => workTrainIdOf(0)).toThrow();
    expect(workMergeIdOf('F12')).toBe('merge-F12');
    expect(() => workMergeIdOf('nope')).toThrow();
  });
});
