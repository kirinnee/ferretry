import { describe, expect, test } from 'bun:test';
import { WorkUnitsReportSchema } from '../../../contract/work-units.ts';
import { WorkUnitsRead } from '../../../daemon/lib/work/units-read.ts';
import { workUnitsRoutes } from '../../../daemon/routes/work-units.ts';
import { workTask } from '../../support/work.ts';

const AT = '2026-12-20T10:00:00.000Z';
const tasks = [
  workTask({ stage: 'work' }, { id: 'F1', files: ['a'] }),
  workTask({ stage: 'plans' }, { id: 'F2', files: ['a/b'] }),
  workTask({ stage: 'triage' }, { id: 'F3', files: ['a'] }),
];

describe('the units read', () => {
  test('answers the units of the tasks the board holds, at the injected clock’s instant', async () => {
    const read = await new WorkUnitsRead({ tasks: async () => tasks, now: () => AT }).read();
    expect(read.at).toBe(AT);
    expect(read.units.map(unit => unit.tasks)).toEqual([['F1', 'F2']]);
    expect(WorkUnitsReportSchema.parse(read)).toEqual(read);
  });

  test('an empty board has no units', async () => {
    expect(await new WorkUnitsRead({ tasks: async () => [], now: () => AT }).read()).toEqual({ at: AT, units: [] });
  });
});

describe('GET /v1/board/work/units', () => {
  test('answers what the read says', async () => {
    const report = { at: AT, units: [] };
    const routes = workUnitsRoutes({ read: async () => report });
    const response = await routes['GET /v1/board/work/units']({} as never);
    expect(JSON.parse(String((response as { body?: unknown }).body))).toEqual(report);
  });

  test('a read that drifts from the wire shape is an error, never a shape a reader meets', async () => {
    const routes = workUnitsRoutes({ read: async () => ({ at: AT, units: [{ id: 'nope' }] }) });
    await expect(routes['GET /v1/board/work/units']({} as never)).rejects.toThrow();
  });
});
