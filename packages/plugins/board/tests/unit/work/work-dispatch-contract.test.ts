import { describe, expect, test } from 'bun:test';
import { WorkBlockSchema, WorkDispatch, WorkOrderAnswerSchema, WorkOrderSchema } from '../../../contract/index.ts';

const BLOCK = { kind: 'make', stage: 'work' } as const;

describe('the scheduler’s mark on a work block', () => {
  test('reads a block with and without a start count, and refuses a bad count', () => {
    expect(WorkBlockSchema.safeParse(BLOCK).success).toBe(true);
    expect(WorkBlockSchema.parse({ ...BLOCK, starts: 2 }).starts).toBe(2);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, starts: -1 }).success).toBe(false);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, starts: 1.5 }).success).toBe(false);
  });
});

describe('the board.work-dispatch hook', () => {
  const ORDER = {
    action: 'stop',
    task: 'F1',
    project: 'p',
    as: 'helper',
    kind: 'make',
    key: 'work:F1:0',
    why: 'it failed',
  };

  test('is a contribute hook under its own name', () => {
    expect(WorkDispatch.name).toBe('board.work-dispatch');
    expect(WorkDispatch.mode).toBe('contribute');
  });

  test('an order stops a task’s work: it names the task, who holds it, what kind it is and its start key', () => {
    expect(WorkOrderSchema.safeParse(ORDER).success).toBe(true);
    for (const bad of [
      { action: 'kill' },
      { action: 'start' },
      { action: 'pause' },
      { kind: 'chore' },
      { as: 'owner' },
      { key: '' },
      { task: 'x' },
      { for: 'F9' },
      { extra: 1 },
    ])
      expect(WorkOrderSchema.safeParse({ ...ORDER, ...bad }).success).toBe(false);
  });

  test('an answer is taken, or not taken with a reason', () => {
    expect(WorkOrderAnswerSchema.safeParse({ taken: true }).success).toBe(true);
    expect(WorkOrderAnswerSchema.safeParse({ taken: false, why: 'busy' }).success).toBe(true);
    for (const bad of [
      { taken: false },
      { taken: false, why: '' },
      { taken: true, why: 'x' },
      { taken: true, running: true },
      { taken: false, why: 'x', idle: true },
      { ok: true },
    ])
      expect(WorkOrderAnswerSchema.safeParse(bad).success).toBe(false);
  });
});
