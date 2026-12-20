import { describe, expect, test } from 'bun:test';
import type { CardStage } from '../../../contract/index.ts';
import { WorkUnitsReportSchema } from '../../../contract/work-units.ts';
import { UNIT_READ_STAGES } from '../../../daemon/lib/work/units.ts';
import { WorkUnitsRead } from '../../../daemon/lib/work/units-read.ts';
import { workUnitsRoutes } from '../../../daemon/routes/work-units.ts';
import { MemoryBoardStore } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const AT = '2026-12-20T10:00:00.000Z';
const tasks = [
  workTask({ stage: 'work' }, { id: 'F1', files: ['a'] }),
  workTask({ stage: 'plans' }, { id: 'F2', files: ['a/b'] }),
  workTask({ stage: 'triage' }, { id: 'F3', files: ['a'] }),
  workTask({ stage: 'proven' }, { id: 'F4', files: ['a'] }),
];

describe('the units read', () => {
  test('asks the store for the eligible stages and answers the units, at the injected clock’s instant', async () => {
    const asked: (readonly CardStage[])[] = [];
    const store = new MemoryBoardStore(tasks);
    const read = await new WorkUnitsRead({
      store: {
        workAt: async stages => {
          asked.push(stages);
          return await store.workAt(stages);
        },
      },
      now: () => AT,
    }).read();
    expect(asked).toEqual([UNIT_READ_STAGES]);
    expect(read.at).toBe(AT);
    expect(read.units.map(unit => unit.tasks)).toEqual([['F1', 'F2', 'F4']]);
    expect(WorkUnitsReportSchema.parse(read)).toEqual(read);
  });

  test('an empty board has no units', async () => {
    const store = new MemoryBoardStore([]);
    expect(await new WorkUnitsRead({ store, now: () => AT }).read()).toEqual({ at: AT, units: [] });
  });

  test('the memory store answers the stages asked for and leaves out a dropped task', async () => {
    const dropped = workTask({ stage: 'work' }, { id: 'F9', dropped: { reason: 'x', at: AT } });
    const store = new MemoryBoardStore([...tasks, dropped]);
    expect((await store.workAt(['proven'])).map(task => task.id)).toEqual(['F4']);
    expect((await store.workAt(['work'])).map(task => task.id)).toEqual(['F1']);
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

test('units answer readable work and name quarantined rows without requiring a strict dispatcher read', async () => {
  const report = await new WorkUnitsRead({
    store: {
      workAt: async (_stages, options) => {
        expect(options?.requireWhole).not.toBe(true);
        options?.onQuarantined?.(['F404']);
        return [tasks[0]!];
      },
    },
    now: () => AT,
  }).read();
  expect(report.unreadable).toEqual(['F404']);
  expect(report.units.map(unit => unit.tasks)).toEqual([['F1']]);
  expect(WorkUnitsReportSchema.parse(report)).toEqual(report);
});
