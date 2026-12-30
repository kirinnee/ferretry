import { describe, test } from 'bun:test';
import should from 'should';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  DEFAULT_RUN_MINUTES,
  MachineLoopCeilingSchema,
  ProjectLoopSettingsSchema,
} from '../../../contract/index.ts';

describe('machine loop ceiling (config/loops.yaml)', () => {
  test('an empty file is the study defaults, and money has no limit', () => {
    should(MachineLoopCeilingSchema.parse({})).eql(DEFAULT_MACHINE_LOOP_CEILING);
    should(DEFAULT_MACHINE_LOOP_CEILING).eql({
      runsPerDay: 150,
      concurrentRuns: 8,
      startsPerMinute: 2,
      queueMax: 50,
    });
  });

  test('a value is read; an unknown key, the old per-loop block or a non-positive number is refused', () => {
    should(MachineLoopCeilingSchema.parse({ concurrentRuns: 6 }).concurrentRuns).equal(6);
    should(MachineLoopCeilingSchema.safeParse({ concurrentRuns: 0 }).success).equal(false);
    should(MachineLoopCeilingSchema.safeParse({ usdPerDay: 0 }).success).equal(false);
    should(MachineLoopCeilingSchema.safeParse({ usdPerDay: 1_000_001 }).success).equal(false);
    should(MachineLoopCeilingSchema.safeParse({ nope: 1 }).success).equal(false);
    should(MachineLoopCeilingSchema.safeParse({ perLoop: { usdPerDay: 5 } }).success).equal(false);
  });
});

describe('project loop settings (config/loop-projects/<project>.yaml)', () => {
  test('an empty file is what a new project starts with', () => {
    should(ProjectLoopSettingsSchema.parse({})).eql(DEFAULT_PROJECT_LOOP_SETTINGS);
    should(DEFAULT_PROJECT_LOOP_SETTINGS).eql({
      run: {},
      perLoop: { runsPerDay: 8, maxRuns: 5, concurrent: 1 },
      concurrentRuns: 4,
      haltAfter: 2,
      selfHalt: 3,
    });
    // Money has no limit until a person sets one, and the whole-project runs have only the machine ceiling.
    should(DEFAULT_PROJECT_LOOP_SETTINGS.usdPerDay).equal(undefined);
    should(DEFAULT_PROJECT_LOOP_SETTINGS.runsPerDay).equal(undefined);
    // `run.minutes` is absent too: a file that does not name it bounds no round role (a repeating loop reads 30: `DEFAULT_RUN_MINUTES`).
    should(DEFAULT_PROJECT_LOOP_SETTINGS.run.minutes).equal(undefined);
    should(DEFAULT_RUN_MINUTES).equal(30);
  });

  test('a partial file keeps the other defaults', () => {
    const parsed = ProjectLoopSettingsSchema.parse({ run: { minutes: 15 }, usdPerDay: 12 });
    should(parsed.run).eql({ minutes: 15 });
    should(parsed.usdPerDay).equal(12);
    should(parsed.haltAfter).equal(2);
  });

  test('every number is bounded and an unknown key is refused', () => {
    for (const bad of [
      { run: { minutes: 0 } },
      { run: { minutes: 24 * 60 + 1 } },
      { run: { usd: 0 } },
      { perLoop: { maxRuns: 0 } },
      { perLoop: { concurrent: 65 } },
      { concurrentRuns: 0 },
      { haltAfter: 0 },
      { selfHalt: -1 },
      { usdPerDay: 0 },
      { runsPerDay: 0 },
      { nope: 1 },
      { run: { nope: 1 } },
      { perLoop: { nope: 1 } },
    ])
      should(ProjectLoopSettingsSchema.safeParse(bad).success).equal(false);
  });
});
