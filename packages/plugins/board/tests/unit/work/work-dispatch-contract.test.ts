import { describe, expect, test } from 'bun:test';
import { WorkBlockSchema, WorkDispatch, WorkOrderAnswerSchema, WorkOrderSchema } from '../../../contract/index.ts';

const BLOCK = { kind: 'make', stage: 'work' } as const;

describe('the scheduler’s marks on a work block', () => {
  test('reads a block with neither (every older task), and with a pause mark and a start count', () => {
    expect(WorkBlockSchema.safeParse(BLOCK).success).toBe(true);
    const parsed = WorkBlockSchema.parse({
      ...BLOCK,
      paused: { at: '2026-10-30T10:00:00.000Z', for: 'F9' },
      starts: 2,
    });
    expect([parsed.paused?.for, parsed.starts]).toEqual(['F9', 2]);
  });

  test('keeps a pause mark on a task that waits for a slot, and refuses a bad count or a loose mark', () => {
    const paused = { at: '2026-10-30T10:00:00.000Z', for: 'F9' };
    expect(WorkBlockSchema.safeParse({ ...BLOCK, stage: 'stalled', resumeTo: 'work', paused }).success).toBe(true);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, starts: -1 }).success).toBe(false);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, starts: 1.5 }).success).toBe(false);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, paused: { ...paused, extra: 1 } }).success).toBe(false);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, paused: { at: 'not an instant', for: 'F9' } }).success).toBe(false);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, paused: { at: paused.at, for: 'nope' } }).success).toBe(false);
  });
});

describe('the board.work-dispatch hook', () => {
  const ORDER = { action: 'start', task: 'F1', project: 'p', as: 'helper', kind: 'make', key: 'work:F1:0', why: 'go' };

  test('is a contribute hook under its own name', () => {
    expect(WorkDispatch.name).toBe('board.work-dispatch');
    expect(WorkDispatch.mode).toBe('contribute');
  });

  test('an order names the action, the task, who holds it, what kind it is and its start key', () => {
    expect(WorkOrderSchema.safeParse(ORDER).success).toBe(true);
    expect(WorkOrderSchema.safeParse({ ...ORDER, action: 'pause', for: 'F9' }).success).toBe(true);
    for (const bad of [
      { action: 'kill' },
      { kind: 'chore' },
      { as: 'owner' },
      { key: '' },
      { task: 'x' },
      { extra: 1 },
    ])
      expect(WorkOrderSchema.safeParse({ ...ORDER, ...bad }).success).toBe(false);
  });

  test('an answer is taken, or not taken with a reason', () => {
    expect(WorkOrderAnswerSchema.safeParse({ taken: true }).success).toBe(true);
    expect(WorkOrderAnswerSchema.safeParse({ taken: false, why: 'busy' }).success).toBe(true);
    // `idle`: there was nothing for the order to do (a start with no run the board's pause ended): not a refusal to tell anyone
    expect(WorkOrderAnswerSchema.parse({ taken: false, why: 'nothing the pause ended', idle: true })).toEqual({
      taken: false,
      why: 'nothing the pause ended',
      idle: true,
    });
    // `explicit`: the work was ended by someone's own stop, so the scheduler never starts it again (the board parks the task)
    expect(WorkOrderAnswerSchema.parse({ taken: false, why: 'their own stop', explicit: true })).toEqual({
      taken: false,
      why: 'their own stop',
      explicit: true,
    });
    expect(WorkOrderAnswerSchema.safeParse({ taken: true, idle: true }).success).toBe(false);
    expect(WorkOrderAnswerSchema.safeParse({ taken: true, explicit: true }).success).toBe(false);
    for (const bad of [{ taken: false }, { taken: false, why: '' }, { taken: true, why: 'x' }, { ok: true }])
      expect(WorkOrderAnswerSchema.safeParse(bad).success).toBe(false);
  });
});
