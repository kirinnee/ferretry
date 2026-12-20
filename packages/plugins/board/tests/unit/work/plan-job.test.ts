import { expect, test } from 'bun:test';
import { WORK_PLAN_INTERVAL_MS, WORK_PLAN_JOB } from '../../../daemon/lib/work/plan-job.ts';

test('the planning job beats every 30 seconds under one name a kick can wake', () => {
  expect(WORK_PLAN_JOB).toBe('board-work-plan');
  expect(WORK_PLAN_INTERVAL_MS).toBe(30_000);
});
