import { describe, expect, test } from 'bun:test';
import { planLines } from '../../../cli/lib/plan-command.ts';
import { WorkPlanReportSchema } from '../../../contract/index.ts';
import { named, rig } from '../../support/work-plan-rig.ts';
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
  dispatchMode: 'off' as const,
  continues: [],
  intents: [],
  waits: [],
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
    // nor of the tasks whose rounds wait
    const { waits: _waits, ...prior } = empty;
    expect(WorkPlanReportSchema.parse(prior).waits).toEqual([]);
  });

  test.each(['make', 'watch'] as const)(
    'a ready unassigned %s task with dispatch on is a plan the route answers and the CLI reads: its stalled code is in the wire contract (r8 1)',
    async kind => {
      const r = rig(
        [named('F12', { kind }), named('F14', { kind: 'find-out' })],
        { capacity: { defaultProject: { maxRunning: 1 } } },
        {
          dispatching: true,
        },
      );
      const routes = workPlanRoutes(r.planner);
      const response = await routes['GET /v1/board/work/plan']({} as never);
      const wire = WorkPlanReportSchema.parse(JSON.parse(String((response as { body?: unknown }).body)));
      expect(wire.dispatchMode).toBe('on');
      expect(wire.plan?.stalled).toEqual([{ card: 'F12', code: 'lead', why: expect.stringContaining('lead’s own') }]);
      expect(planLines(wire)).toEqual([
        'dispatch: on',
        'would start &F14 with a helper',
        expect.stringContaining('&F12 waits: its rounds or timer are the lead’s own'),
        'would commit the start of &F14',
        'would stall &F12',
      ]);
    },
  );

  test('the stalled codes are the contract’s: a code the wire does not name is refused', () => {
    const bad = { ...empty, plan: { ...empty.plan, stalled: [{ card: 'F1', code: 'made-up', why: 'x' }] } };
    expect(WorkPlanReportSchema.safeParse(bad).success).toBe(false);
    for (const code of ['capacity', 'spend', 'no-capacity', 'lead']) {
      const ok = { ...empty, plan: { ...empty.plan, stalled: [{ card: 'F1', code, why: 'x' }] } };
      expect(WorkPlanReportSchema.safeParse(ok).success).toBe(true);
    }
  });
});
