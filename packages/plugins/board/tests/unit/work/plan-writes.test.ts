import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import {
  handBackWrite,
  intentWrite,
  resumeWrite,
  SCHEDULER_ACTOR,
  stallWrite,
} from '../../../daemon/lib/work/plan-writes.ts';
import type { WorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LATER = '2026-10-30T10:00:30.000Z';
const task = (work: Partial<WorkBlock> = {}): WorkTask =>
  workTask({ triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }) as WorkTask;
const stored = (result: ReturnType<typeof stallWrite>): Task => {
  if (result.kind !== 'write') throw new Error(`expected a write, got ${result.kind}`);
  return result.task;
};

describe('stalling a task that waits for a slot', () => {
  test('moves it to stalled, remembers the stage it left and says why in a note', () => {
    const next = stored(stallWrite(task(), 'project is at capacity (6 of 6 running)', LATER));
    expect(next.work).toMatchObject({ stage: 'stalled', resumeTo: 'work' });
    expect(next.history.at(-1)).toMatchObject({
      type: 'note',
      text: 'waiting for a slot: project is at capacity (6 of 6 running)',
      at: LATER,
      actor: SCHEDULER_ACTOR,
    });
  });

  test('is idempotent: a task already stalled is not written again', () => {
    expect(stallWrite(task({ stage: 'stalled', resumeTo: 'work' }), 'why', LATER)).toEqual({ kind: 'same' });
  });

  test('a task that is not at a stage that waits for a slot is refused, in words', () => {
    const result = stallWrite(task({ stage: 'built' }), 'why', LATER);
    expect(result).toMatchObject({ kind: 'refused' });
  });

  test('a task with no triage record is refused: its moves cannot be read', () => {
    const result = stallWrite(workTask({ stage: 'work' }) as WorkTask, 'why', LATER);
    expect(result).toEqual({ kind: 'refused', why: 'it has no triage record to read its moves from' });
  });
});

describe('releasing a stalled task', () => {
  test('goes back to the stage it left, and says so', () => {
    const next = stored(resumeWrite(task({ stage: 'stalled', resumeTo: 'work' }), LATER));
    expect(next.work?.stage).toBe('work');
    expect(next.work?.resumeTo).toBeUndefined();
    expect(next.history.at(-1)).toMatchObject({ type: 'note', text: 'a slot is free: back to work' });
  });

  test('a task that is not stalled, or has nowhere to go back to, is left as it is', () => {
    expect(resumeWrite(task(), LATER)).toEqual({ kind: 'same' });
    expect(resumeWrite(task({ stage: 'stalled' }), LATER)).toEqual({ kind: 'same' });
  });

  test('refuses a way back the move table does not allow (a finished stage), in words', () => {
    expect(resumeWrite(task({ stage: 'stalled', resumeTo: 'done' }), LATER)).toMatchObject({ kind: 'refused' });
  });

  test('a task with no triage record is refused', () => {
    expect(resumeWrite(workTask({ stage: 'stalled', resumeTo: 'work' }) as WorkTask, LATER)).toMatchObject({
      kind: 'refused',
    });
  });

  test('a task whose discovery is still open cannot be released into work', () => {
    const open = task({
      stage: 'stalled',
      resumeTo: 'work',
      discovery: { outcome: null, assumptions: [{ text: 'is it so', blocking: true, status: 'open' }] },
    });
    expect(resumeWrite(open, LATER)).toMatchObject({ kind: 'refused' });
  });
});

describe('a plan never moves a row that is past its deadline (the sweep fails it)', () => {
  const NOT_YET = '2026-10-30T10:00:31.000Z';
  const refusal: ReturnType<typeof stallWrite> = {
    kind: 'refused',
    why: 'its deadline has passed: the deadline sweep fails it, a plan does not move it',
  };

  test('a stall and a resume of an overdue row are refused, in words', () => {
    expect(stallWrite(task({ deadline: '2026-10-30T10:00:00.000Z' }), 'why', LATER)).toEqual(refusal);
    expect(
      resumeWrite(task({ stage: 'stalled', resumeTo: 'work', deadline: '2026-10-30T10:00:00.000Z' }), LATER),
    ).toEqual(refusal);
  });

  test('a deadline at the clock or ahead of it moves as before; a stalled row is still the same', () => {
    expect(stallWrite(task({ deadline: LATER }), 'why', LATER).kind).toBe('write');
    expect(resumeWrite(task({ stage: 'stalled', resumeTo: 'work', deadline: NOT_YET }), LATER).kind).toBe('write');
    expect(
      stallWrite(task({ stage: 'stalled', resumeTo: 'work', deadline: '2026-10-30T10:00:00.000Z' }), 'w', LATER),
    ).toEqual({
      kind: 'same',
    });
  });
});

describe('the write of a dispatcher intent (E6h-v2)', () => {
  const spec = { kind: 'start', config: 'cfg' } as const;
  const stored2 = (result: ReturnType<typeof intentWrite>): Task => {
    if (result.kind !== 'write') throw new Error(`expected a write, got ${result.kind}`);
    return result.task;
  };

  test('stores ONE open intent with the next id, the key it spells and the config digest it read, and nothing else', () => {
    const before = task();
    const next = stored2(intentWrite(before, spec, LATER));
    expect(next.work?.intent).toEqual({ id: 1, kind: 'start', key: 'work:F1:1', config: 'cfg', attempt: 0 });
    expect({ ...next, work: { ...next.work, intent: undefined } }).toEqual({
      ...before,
      work: { ...before.work, intent: undefined },
    });
  });

  test('names the carrier or the lead it is for, and never reuses an id after a closed intent', () => {
    const closed = task({
      intent: { id: 4, kind: 'start', key: 'work:F1:4', config: 'old', attempt: 2, outcome: { kind: 'done' } },
    });
    const next = stored2(intentWrite(closed, { kind: 'continue', ferret: 'h-9', config: 'cfg' }, LATER));
    expect(next.work?.intent).toEqual({
      id: 5,
      kind: 'continue',
      key: 'work-next:F1:5',
      ferret: 'h-9',
      config: 'cfg',
      attempt: 0,
    });
  });

  test('is refused, in words, for a task that is dropped, not at work, past its deadline, or already holding an open intent', () => {
    expect(intentWrite({ ...task(), dropped: { at: LATER } } as never, spec, LATER)).toEqual({
      kind: 'refused',
      why: 'it was dropped',
    });
    expect(intentWrite(task({ stage: 'built' }), spec, LATER)).toEqual({
      kind: 'refused',
      why: 'it is at built now, not at work',
    });
    expect(
      intentWrite(task({ intent: { id: 1, kind: 'start', key: 'work:F1:1', config: 'c', attempt: 0 } }), spec, LATER),
    ).toEqual({
      kind: 'refused',
      why: 'it already holds an open intent',
    });
    expect(intentWrite(task({ deadline: '2026-10-30T10:00:00.000Z' }), spec, LATER).kind).toBe('refused');
  });
});

describe('handing a task back to its lead', () => {
  test('parks it, returning to the stage it left, with nobody holding it and the note saying why', () => {
    const next = handBackWrite(task({ launches: 4 }), 'h-1 failed 4 times: handed back', LATER);
    if (next.kind !== 'write') throw new Error('expected a write');
    expect(next.task.assignee).toBeNull();
    expect(next.task.work).toMatchObject({ stage: 'parked', resumeTo: 'work' });
    expect(next.task.history.at(-1)).toMatchObject({
      type: 'note',
      text: 'h-1 failed 4 times: handed back',
      actor: SCHEDULER_ACTOR,
    });
  });

  test('is refused for a task past its deadline, or one that cannot be parked', () => {
    expect(handBackWrite(task({ deadline: '2026-10-30T10:00:00.000Z' }), 'x', LATER).kind).toBe('refused');
    expect(handBackWrite(task({ stage: 'done' }), 'x', LATER).kind).toBe('refused');
  });
});
