import { describe, expect, test } from 'bun:test';
import { reportRunsOn } from '../../daemon/lib/rounds/runs-on.ts';

const run = (task: string) => ({ task }) as never;

describe('telling the Board which tasks have a round run now', () => {
  const rig = (
    active: () => Promise<readonly unknown[]>,
    work: { roundsRunning: (tasks: readonly string[]) => Promise<void> } | undefined,
  ) => {
    const warned: string[] = [];
    return {
      warned,
      report: async () =>
        await reportRunsOn({
          runs: { active } as never,
          board: () => ({ work }) as never,
          warn: what => warned.push(what),
        }),
    };
  };

  test('hands the Board exactly the tasks of the runs that are active: a run stopped by a money limit, a trip or a pass is not among them', async () => {
    const told: (readonly string[])[] = [];
    const { report } = rig(async () => [run('F1'), run('F7')], { roundsRunning: async tasks => void told.push(tasks) });
    await report();
    expect(told).toEqual([['F1', 'F7']]);
  });

  test('says an empty set when no run is active, so every task goes back to Ready', async () => {
    const told: (readonly string[])[] = [];
    const { report } = rig(async () => [], { roundsRunning: async tasks => void told.push(tasks) });
    await report();
    expect(told).toEqual([[]]);
  });

  test('says NOTHING when the runs cannot be read: an empty set would put every task back', async () => {
    const told: (readonly string[])[] = [];
    const { report, warned } = rig(
      async () => {
        throw new Error('disk full');
      },
      { roundsRunning: async tasks => void told.push(tasks) },
    );
    await report();
    expect(told).toEqual([]);
    expect(warned).toHaveLength(1);
  });

  test('never throws: a Board that is off, or one that refuses, is tried again next time', async () => {
    await rig(async () => [run('F1')], undefined).report();
    const { report, warned } = rig(async () => [run('F1')], {
      roundsRunning: async () => {
        throw new Error('the Board is not running');
      },
    });
    await report();
    expect(warned).toHaveLength(1);
  });
});
