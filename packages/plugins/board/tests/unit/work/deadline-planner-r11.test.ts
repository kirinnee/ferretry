import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { MACHINE, NOW } from '../../support/board.ts';
import { rig, named, stageOf, LATER } from '../../support/work-plan-rig.ts';

const DUE = '2026-10-30T10:00:30.000Z';
const BEFORE = '2026-10-30T10:00:29.999Z';
const AHEAD = '2026-12-01T00:00:00.000Z';
const CROWDED = { capacity: { defaultProject: { maxRunning: 1 } } };

describe('r11: an overdue row the sweep did not fail is never moved by the planner', () => {
  test('P1 the deadline lapses between the sweep clock and the planner clock: never resumed, listed as failed', async () => {
    let calls = 0;
    const r = rig(
      [named('F1', { stage: 'stalled', resumeTo: 'work', deadline: DUE })],
      {},
      {
        now: () => (calls++ === 0 ? BEFORE : LATER),
      },
    );
    const report = await r.planner.tick();
    expect(report.plan?.failed.map(f => f.card)).toEqual(['F1']);
    expect(report.resumed).toEqual([]);
    expect(stageOf(r, 'F1')).not.toBe('work');
  });

  test('P2 the sweep write of an overdue stall throws once: the planner does not resume it', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'work', deadline: DUE })]);
    r.set.beforeWrite = () => {
      throw new Error('SQLITE_BUSY');
    };
    const report = await r.planner.tick();
    expect(report.refused.map(x => x.task)).toContain('F1');
    expect(report.resumed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('stalled');
  });

  test('P3 the exposed plan of an overdue ready task names it as failed and never offers it for a start', async () => {
    const r = rig([named('F1', { stage: 'work', deadline: DUE })]);
    const report = await r.planner.preview();
    expect(report.plan?.assign.map(a => a.card)).not.toContain('F1');
    // the report says what the next tick does: the sweep fails it, and the plan that follows no longer sees it as unfinished
    expect(report.failed).toEqual(['F1']);
    expect(report.plan?.failed).toEqual([]);
    expect(r.writes).toEqual([]);
  });

  test('a ready overdue task whose fail was refused is not assigned and not stalled either (the class)', async () => {
    const r = rig([named('F1'), named('F2', { deadline: DUE }), named('F3')], CROWDED);
    r.set.beforeWrite = () => {
      throw new Error('SQLITE_BUSY');
    };
    const report = await r.planner.tick();
    expect(report.refused.map(x => x.task)).toEqual(['F2']);
    expect(report.plan?.assign.map(a => a.card)).toEqual(['F1']);
    expect(report.plan?.failed.map(f => f.card)).toEqual(['F2']);
    expect(report.stalled).toEqual(['F3']);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a task running a live ferret that is overdue is listed as failed, not resumed or stalled', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'work', deadline: DUE }, { assignee: 'a' })]);
    r.set.live.add('a');
    r.set.beforeWrite = () => {
      throw new Error('SQLITE_BUSY');
    };
    const report = await r.planner.tick();
    expect(report.plan?.failed.map(f => f.card)).toEqual(['F1']);
    expect(report.resumed).toEqual([]);
  });
});

describe('r11: the write re-checks the CURRENT row against the clock', () => {
  /** A rig whose plan sees `seen` (deadline ahead) while the stored row (what the write reads) is `stored`. */
  const stale = (seen: Task[], stored: Task[], work: unknown = {}) =>
    rig(stored, work, {
      candidates: async () => seen,
      board: async () => ({ tasks: seen, index: new BoardIndex(seen, MACHINE), revision: 1 }),
    });

  test('a resume of a row that became overdue after the plan is refused, and written nowhere', async () => {
    const seen = named('F1', { stage: 'stalled', resumeTo: 'work', deadline: AHEAD });
    const r = stale([seen], [named('F1', { stage: 'stalled', resumeTo: 'work', deadline: NOW })]);
    const report = await r.planner.tick();
    expect(report.resumed).toEqual([]);
    expect(report.refused).toEqual([
      { task: 'F1', why: 'its deadline has passed: the deadline sweep fails it, a plan does not move it' },
    ]);
    expect(stageOf(r, 'F1')).toBe('stalled');
    expect(r.changed).toEqual([]);
  });

  test('a stall of a row that became overdue after the plan is refused, and written nowhere', async () => {
    const seen = [named('F1'), named('F2', { deadline: AHEAD })];
    const r = stale(seen, [named('F1'), named('F2', { deadline: NOW })], CROWDED);
    const report = await r.planner.tick();
    expect(report.stalled).toEqual([]);
    expect(report.refused.map(x => x.task)).toEqual(['F2']);
    expect(stageOf(r, 'F2')).toBe('work');
  });
});
