import { describe, expect, test } from 'bun:test';
import { composeTrains, type TrainUnit } from '../../../daemon/lib/work/trains.ts';
import type { WorkUnitId } from '../../../contract/work-units.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const unit = (n: number, over: Partial<TrainUnit> = {}): TrainUnit => ({
  id: `unit-F${n}` as WorkUnitId,
  project: PROJECT,
  tasks: [`F${n}`],
  files: [`src/f${n}.ts`],
  building: [],
  cycle: [],
  openWaits: [],
  waits: [],
  ...over,
});
const waits = (n: number, stack = false) => ({ on: `unit-F${n}` as WorkUnitId, stack });
const ids = (plan: ReturnType<typeof composeTrains>) => plan.trains.map(train => train.units.map(each => each.unit));

describe('composeTrains', () => {
  test('puts disjoint ready units on one train, in unit order whatever order they are handed over', () => {
    const plan = composeTrains([unit(20), unit(3), unit(100)], 12);
    expect(ids(plan)).toEqual([['unit-F3', 'unit-F20', 'unit-F100']]);
    expect(plan.trains[0]?.id).toBe('train-1');
    expect(plan.trains[0]?.tasks).toEqual(['F3', 'F20', 'F100']);
    expect(plan.trains[0]?.files).toEqual(['src/f100.ts', 'src/f20.ts', 'src/f3.ts']);
    expect(plan.held).toEqual([]);
  });

  test('says nothing at all when there are no units', () => {
    expect(composeTrains([], 12)).toEqual({ trains: [], held: [] });
  });

  test('a unit that waits rides a LATER train than the unit it waits for, however the ids run', () => {
    const plan = composeTrains([unit(1, { waits: [waits(2)] }), unit(2), unit(3, { waits: [waits(1)] })], 12);
    expect(ids(plan)).toEqual([['unit-F2'], ['unit-F1'], ['unit-F3']]);
    expect(plan.trains[1]?.units[0]?.passed).toEqual([{ train: 1, because: { kind: 'waits', on: 'unit-F2' } }]);
    expect(plan.trains[2]?.units[0]?.passed.map(passed => passed.train)).toEqual([1, 2]);
  });

  test('two units that claim one file never share a train: the later goes to the next train without a clash', () => {
    const plan = composeTrains([unit(1, { files: ['docs'] }), unit(2, { files: ['docs/a.md'] }), unit(3)], 12);
    expect(ids(plan)).toEqual([['unit-F1', 'unit-F3'], ['unit-F2']]);
    expect(plan.trains[1]?.units[0]?.passed).toEqual([
      { train: 1, because: { kind: 'clash', with: 'unit-F1', path: 'docs/a.md' } },
    ]);
  });

  test('a clash does not stop a unit from riding an even later train than the one it was split to', () => {
    const plan = composeTrains([unit(1), unit(2, { files: ['src/f1.ts'] }), unit(3, { files: ['src/f1.ts'] })], 12);
    expect(ids(plan)).toEqual([['unit-F1'], ['unit-F2'], ['unit-F3']]);
  });

  test('units of two projects claim files of different repositories, so one file name never splits them', () => {
    const other = { ...unit(2, { files: ['src/f1.ts'] }), project: OTHER };
    expect(ids(composeTrains([unit(1), other], 12))).toEqual([['unit-F1', 'unit-F2']]);
    expect(ids(composeTrains([unit(1), { ...other, project: PROJECT }], 12))).toEqual([['unit-F1'], ['unit-F2']]);
  });

  test('a stacked unit rides WITH its base, the base first, or after it; never before', () => {
    const same = composeTrains([unit(1, { waits: [waits(2, true)] }), unit(2)], 12);
    expect(ids(same)).toEqual([['unit-F2', 'unit-F1']]);
    expect(same.trains[0]?.tasks).toEqual(['F2', 'F1']);
    const after = composeTrains([unit(1, { waits: [waits(2, true)], files: ['src/f2.ts'] }), unit(2)], 12);
    expect(ids(after)).toEqual([['unit-F2'], ['unit-F1']]);
    expect(after.trains[1]?.units[0]?.passed).toEqual([
      { train: 1, because: { kind: 'clash', with: 'unit-F2', path: 'src/f2.ts' } },
    ]);
  });

  test('a stack whose base rides a later train waits for it, and says it is stacked', () => {
    const plan = composeTrains([unit(1, { waits: [waits(3, true)] }), unit(3, { waits: [waits(4)] }), unit(4)], 12);
    expect(ids(plan)).toEqual([['unit-F4'], ['unit-F3', 'unit-F1']]);
    expect(plan.trains[1]?.units[1]?.passed).toEqual([{ train: 1, because: { kind: 'stacked', on: 'unit-F3' } }]);
  });

  test('stops at the cap in tasks and starts the next train; a unit larger than the cap rides alone', () => {
    const three = (n: number) => unit(n, { tasks: [`F${n}`, `F${n}b`, `F${n}c`] });
    const plan = composeTrains(
      [three(1), three(2), unit(3), unit(4, { tasks: ['F4', 'F4b', 'F4c', 'F4d', 'F4e'] })],
      6,
    );
    expect(ids(plan)).toEqual([
      ['unit-F1', 'unit-F2'],
      ['unit-F3', 'unit-F4'],
    ]);
    const big = composeTrains([unit(1, { tasks: ['F1', 'F1b', 'F1c'] }), unit(2)], 2);
    expect(ids(big)).toEqual([['unit-F1'], ['unit-F2']]);
    expect(big.trains[1]?.units[0]?.passed).toEqual([{ train: 1, because: { kind: 'full', used: 3, cap: 2 } }]);
  });

  test('holds a unit that is not ready, saying which tasks, and every unit that waits for it', () => {
    const plan = composeTrains(
      [unit(1, { building: ['F1'] }), unit(2, { waits: [waits(1)] }), unit(3, { waits: [waits(2, true)] }), unit(4)],
      12,
    );
    expect(ids(plan)).toEqual([['unit-F4']]);
    expect(plan.held).toEqual([
      { unit: 'unit-F1', project: PROJECT, tasks: ['F1'], why: { kind: 'building', tasks: ['F1'] } },
      { unit: 'unit-F2', project: PROJECT, tasks: ['F2'], why: { kind: 'behind', on: 'unit-F1' } },
      { unit: 'unit-F3', project: PROJECT, tasks: ['F3'], why: { kind: 'behind', on: 'unit-F2' } },
    ]);
  });

  test('holds a unit with an open wait on a task of no unit, and one whose own waits go in a circle', () => {
    const plan = composeTrains(
      [unit(1, { openWaits: [{ task: 'F1', on: 'F9' }] }), unit(2, { tasks: ['F2', 'F5'], cycle: ['F2', 'F5'] })],
      12,
    );
    expect(plan.trains).toEqual([]);
    expect(plan.held.map(held => held.why)).toEqual([
      { kind: 'open-wait', task: 'F1', on: 'F9' },
      { kind: 'cycle', tasks: ['F2', 'F5'] },
    ]);
  });

  test('holds units whose waits go in a circle between them, and a unit that waits on a unit it was not handed', () => {
    const plan = composeTrains(
      [unit(1, { waits: [waits(2)] }), unit(2, { waits: [waits(1)] }), unit(3, { waits: [waits(99)] }), unit(4)],
      12,
    );
    expect(ids(plan)).toEqual([['unit-F4']]);
    expect(plan.held.map(held => held.why)).toEqual([
      { kind: 'cycle', tasks: ['F1', 'F2'] },
      { kind: 'cycle', tasks: ['F1', 'F2'] },
      { kind: 'behind', on: 'unit-F99' },
    ]);
  });

  test('answers the same for any order of the units it is handed', () => {
    const units = [unit(1, { waits: [waits(2)] }), unit(2, { files: ['x'] }), unit(3, { files: ['x'] }), unit(4)];
    expect(composeTrains([...units].reverse(), 12)).toEqual(composeTrains(units, 12));
  });

  test('two units whose first tasks have one number are ordered by the kind letter', () => {
    const a = { ...unit(5), id: 'unit-F5' as WorkUnitId };
    const b = { ...unit(5), id: 'unit-B5' as WorkUnitId, files: ['src/other.ts'] };
    expect(ids(composeTrains([a, b], 12))).toEqual([['unit-B5', 'unit-F5']]);
    expect(ids(composeTrains([b, a], 12))).toEqual([['unit-B5', 'unit-F5']]);
  });
});
