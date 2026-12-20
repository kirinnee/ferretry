import { describe, expect, test } from 'bun:test';
import { boardPlan, planLines } from '../../../cli/lib/plan-command.ts';
import type { WorkPlanReport } from '../../../contract/index.ts';

const report = (over: Partial<WorkPlanReport> = {}): WorkPlanReport => ({
  at: '2026-12-17T10:00:00.000Z',
  plan: { assign: [], stalled: [], failed: [], preempt: [] },
  failed: [],
  stalled: [],
  resumed: [],
  refused: [],
  kept: [],
  closed: [],
  ...over,
});

describe('fy board plan', () => {
  test('says there is nothing to do when the plan is empty', () => {
    expect(planLines(report())).toEqual(['nothing to start, nothing waiting']);
  });

  test('names what would start, what would pause, what waits and what failed, as references', () => {
    const lines = planLines(
      report({
        plan: {
          assign: [{ card: 'F1', to: 'helper' }],
          preempt: [{ pause: 'F2', for: 'F3' }],
          stalled: [{ card: 'F4', code: 'spend', why: 'spend limit: $5.50 of $5.00 today' }],
          failed: [{ card: 'F5', why: 'deadline passed' }],
        },
      }),
    );
    expect(lines).toEqual([
      'would start &F1 with a helper',
      'would pause &F2 for &F3',
      '&F4 waits: spend limit: $5.50 of $5.00 today',
      '&F5 failed: deadline passed',
    ]);
  });

  test('prints a line for every list the report carries: what the next tick fails, stalls, resumes and refuses', () => {
    expect(
      planLines(
        report({
          failed: ['F1'],
          stalled: ['F2'],
          resumed: ['F3'],
          refused: [{ task: 'F4', why: 'it could not be written' }],
        }),
      ),
    ).toEqual([
      'would fail &F1: deadline passed',
      'would stall &F2',
      'would resume &F3',
      '&F4 refused: it could not be written',
    ]);
  });

  test('a kept stall is said and the plan is not called empty', () => {
    expect(planLines(report({ kept: ['F7'] }))).toEqual(['&F7 stays stalled: spend unknown']);
  });

  test('says when today’s spend is unknown, and which stalled tasks stay stalled because of it', () => {
    expect(planLines(report({ spendUnread: true, kept: ['F7'] }))).toEqual([
      "spend unknown: today's spend could not be read, so the plan has no spend limit applied",
      '&F7 stays stalled: spend unknown',
    ]);
  });

  test('names a project that was left alone, and why', () => {
    expect(planLines(report({ closed: [{ project: 'P', why: 'its lanes could not be read (damaged)' }] }))).toEqual([
      'project P was left alone: its lanes could not be read (damaged)',
      'nothing to start, nothing waiting',
    ]);
  });

  test('says why there is no plan', () => {
    expect(planLines(report({ plan: null, problem: 'duplicate task id F1' }))).toEqual([
      'no plan: duplicate task id F1',
    ]);
    expect(planLines(report({ plan: null }))).toEqual(['no plan: the board could not be read']);
  });

  test('every list is printed whether or not the capacity plan exists: the problem is said beside them (r12 5)', () => {
    expect(
      planLines(
        report({
          plan: null,
          problem: 'round roles unknown, so nothing was planned: loops is busy',
          failed: ['F1'],
          refused: [{ task: 'F4', why: 'it could not be written' }],
          kept: ['F7'],
          stalled: ['F2'],
          resumed: ['F3'],
          spendUnread: true,
          closed: [{ project: 'P', why: 'its lanes could not be read (damaged)' }],
        }),
      ),
    ).toEqual([
      'no plan: round roles unknown, so nothing was planned: loops is busy',
      "spend unknown: today's spend could not be read, so the plan has no spend limit applied",
      'project P was left alone: its lanes could not be read (damaged)',
      'would fail &F1: deadline passed',
      'would stall &F2',
      'would resume &F3',
      '&F4 refused: it could not be written',
      '&F7 stays stalled: spend unknown',
    ]);
  });

  test('a problem that came beside a plan (a sweep that could not read) is said too, and the plan is not called empty by it', () => {
    expect(planLines(report({ problem: 'the deadlines could not be read: rows unavailable' }))).toEqual([
      'problem: the deadlines could not be read: rows unavailable',
      'nothing to start, nothing waiting',
    ]);
  });

  test('reads the route, parses it, and prints the lines or the JSON', async () => {
    const calls: string[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        return report({ plan: { assign: [{ card: 'F1', to: 'lead' }], stalled: [], failed: [], preempt: [] } });
      },
    };
    const out: string[] = [];
    const output = { success: (m: string) => out.push(m), diagnostic: (m: string) => out.push(`! ${m}`) };
    await boardPlan(client as never, output, { json: false });
    expect(out).toEqual(['would start &F1 with a lead']);
    out.length = 0;
    await boardPlan(client as never, output, { json: true });
    expect(JSON.parse(out[0] ?? '')).toMatchObject({ plan: { assign: [{ card: 'F1', to: 'lead' }] } });
    expect(calls).toEqual(['GET /v1/board/work/plan', 'GET /v1/board/work/plan']);
  });

  test('refuses an answer that is not a plan', async () => {
    const client = { call: async () => ({ plan: 'nope' }) };
    await expect(
      boardPlan(client as never, { success: () => undefined, diagnostic: () => undefined }, { json: false }),
    ).rejects.toThrow();
  });
});
