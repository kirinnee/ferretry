import { describe, expect, test } from 'bun:test';
import { WorkPlanReportSchema } from '../../../contract/index.ts';
import { workPlanRoutes } from '../../../daemon/routes/work-plan.ts';

const empty = {
  at: '2026-12-17T10:00:00.000Z',
  plan: { assign: [], stalled: [], failed: [], preempt: [] },
  failed: [],
  stalled: [],
  resumed: [],
  refused: [],
  kept: [],
  closed: [],
};

describe('GET /v1/board/work/plan', () => {
  test('answers the plan the planner previews', async () => {
    const routes = workPlanRoutes({ preview: async () => empty });
    const response = await routes['GET /v1/board/work/plan']({} as never);
    expect(JSON.parse(String((response as { body?: unknown }).body))).toEqual(empty);
  });

  test('a plan that drifts from the wire shape is an error, never a shape a reader meets', async () => {
    const routes = workPlanRoutes({ preview: async () => ({ ...empty, plan: { assign: 'no' } }) });
    await expect(routes['GET /v1/board/work/plan']({} as never)).rejects.toThrow();
  });

  test('the wire shape refuses a key it does not know and an id that is not a task id', () => {
    expect(WorkPlanReportSchema.safeParse({ ...empty, extra: 1 }).success).toBe(false);
    expect(WorkPlanReportSchema.safeParse({ ...empty, failed: ['nope'] }).success).toBe(false);
    expect(WorkPlanReportSchema.safeParse(empty).success).toBe(true);
    // an older daemon says nothing of `kept`: it reads as none
    const { kept: _kept, ...older } = empty;
    expect(WorkPlanReportSchema.parse(older).kept).toEqual([]);
    expect(WorkPlanReportSchema.safeParse({ ...empty, kept: ['F1'] }).success).toBe(true);
    // an older daemon says nothing of `closed` either
    const { closed: _closed, ...before } = empty;
    expect(WorkPlanReportSchema.parse(before).closed).toEqual([]);
  });
});
