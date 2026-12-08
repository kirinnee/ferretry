import { describe, test } from 'bun:test';
import should from 'should';
import {
  LOOP_STATES,
  LoopRowSchema,
  REASON_CLASSES,
  RUN_OUTCOMES,
  RUN_STATES,
  RunRowSchema,
} from '../../../contract/index.ts';

const run = {
  runId: 'L12:r7',
  loopId: 'L12',
  triggerKey: '2026-12-09T09:00-08:00',
  round: 1,
  sourceEvent: null,
  state: 'done',
  ferret: 'f-abc123',
  startedAt: '2026-12-09T17:00:01.000Z',
  deadlineAt: '2026-12-09T17:30:01.000Z',
  endedAt: '2026-12-09T17:12:00.000Z',
  outcome: 'changed',
  reasonClass: null,
  usd: null,
  report: 'Fixed two blockers; PR is READY.',
};

const loop = {
  id: 'L12',
  slug: 'review-rounds',
  title: 'Review rounds for my PRs',
  state: 'on',
  nextAt: '2026-12-10T17:00:00.000Z',
  failClass: null,
  failStreak: 0,
};

describe('wire rows', () => {
  test("the vocabulary is the plan's §5", () => {
    should([...LOOP_STATES]).eql(['off', 'on', 'paused', 'halted', 'done']);
    should([...RUN_STATES]).eql(['queued', 'starting', 'running', 'done', 'failed', 'skipped', 'stopped']);
    should([...RUN_OUTCOMES]).eql(['changed', 'nothing', 'blocked', 'needs-owner', 'done', 'no-report']);
    should(REASON_CLASSES.length).be.above(3);
  });

  test('a full run row and loop row parse', () => {
    should(RunRowSchema.safeParse(run).success).equal(true);
    should(LoopRowSchema.safeParse(loop).success).equal(true);
  });

  test('a run id must belong to its loop', () => {
    should(RunRowSchema.safeParse({ ...run, loopId: 'L13' }).success).equal(false);
  });

  test('unknown state, outcome, reason class and key are refused', () => {
    should(RunRowSchema.safeParse({ ...run, state: 'sleeping' }).success).equal(false);
    should(RunRowSchema.safeParse({ ...run, outcome: 'great' }).success).equal(false);
    should(RunRowSchema.safeParse({ ...run, reasonClass: 'vibes' }).success).equal(false);
    should(RunRowSchema.safeParse({ ...run, extra: 1 }).success).equal(false);
    should(LoopRowSchema.safeParse({ ...loop, state: 'sleeping' }).success).equal(false);
  });

  test('a report is at most 4 KiB', () => {
    should(RunRowSchema.safeParse({ ...run, report: 'x'.repeat(4 * 1024 + 1) }).success).equal(false);
  });
});
