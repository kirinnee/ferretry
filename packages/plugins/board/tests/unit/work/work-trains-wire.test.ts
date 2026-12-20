import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_TRAIN_CAP,
  type WorkTrain,
  type WorkTrainHeldPr,
  WorkTrainHeldPrSchema,
  WorkTrainSchema,
  WorkTrainsReportSchema,
  workPrKeyOf,
  workTrainIdOf,
} from '../../../contract/work-trains.ts';

const project = '11111111-1111-4111-8111-111111111111';
const url = 'https://github.com/o/r/pull/1';

const train: WorkTrain = {
  id: 'train-1',
  prs: [
    { pr: 'o/r#1', url, project, tasks: ['F1', 'F2'], passed: [] },
    {
      pr: 'o/r#3',
      url: 'https://github.com/o/r/pull/3',
      project,
      tasks: ['F3'],
      passed: [{ train: 1, because: { kind: 'clash', with: 'o/r#1', path: 'a.ts' } }],
    },
  ],
  tasks: ['F1', 'F2', 'F3'],
  files: ['a.ts'],
};

describe('the work trains wire shape', () => {
  test('a train and a report of trains parse', () => {
    expect(WorkTrainSchema.parse(train)).toEqual(train);
    const held: WorkTrainHeldPr = {
      pr: 'o/r#9',
      url,
      project,
      tasks: ['F9'],
      why: { kind: 'building', tasks: ['F9'] },
    };
    const report = {
      at: '2026-12-20T10:00:00.000Z',
      cap: DEFAULT_TRAIN_CAP,
      unreadable: [],
      trains: [train],
      held: [held],
    };
    expect(WorkTrainsReportSchema.parse(report)).toEqual(report);
  });

  test('says why a PR passed a train: the gate still held it, a clash or a full train', () => {
    const because = [
      { kind: 'waits', waits: [{ task: 'F1', on: 'F2', until: 'shipped' }], repoWaits: [{ task: 'F1', first: url }] },
      { kind: 'clash', with: 'o/r#1', path: 'a' },
      { kind: 'full', used: 12, cap: 12 },
    ];
    for (const one of because) {
      const pr = { pr: 'o/r#2', url, project, tasks: ['F2'], passed: [{ train: 1, because: one }] };
      expect(WorkTrainSchema.safeParse({ ...train, prs: [pr] }).success).toBe(true);
    }
    const bad = { pr: 'o/r#2', url, project, tasks: ['F2'], passed: [{ train: 0, because: because[1] }] };
    expect(WorkTrainSchema.safeParse({ ...train, prs: [bad] }).success).toBe(false);
  });

  test("says why a PR is held: not ready, the gate's own waits, or its unit over the cap", () => {
    const whys = [
      { kind: 'building', tasks: ['F1'] },
      { kind: 'waits', waits: [{ task: 'F1', on: 'F2', until: 'release-after' }], repoWaits: [] },
      { kind: 'oversize', size: 13, cap: 12 },
    ];
    for (const why of whys) {
      expect(WorkTrainHeldPrSchema.safeParse({ pr: 'o/r#1', url, project, tasks: ['F1'], why }).success).toBe(true);
    }
    const unknown = { pr: 'o/r#1', url, project, tasks: ['F1'], why: { kind: 'later' } };
    expect(WorkTrainHeldPrSchema.safeParse(unknown).success).toBe(false);
  });

  test('refuses a train with no PR, an id that is not a train id, a PR key that is not one, and a key it does not know', () => {
    expect(WorkTrainSchema.safeParse({ ...train, prs: [] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, id: 'merge-F1' }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, prs: [{ ...train.prs[0], pr: 'nope' }] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, tasks: ['nope'] }).success).toBe(false);
    expect(WorkTrainSchema.safeParse({ ...train, extra: 1 }).success).toBe(false);
  });

  test('names a train for its place in the order and a PR for its repository (lower case) and number', () => {
    expect(workTrainIdOf(3)).toBe('train-3');
    expect(() => workTrainIdOf(0)).toThrow();
    expect(workPrKeyOf({ repo: 'O/R', number: 12 })).toBe('o/r#12');
    expect(() => workPrKeyOf({ repo: 'nope', number: 12 })).toThrow();
  });
});
