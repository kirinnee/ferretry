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
  dispatchMode: 'off',
  continues: [],
  intents: [],
  ...over,
});

/** The lines after the dispatch line (every report starts with it). */
const body = (value: WorkPlanReport): readonly string[] => planLines(value).slice(1);

describe('fy board plan', () => {
  test('says whether dispatch is on or off, first, and what the plan is while it is off', () => {
    expect(planLines(report())[0]).toContain('dispatch: off');
    expect(planLines(report())[0]).toContain('work.dispatch: on');
    expect(planLines(report())[0]).toContain('what the scheduler would do');
    expect(planLines(report({ dispatchMode: 'on' }))[0]).toBe('dispatch: on');
  });

  test('names a step its unit’s agent takes, and the unit code of a step that waits for another', () => {
    const lines = body(
      report({
        dispatchMode: 'on',
        continues: [{ task: 'F3', ferret: 'h-9' }],
        plan: {
          assign: [],
          preempt: [],
          failed: [],
          stalled: [{ card: 'F4', code: 'unit', why: 'its unit’s step &F3 is built first' }],
        },
      }),
    );
    expect(lines).toContain("would continue &F3 with h-9 (its unit's agent)");
    expect(lines).toContain('&F4 waits: its unit’s step &F3 is built first');
  });

  test('names each intent the pass would commit, as a reference', () => {
    expect(body(report({ intents: [{ task: 'F7', kind: 'start' }] }))).toContain('would commit the start of &F7');
  });

  test('says there is nothing to do when the plan is empty', () => {
    expect(body(report())).toEqual(['nothing to start, nothing waiting']);
  });

  test('names what would start, what would pause, what waits and what failed, as references', () => {
    const lines = body(
      report({
        plan: {
          assign: [
            { card: 'F1', to: 'helper', frees: 5 },
            { card: 'F6', to: 'lead', frees: 1 },
            { card: 'F7', to: 'helper' },
          ],
          preempt: [{ pause: 'F2', for: 'F3' }],
          stalled: [{ card: 'F4', code: 'spend', why: 'spend limit: $5.50 of $5.00 today' }],
          failed: [{ card: 'F5', why: 'deadline passed' }],
        },
      }),
    );
    expect(lines).toEqual([
      'would start &F1 with a helper (frees 5 tasks)',
      'would start &F6 with a lead (frees 1 task)',
      'would start &F7 with a helper',
      'would pause &F2 for &F3',
      '&F4 waits: spend limit: $5.50 of $5.00 today',
      '&F5 failed: deadline passed',
    ]);
  });

  test('prints a line for every list the report carries: what the next tick fails, stalls, resumes and refuses', () => {
    expect(
      body(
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
    expect(body(report({ kept: ['F7'] }))).toEqual(['&F7 stays stalled: spend unknown']);
  });

  test('says when today’s spend is unknown, and which stalled tasks stay stalled because of it', () => {
    const unpriced = (count: number) => body(report({ noPrice: { count, ferrets: [], uncertain: 0 } }))[0];
    expect(unpriced(1)).toBe(
      'limit unchecked: 1 ferret has no known price, so nothing starts by itself under a spend limit until you say "Go on for today" on the agenda',
    );
    expect(unpriced(2)).toContain('2 ferrets have no known price');
    expect(body(report({ spendUnread: true, kept: ['F7'] }))).toEqual([
      "spend unknown: today's spend could not be read, so the plan has no spend limit applied",
      '&F7 stays stalled: spend unknown',
    ]);
  });

  test('names a project that was left alone, and why', () => {
    expect(body(report({ closed: [{ project: 'P', why: 'its lanes could not be read (damaged)' }] }))).toEqual([
      'project P was left alone: its lanes could not be read (damaged)',
      'nothing to start, nothing waiting',
    ]);
  });

  test('says why there is no plan', () => {
    expect(body(report({ plan: null, problem: 'duplicate task id F1' }))).toEqual(['no plan: duplicate task id F1']);
    expect(body(report({ plan: null }))).toEqual(['no plan: the board could not be read']);
  });

  test('every list is printed whether or not the capacity plan exists: the problem is said beside them (r12 5)', () => {
    expect(
      body(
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
    expect(body(report({ problem: 'the deadlines could not be read: rows unavailable' }))).toEqual([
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
    expect(out.slice(1)).toEqual(['would start &F1 with a lead']);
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
