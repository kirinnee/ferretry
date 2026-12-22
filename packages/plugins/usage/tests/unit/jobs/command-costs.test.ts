import { describe, expect, test } from 'bun:test';
import type { JobSpec } from '@ferretry/kernel/contract';
import {
  COMMAND_COSTS_CATCH_UP_MS,
  COMMAND_COSTS_EVERY_MS,
  COMMAND_COSTS_JOB,
  commandCostJob,
} from '../../../daemon/jobs/command-costs.ts';

function wired(summary: { due: number }, idle: boolean) {
  const jobs: JobSpec[] = [];
  const kicked: string[] = [];
  const after: number[] = [];
  const asked: { idle: boolean }[] = [];
  commandCostJob(
    {
      clock: {
        after: (delay, fire) => {
          after.push(Number(delay));
          fire();
        },
      },
      jobs: { add: job => jobs.push(job), kick: id => kicked.push(id) },
    },
    {
      pass: async options => {
        asked.push(options);
        return { counted: 0, cut: 0, unread: 0, gaveWay: false, ...summary };
      },
    },
    () => idle,
  );
  return { job: jobs[0]!, kicked, after, asked };
}

describe('the commands filler as a daemon job', () => {
  test('runs every minute, and tells the pass whether the index is idle', async () => {
    const { job, asked } = wired({ due: 0 }, true);

    await job.run({} as never);

    expect(job).toMatchObject({ id: COMMAND_COSTS_JOB, schedule: { every: COMMAND_COSTS_EVERY_MS } });
    expect(asked).toEqual([{ idle: true }]);
  });

  test('asks for the next pass soon while sessions are still due, and for nothing when none is', async () => {
    const more = wired({ due: 2 }, false);
    const none = wired({ due: 0 }, false);

    await more.job.run({} as never);
    await none.job.run({} as never);

    expect([more.after, more.kicked]).toEqual([[COMMAND_COSTS_CATCH_UP_MS], [COMMAND_COSTS_JOB]]);
    expect([none.after, none.kicked]).toEqual([[], []]);
  });
});
