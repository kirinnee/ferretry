import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { JobRunner } from '../../../../../core/kernel/host/jobs.ts';
import { fixedClock } from '../../../../../core/kernel/testing/clock.ts';
import {
  COMMAND_COSTS_CATCH_UP_MS,
  COMMAND_COSTS_EVERY_MS,
  COMMAND_COSTS_JOB,
  commandCostJob,
} from '../../../daemon/jobs/command-costs.ts';

const silentLog = { debug() {}, info() {}, warn() {}, error() {}, child: () => silentLog };
const flush = async (): Promise<void> => {
  for (let round = 0; round < 20; round += 1) await new Promise(resolve => setImmediate(resolve));
};

/** The job on the kernel's REAL runner and a clock the test drives; every pass finds `due` sessions still waiting. */
function wired(due: number) {
  const clock = fixedClock();
  const runner = new JobRunner(clock, silentLog, () => true, { backgroundDelayMs: 0 });
  const passes: { idle: boolean }[] = [];
  const port = runner.portFor('usage');
  commandCostJob(
    { clock, jobs: port },
    {
      pass: async options => {
        passes.push(options);
        return { counted: 0, cut: 0, unread: 0, gaveWay: false, due };
      },
    },
    () => true,
  );
  runner.start();
  return { clock, runner, port, passes };
}

/** How many passes ran in each minute of the next `minutes`. */
async function perMinute(world: ReturnType<typeof wired>, minutes: number): Promise<number[]> {
  const counts: number[] = [];
  for (let minute = 0; minute < minutes; minute += 1) {
    const before = world.passes.length;
    for (let second = 0; second < 60; second += 5) {
      await world.clock.advance(5_000);
      await flush();
    }
    counts.push(world.passes.length - before);
  }
  return counts;
}

describe('the commands filler as a daemon job', () => {
  test('is housekeeping that reads transcripts, so it runs in the worker lane', () => {
    const added: { id: string; lane?: string; schedule: unknown }[] = [];
    commandCostJob(
      { clock: { after: () => undefined }, jobs: { add: job => added.push(job), kick: () => undefined } },
      { pass: async () => ({ counted: 0, cut: 0, unread: 0, gaveWay: false, due: 0 }) },
      () => false,
    );

    expect(added).toMatchObject([{ id: COMMAND_COSTS_JOB, lane: 'worker' }]);
    expect(added[0]?.schedule).toEqual({ every: milliseconds(COMMAND_COSTS_EVERY_MS) });
  });

  test('tells the pass whether the index is idle', async () => {
    const world = wired(0);
    await world.clock.advance(1_000);
    await flush();
    world.port.kick(COMMAND_COSTS_JOB);
    await flush();
    expect(world.passes.every(pass => pass.idle)).toBe(true);
    expect(world.passes.length).toBeGreaterThan(0);
    await world.runner.stop();
  });

  test('with sessions always due, runs one pass per catch-up wait however long it goes on: the count per minute stays flat for an hour', async () => {
    const world = wired(5);
    world.port.kick(COMMAND_COSTS_JOB);
    await flush();

    const counts = await perMinute(world, 60);

    const perWait = Math.ceil(60_000 / COMMAND_COSTS_CATCH_UP_MS);
    expect(Math.max(...counts)).toBeLessThanOrEqual(perWait + 1);
    expect(Math.max(...counts.slice(-30))).toBeLessThanOrEqual(Math.max(...counts.slice(0, 5)));
    await world.runner.stop();
  });

  test('with nothing due, asks for no further pass beyond its own schedule', async () => {
    const world = wired(0);
    world.port.kick(COMMAND_COSTS_JOB);
    await flush();

    const counts = await perMinute(world, 10);

    expect(counts.reduce((total, count) => total + count, 0)).toBeLessThanOrEqual(12);
    await world.runner.stop();
  });
});
