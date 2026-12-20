import { describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { deriveUnits, type UnitTask } from '../../../daemon/lib/work/units.ts';

/**
 * Work units (W2 fix 1, perf tier): the units rule on an ordinary busy board. A project with 64 live tasks that each claim 32
 * files of their own (every one a unit of its own) took 1.3 s with the all-pairs scan and froze the daemon's event loop on the
 * units read. Claims are normalised once and indexed by path segment, so the same board is a few milliseconds; the bound leaves
 * more than ten times that. Each shape is read P90_CALLS times and judged by its p90 (the shared rule, never one raw sample).
 */
const BOUND_MS = 50;

const task = (at: number, files: readonly string[]): UnitTask => ({
  id: `F${String(at + 1)}`,
  project: 'unfiled',
  stage: 'work',
  files,
  waitsOn: [],
});
const board = (tasks: number, files: number): readonly UnitTask[] =>
  Array.from({ length: tasks }, (_, at) =>
    task(
      at,
      Array.from({ length: files }, (_, file) => `packages/component-${String(at)}/file-${String(file)}.ts`),
    ),
  );

describe('deriveUnits on a busy board', () => {
  test('64 tasks of 32 disjoint files each are 64 units, well inside the bound', () => {
    const tasks = board(64, 32);
    const { durations, last } = timeCallsSync(() => deriveUnits(tasks), P90_CALLS);
    console.info(describeCalls(durations, BOUND_MS));
    expect(last).toHaveLength(64);
    expect(callProblems(durations, BOUND_MS)).toEqual([]);
  });

  test('a folder claim over all of them joins them into one unit, still inside the bound', () => {
    const tasks = [...board(64, 32), task(99, ['packages'])];
    const { durations, last } = timeCallsSync(() => deriveUnits(tasks), P90_CALLS);
    console.info(describeCalls(durations, BOUND_MS));
    expect(last).toHaveLength(1);
    expect(callProblems(durations, BOUND_MS)).toEqual([]);
  });
});

describe('deriveUnits on a very large coupled unit', () => {
  test('a folder claimant over 2,048 tasks of one distinct file each is one unit, still inside the bound', () => {
    const tasks = [
      ...Array.from({ length: 2048 }, (_, at) => task(at, [`packages/component-${String(at)}.ts`])),
      task(4000, ['packages']),
    ];
    const { durations, last } = timeCallsSync(() => deriveUnits(tasks), P90_CALLS);
    console.info(describeCalls(durations, BOUND_MS));
    expect(last).toHaveLength(1);
    expect(callProblems(durations, BOUND_MS)).toEqual([]);
  });
});
