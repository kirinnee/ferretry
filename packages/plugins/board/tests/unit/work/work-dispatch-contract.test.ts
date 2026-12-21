import { describe, expect, test } from 'bun:test';
import { WorkBlockSchema, WorkDispatch, WorkOrderAnswerSchema, WorkOrderSchema } from '../../../contract/index.ts';

const BLOCK = { kind: 'make', stage: 'work' } as const;

const INTENT = { id: 1, kind: 'start', key: 'work:F1:1', config: 'abc', attempt: 0 } as const;

describe('the scheduler’s marks on a work block', () => {
  test('reads a block with and without a launch count, and refuses a bad count', () => {
    expect(WorkBlockSchema.safeParse(BLOCK).success).toBe(true);
    expect(WorkBlockSchema.parse({ ...BLOCK, launches: 2 }).launches).toBe(2);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, launches: -1 }).success).toBe(false);
    expect(WorkBlockSchema.safeParse({ ...BLOCK, launches: 1.5 }).success).toBe(false);
  });

  test('the retired fields are refused, never read: no start count, no start generation, no delivery record', () => {
    for (const old of [{ starts: 1 }, { startGeneration: 1 }, { delivery: { key: 'k' } }])
      expect(WorkBlockSchema.safeParse({ ...BLOCK, ...old }).success).toBe(false);
  });

  test('an intent is one durable decision: a kind, a key, the config it read and its pacing, open until it has an outcome', () => {
    expect(WorkBlockSchema.parse({ ...BLOCK, intent: INTENT }).intent).toEqual(INTENT);
    const closed = [
      { kind: 'done' },
      { kind: 'cancelled', why: 'it moved' },
      { kind: 'gave-up', why: 'unreachable' },
      { kind: 'refused', code: 'no-lead', why: 'no lead', after: 3 },
    ] as const;
    for (const outcome of closed)
      expect(WorkBlockSchema.safeParse({ ...BLOCK, intent: { ...INTENT, outcome } }).success).toBe(true);
    for (const bad of [
      { kind: 'start', id: -1 },
      { kind: 'dance' },
      { key: '' },
      { attempt: 1.5 },
      { outcome: { kind: 'refused', code: 'whim', why: 'x', after: 0 } },
      { outcome: { kind: 'refused', code: 'no-lead', why: 'x' } },
      { outcome: { kind: 'done', why: 'x' } },
      { extra: 1 },
    ])
      expect(WorkBlockSchema.safeParse({ ...BLOCK, intent: { ...INTENT, ...bad } }).success).toBe(false);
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
