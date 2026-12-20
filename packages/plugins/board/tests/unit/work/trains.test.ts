import { describe, expect, test } from 'bun:test';
import type { WorkMergeId } from '../../../contract/work-trains.ts';
import { composeTrains, type TrainGroup } from '../../../daemon/lib/work/trains.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const group = (n: number, over: Partial<TrainGroup> = {}): TrainGroup => ({
  id: `merge-F${n}` as WorkMergeId,
  project: PROJECT,
  tasks: [`F${n}`],
  prs: [`https://github.com/o/r/pull/${String(n)}`],
  files: [`src/f${n}.ts`],
  building: [],
  openWaits: [],
  waits: [],
  ...over,
});
const waits = (n: number, stack = false) => ({ on: `merge-F${n}` as WorkMergeId, stack });
const ids = (plan: ReturnType<typeof composeTrains>) => plan.trains.map(train => train.groups.map(each => each.group));

describe('composeTrains', () => {
  test('puts disjoint ready groups on one train, in group order whatever order they are handed over', () => {
    const plan = composeTrains([group(20), group(3), group(100)], 12);
    expect(ids(plan)).toEqual([['merge-F3', 'merge-F20', 'merge-F100']]);
    expect(plan.trains[0]?.id).toBe('train-1');
    expect(plan.trains[0]?.tasks).toEqual(['F3', 'F20', 'F100']);
    expect(plan.trains[0]?.prs).toHaveLength(3);
    expect(plan.trains[0]?.files).toEqual(['src/f100.ts', 'src/f20.ts', 'src/f3.ts']);
    expect(plan.held).toEqual([]);
  });

  test('says nothing at all when there are no groups', () => {
    expect(composeTrains([], 12)).toEqual({ trains: [], held: [] });
  });

  test('a group that waits rides a LATER train than the group it waits for, however the ids run', () => {
    const plan = composeTrains([group(1, { waits: [waits(2)] }), group(2), group(3, { waits: [waits(1)] })], 12);
    expect(ids(plan)).toEqual([['merge-F2'], ['merge-F1'], ['merge-F3']]);
    expect(plan.trains[1]?.groups[0]?.passed).toEqual([{ train: 1, because: { kind: 'waits', on: 'merge-F2' } }]);
    expect(plan.trains[2]?.groups[0]?.passed.map(passed => passed.train)).toEqual([1, 2]);
  });

  test('two groups that claim one file never share a train: the later goes to the next train without a clash', () => {
    const plan = composeTrains([group(1, { files: ['docs'] }), group(2, { files: ['docs/a.md'] }), group(3)], 12);
    expect(ids(plan)).toEqual([['merge-F1', 'merge-F3'], ['merge-F2']]);
    expect(plan.trains[1]?.groups[0]?.passed).toEqual([
      { train: 1, because: { kind: 'clash', with: 'merge-F1', path: 'docs/a.md' } },
    ]);
  });

  test('a clash does not stop a group from riding an even later train than the one it was split to', () => {
    const plan = composeTrains([group(1), group(2, { files: ['src/f1.ts'] }), group(3, { files: ['src/f1.ts'] })], 12);
    expect(ids(plan)).toEqual([['merge-F1'], ['merge-F2'], ['merge-F3']]);
  });

  test('groups of two projects claim files of different repositories, so one file name never splits them', () => {
    const other = { ...group(2, { files: ['src/f1.ts'] }), project: OTHER };
    expect(ids(composeTrains([group(1), other], 12))).toEqual([['merge-F1', 'merge-F2']]);
    expect(ids(composeTrains([group(1), { ...other, project: PROJECT }], 12))).toEqual([['merge-F1'], ['merge-F2']]);
  });

  test('a stacked group rides WITH its base, the base first, or after it; never before', () => {
    const same = composeTrains([group(1, { waits: [waits(2, true)] }), group(2)], 12);
    expect(ids(same)).toEqual([['merge-F2', 'merge-F1']]);
    expect(same.trains[0]?.tasks).toEqual(['F2', 'F1']);
    const after = composeTrains([group(1, { waits: [waits(2, true)], files: ['src/f2.ts'] }), group(2)], 12);
    expect(ids(after)).toEqual([['merge-F2'], ['merge-F1']]);
    expect(after.trains[1]?.groups[0]?.passed).toEqual([
      { train: 1, because: { kind: 'clash', with: 'merge-F2', path: 'src/f2.ts' } },
    ]);
  });

  test('a stack whose base rides a later train waits for it, and says it is stacked', () => {
    const plan = composeTrains([group(1, { waits: [waits(3, true)] }), group(3, { waits: [waits(4)] }), group(4)], 12);
    expect(ids(plan)).toEqual([['merge-F4'], ['merge-F3', 'merge-F1']]);
    expect(plan.trains[1]?.groups[1]?.passed).toEqual([{ train: 1, because: { kind: 'stacked', on: 'merge-F3' } }]);
  });

  test('counts the cap in pull requests: a group of many tasks on one PR is one slot, and a train that is full starts the next', () => {
    const many = group(1, { tasks: ['F1', 'F1b', 'F1c', 'F1d'], prs: ['https://github.com/o/r/pull/1'] });
    expect(ids(composeTrains([many, group(2), group(3)], 2))).toEqual([['merge-F1', 'merge-F2'], ['merge-F3']]);
    const full = composeTrains([group(1), group(2), group(3)], 2);
    expect(full.trains[1]?.groups[0]?.passed).toEqual([{ train: 1, because: { kind: 'full', used: 2, cap: 2 } }]);
    expect(composeTrains([group(1, { prs: [] }), group(2, { prs: [] })], 1).trains).toHaveLength(2);
  });

  test('holds a group, whole, that carries more pull requests than the cap, or sits in a work unit that does', () => {
    const big = group(1, { prs: ['a', 'b', 'c'] });
    const inBigUnit = group(2, { unitPrs: 13 });
    const plan = composeTrains([big, inBigUnit, group(3)], 2);
    expect(ids(plan)).toEqual([['merge-F3']]);
    expect(plan.held.map(held => held.why)).toEqual([
      { kind: 'oversize', size: 3, cap: 2 },
      { kind: 'oversize', size: 13, cap: 2 },
    ]);
  });

  test('holds a group that is not ready, saying which tasks, and every group that waits for it', () => {
    const plan = composeTrains(
      [
        group(1, { building: ['F1'] }),
        group(2, { waits: [waits(1)] }),
        group(3, { waits: [waits(2, true)] }),
        group(4),
      ],
      12,
    );
    expect(ids(plan)).toEqual([['merge-F4']]);
    expect(plan.held).toEqual([
      {
        group: 'merge-F1',
        project: PROJECT,
        tasks: ['F1'],
        prs: ['https://github.com/o/r/pull/1'],
        why: { kind: 'building', tasks: ['F1'] },
      },
      {
        group: 'merge-F2',
        project: PROJECT,
        tasks: ['F2'],
        prs: ['https://github.com/o/r/pull/2'],
        why: { kind: 'behind', on: 'merge-F1' },
      },
      {
        group: 'merge-F3',
        project: PROJECT,
        tasks: ['F3'],
        prs: ['https://github.com/o/r/pull/3'],
        why: { kind: 'behind', on: 'merge-F2' },
      },
    ]);
  });

  test('holds a group with an open wait that merging cannot free', () => {
    const plan = composeTrains([group(1, { openWaits: [{ task: 'F1', on: 'F9' }] })], 12);
    expect(plan.trains).toEqual([]);
    expect(plan.held.map(held => held.why)).toEqual([{ kind: 'open-wait', task: 'F1', on: 'F9' }]);
  });

  test('names only the groups ON a circle of waits, and holds the ones behind it as behind', () => {
    const plan = composeTrains(
      [
        group(1, { waits: [waits(2)] }),
        group(2, { waits: [waits(1)] }),
        group(3, { waits: [waits(1)] }),
        group(4, { waits: [waits(99)] }),
        group(5),
      ],
      12,
    );
    expect(ids(plan)).toEqual([['merge-F5']]);
    expect(plan.held.map(held => held.why)).toEqual([
      { kind: 'cycle', tasks: ['F1', 'F2'] },
      { kind: 'cycle', tasks: ['F1', 'F2'] },
      { kind: 'behind', on: 'merge-F1' },
      { kind: 'behind', on: 'merge-F99' },
    ]);
  });

  test('answers the same for any order of the groups it is handed', () => {
    const groups = [group(1, { waits: [waits(2)] }), group(2, { files: ['x'] }), group(3, { files: ['x'] }), group(4)];
    expect(composeTrains([...groups].reverse(), 12)).toEqual(composeTrains(groups, 12));
  });

  test('two groups whose first tasks have one number are ordered by the kind letter', () => {
    const a = { ...group(5), id: 'merge-F5' as WorkMergeId };
    const b = { ...group(5), id: 'merge-B5' as WorkMergeId, files: ['src/other.ts'] };
    expect(ids(composeTrains([a, b], 12))).toEqual([['merge-B5', 'merge-F5']]);
    expect(ids(composeTrains([b, a], 12))).toEqual([['merge-B5', 'merge-F5']]);
  });
});
