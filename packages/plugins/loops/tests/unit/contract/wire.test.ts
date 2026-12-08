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
  attempt: 1,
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

const definition = {
  project: 'unfiled',
  title: 'Review rounds for my PRs',
  goal: 'Each PR I open reaches READY',
  on: { event: 'pr.opened' },
  runtime: 'claude-sonnet',
  brief: 'Review the PR.',
  budget: {},
  stop: {},
  report: { card: 'note', ask: 'on-trouble' },
  enabled: false,
};

const loop = {
  id: 'L12',
  slug: 'review-rounds',
  title: 'Review rounds for my PRs',
  state: 'on',
  nextAt: '2026-12-10T17:00:00.000Z',
  failClass: null,
  failStreak: 0,
  creator: 'owner',
  project: 'unfiled',
  configEtag: 'sha256-abc',
  goal: 'Each PR I open reaches READY',
  definition,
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

  test('a run id must belong to its loop and name its attempt', () => {
    should(RunRowSchema.safeParse({ ...run, loopId: 'L13' }).success).equal(false);
    should(RunRowSchema.safeParse({ ...run, attempt: 2 }).success).equal(false);
    should(RunRowSchema.safeParse({ ...run, runId: 'L12:r7.2', attempt: 2, reasonClass: 'dead-worker' }).success).equal(
      true,
    );
    should(RunRowSchema.safeParse({ ...run, attempt: 0 }).success).equal(false);
  });

  test('a loop row keeps its creator, project, etag, goal and definition; the project is the definition project', () => {
    should(LoopRowSchema.safeParse({ ...loop, creator: 'f-abc123' }).success).equal(true);
    should(LoopRowSchema.safeParse({ ...loop, creator: '' }).success).equal(false);
    should(LoopRowSchema.safeParse({ ...loop, project: '0b6f3f3e-1c0e-4c1e-9a3c-2f6a2a8d9e11' }).success).equal(false);
    for (const key of ['creator', 'project', 'configEtag', 'goal', 'definition'] as const) {
      const { [key]: _gone, ...without } = loop;
      should(LoopRowSchema.safeParse(without).success).equal(false);
    }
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
