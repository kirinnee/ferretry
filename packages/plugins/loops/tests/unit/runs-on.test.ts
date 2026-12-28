import { describe, expect, test } from 'bun:test';
import { buildRunsOn, reportRunsOn } from '../../daemon/lib/rounds/runs-on.ts';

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

describe('the job that tells the Board every 15 seconds', () => {
  const rigJob = (active: () => Promise<readonly unknown[]>) => {
    const jobs: { id: string; schedule: unknown; run: () => Promise<void> }[] = [];
    const warned: string[] = [];
    const told: (readonly string[])[] = [];
    buildRunsOn({
      kernel: {
        jobs: { add: (job: never) => void jobs.push(job) },
        log: { warn: (what: string) => void warned.push(what) },
      } as never,
      runs: { active } as never,
      board: () => ({ work: { roundsRunning: async (tasks: readonly string[]) => void told.push(tasks) } }) as never,
    });
    return { jobs, warned, told };
  };

  test('adds ONE job that reads the runs and hands the Board the set', async () => {
    const { jobs, told } = rigJob(async () => [run('F1')]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toBe('loops-runs-on');
    await jobs[0]?.run();
    expect(told).toEqual([['F1']]);
  });

  test('says through the kernel log when the runs cannot be read, and tells the Board nothing', async () => {
    const { jobs, warned, told } = rigJob(async () => {
      throw new Error('disk full');
    });
    await jobs[0]?.run();
    expect(told).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('loops: ');
  });
});
