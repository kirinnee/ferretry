import { describe, expect, test } from 'bun:test';
import { deriveUnits, type UnitTask } from '../../../daemon/lib/work/units.ts';

/**
 * Work units (W2 fix 1, perf tier): the units rule on an ordinary busy board. A project with 64 live tasks that each claim 32
 * files of their own (every one a unit of its own) took 1.3 s with the all-pairs scan and froze the daemon's event loop on the
 * units read. Claims are normalised once and indexed by path segment, so the same board is a few milliseconds; the bound leaves
 * more than ten times that.
 */
const board = (tasks: number, files: number): readonly UnitTask[] =>
  Array.from({ length: tasks }, (_, at) => ({
    id: `F${String(at + 1)}`,
    project: 'unfiled' as const,
    stage: 'work' as const,
    files: Array.from({ length: files }, (_, file) => `packages/component-${String(at)}/file-${String(file)}.ts`),
    waitsOn: [],
  }));

describe('deriveUnits on a busy board', () => {
  test('64 tasks of 32 disjoint files each are 64 units, well inside 50 ms', () => {
    const tasks = board(64, 32);
    const started = performance.now();
    const units = deriveUnits(tasks);
    const took = performance.now() - started;
    expect(units).toHaveLength(64);
    expect(took).toBeLessThan(50);
  });

  test('a folder claim over all of them joins them into one unit, still inside the bound', () => {
    const tasks = [
      ...board(64, 32),
      { id: 'F100', project: 'unfiled' as const, stage: 'work' as const, files: ['packages'], waitsOn: [] },
    ];
    const started = performance.now();
    const units = deriveUnits(tasks);
    const took = performance.now() - started;
    expect(units).toHaveLength(1);
    expect(took).toBeLessThan(50);
  });
});
