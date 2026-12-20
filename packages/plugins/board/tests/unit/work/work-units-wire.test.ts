import { describe, expect, test } from 'bun:test';
import { type WorkUnit, WorkUnitSchema, WorkUnitsReportSchema } from '../../../contract/work-units.ts';

const unit: WorkUnit = {
  id: 'unit-F11693',
  project: 'unfiled',
  tasks: ['F11693', 'F11700'],
  files: ['docs/board.md'],
  links: [{ kind: 'file', tasks: ['F11693', 'F11700'], path: 'docs/board.md' }],
  cycle: [],
};

describe('the work units wire shape', () => {
  test('a unit and a report of units parse', () => {
    expect(WorkUnitSchema.parse(unit)).toEqual(unit);
    const report = { at: '2026-12-20T10:00:00.000Z', units: [unit] };
    expect(WorkUnitsReportSchema.parse(report)).toEqual(report);
  });

  test('a link is a file clash between two tasks or a wait of one task on another', () => {
    const wait = { kind: 'wait', task: 'F2', on: 'F1' };
    expect(WorkUnitSchema.safeParse({ ...unit, links: [wait] }).success).toBe(true);
    expect(WorkUnitSchema.safeParse({ ...unit, links: [{ kind: 'file', tasks: ['F1'], path: 'a' }] }).success).toBe(
      false,
    );
  });

  test('refuses a unit with no task, an id that is not a unit id, a task id that is not one, and a key it does not know', () => {
    expect(WorkUnitSchema.safeParse({ ...unit, tasks: [] }).success).toBe(false);
    expect(WorkUnitSchema.safeParse({ ...unit, id: 'F11693' }).success).toBe(false);
    expect(WorkUnitSchema.safeParse({ ...unit, tasks: ['nope'] }).success).toBe(false);
    expect(WorkUnitSchema.safeParse({ ...unit, extra: 1 }).success).toBe(false);
  });
});
