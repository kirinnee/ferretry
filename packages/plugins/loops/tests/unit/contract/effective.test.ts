import { describe, test } from 'bun:test';
import should from 'should';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  effectiveLimits,
  LoopFileSchema,
  MachineLoopCeilingSchema,
  ProjectLoopSettingsSchema,
} from '../../../contract/index.ts';

const loopFile = (extra: Record<string, unknown> = {}) =>
  LoopFileSchema.parse({
    project: 'unfiled',
    title: 'A loop',
    goal: 'Do the thing',
    runtime: 'claude-sonnet',
    brief: 'Do it.',
    ...extra,
  });

describe('effectiveLimits', () => {
  test('a loop with no budget or stop still has a value for every limit, from the project and machine', () => {
    const limits = effectiveLimits(loopFile(), DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
    should(limits.runMinutes).eql({ value: 30, setBy: 'project' });
    should(limits.runUsd).eql({ value: 3, setBy: 'project' });
    should(limits.maxRuns).eql({ value: 5, setBy: 'project' });
    should(limits.haltAfter).eql({ value: 2, setBy: 'project' });
    should(limits.loopConcurrent).eql({ value: 1, setBy: 'project' });
    should(limits.loopUsdPerDay).eql({ value: 5, setBy: 'project' });
    should(limits.loopRunsPerDay).eql({ value: 8, setBy: 'project' });
    should(limits.selfHalt).eql({ value: 3, setBy: 'project' });
    should(limits.startsPerMinute).eql({ value: 2, setBy: 'machine' });
    should(limits.queueMax).eql({ value: 50, setBy: 'machine' });
  });

  test('the loop file tightens and says so', () => {
    const limits = effectiveLimits(
      loopFile({ budget: { minutes: 10, runsPerDay: 3, usdPerRun: 1 }, stop: { maxRuns: 2, haltAfter: 1 } }),
      DEFAULT_PROJECT_LOOP_SETTINGS,
      DEFAULT_MACHINE_LOOP_CEILING,
    );
    should(limits.runMinutes).eql({ value: 10, setBy: 'loop' });
    should(limits.loopRunsPerDay).eql({ value: 3, setBy: 'loop' });
    should(limits.runUsd).eql({ value: 1, setBy: 'loop' });
    should(limits.maxRuns).eql({ value: 2, setBy: 'loop' });
    should(limits.haltAfter).eql({ value: 1, setBy: 'loop' });
  });

  test('the loop file never loosens: a larger value is ignored, and a tie names the outer level', () => {
    const limits = effectiveLimits(
      loopFile({ budget: { minutes: 120, usdPerDay: 5 }, stop: { maxRuns: 40, haltAfter: 9 } }),
      DEFAULT_PROJECT_LOOP_SETTINGS,
      DEFAULT_MACHINE_LOOP_CEILING,
    );
    should(limits.runMinutes).eql({ value: 30, setBy: 'project' });
    should(limits.maxRuns).eql({ value: 5, setBy: 'project' });
    should(limits.haltAfter).eql({ value: 2, setBy: 'project' });
    should(limits.loopUsdPerDay).eql({ value: 5, setBy: 'project' });
  });

  test('the machine ceiling caps a project that asks for more, and a project without a whole-project cap takes the ceiling', () => {
    const project = ProjectLoopSettingsSchema.parse({ concurrentRuns: 20, usdPerDay: 100 });
    const machine = MachineLoopCeilingSchema.parse({ concurrentRuns: 6 });
    const limits = effectiveLimits(loopFile(), project, machine);
    should(limits.projectConcurrentRuns).eql({ value: 6, setBy: 'machine' });
    should(limits.projectUsdPerDay).eql({ value: 40, setBy: 'machine' });
    should(limits.projectRunsPerDay).eql({ value: 150, setBy: 'machine' });

    const tighter = effectiveLimits(
      loopFile(),
      ProjectLoopSettingsSchema.parse({ usdPerDay: 12, runsPerDay: 20 }),
      machine,
    );
    should(tighter.projectUsdPerDay).eql({ value: 12, setBy: 'project' });
    should(tighter.projectRunsPerDay).eql({ value: 20, setBy: 'project' });
  });
});
