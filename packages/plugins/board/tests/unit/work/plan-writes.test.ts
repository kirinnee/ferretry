import { describe, expect, test } from 'bun:test';
import { MAX_TASK_NOTE_LENGTH, type Task, type WorkBlock } from '../../../contract/index.ts';
import { failWrite, resumeWrite, SCHEDULER_ACTOR, stallWrite } from '../../../daemon/lib/work/plan-writes.ts';
import type { WorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { NOW } from '../../support/board.ts';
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

describe('failing a task whose deadline passed', () => {
  test('moves it to failed, drops the way back, and names the deadline', () => {
    const next = stored(failWrite(task({ deadline: NOW }), LATER));
    expect(next.work?.stage).toBe('failed');
    expect(next.work?.resumeTo).toBeUndefined();
    expect(next.history.at(-1)).toMatchObject({ type: 'note', text: `failed: deadline passed (it was due ${NOW})` });
  });

  test('a stalled task fails too, and loses its way back', () => {
    const next = stored(failWrite(task({ stage: 'stalled', resumeTo: 'work', deadline: NOW }), LATER));
    expect(next.work).toMatchObject({ stage: 'failed' });
    expect(next.work?.resumeTo).toBeUndefined();
  });

  test('a task with no deadline on it is never failed: there is nothing to have passed', () => {
    expect(failWrite(task(), LATER)).toEqual({ kind: 'same' });
  });

  test('a deadline still ahead of the clock when written is never failed, whatever the plan saw', () => {
    expect(failWrite(task({ deadline: '2026-11-01T00:00:00.000Z' }), LATER)).toEqual({ kind: 'same' });
  });

  test('a deadline exactly at the clock has not passed', () => {
    expect(failWrite(task({ deadline: LATER }), LATER)).toEqual({ kind: 'same' });
  });

  test('is idempotent: a task already failed is not written again', () => {
    expect(failWrite(task({ stage: 'failed' }), LATER)).toEqual({ kind: 'same' });
  });

  test.each([
    ['finished', task({ stage: 'done', deadline: NOW })],
    ['built', task({ stage: 'built', deadline: NOW })],
    ['in another phase', task({ stage: 'spec', deadline: NOW })],
    ['dropped', { ...task({ deadline: NOW }), dropped: { reason: 'no', at: NOW } as never } as WorkTask],
  ])('a task that is %s is never failed: its own row says the deadline is not judged on it', (_what, current) => {
    expect(failWrite(current, LATER)).toEqual({ kind: 'same' });
  });

  test('what the task waited on colours the note, labelled with the instant of the picture it was read at', () => {
    const next = stored(failWrite(task({ deadline: NOW }), LATER, { what: ['done-after F1', 'a slot'], asOf: NOW }));
    expect(next.history.at(-1)).toMatchObject({
      text: `failed: deadline passed (it was due ${NOW}); as of ${NOW} it was waiting on done-after F1, a slot`,
    });
    const nothing = stored(failWrite(task({ deadline: NOW }), LATER, { what: [], asOf: NOW }));
    expect(nothing.history.at(-1)).toMatchObject({ text: `failed: deadline passed (it was due ${NOW})` });
  });

  test.each(['spec', 'plans', 'work'] as const)(
    'a task stalled on its way back to %s fails past its deadline, whatever it returns to (GPT r9 #4)',
    resumeTo => {
      const next = stored(failWrite(task({ stage: 'stalled', resumeTo, deadline: NOW }), LATER));
      expect(next.work?.stage).toBe('failed');
      expect(next.work?.resumeTo).toBeUndefined();
    },
  );

  test('the note is bounded to the contract note limit: the deadline and the snapshot first, then what fits, then "and N more"', () => {
    const what = Array.from({ length: 200 }, (_, i) => `kind-${'a'.repeat(40)}-${i}`);
    const text = (
      stored(failWrite(task({ deadline: NOW }), LATER, { what, asOf: NOW })).history.at(-1) as { text: string }
    ).text;
    expect(text.length).toBeLessThanOrEqual(MAX_TASK_NOTE_LENGTH);
    expect(text.startsWith(`failed: deadline passed (it was due ${NOW}); as of ${NOW} it was waiting on kind-`)).toBe(
      true,
    );
    expect(text).toMatch(/, and \d+ more$/);
    // every item before the cut is whole, in order, and the count of the rest is exact
    const shown = text.slice(text.indexOf('waiting on ') + 11, text.lastIndexOf(', and ')).split(', ');
    expect(shown).toEqual(what.slice(0, shown.length));
    expect(text.endsWith(`, and ${what.length - shown.length} more`)).toBe(true);
    // one more item would not have fit
    const lead = text.slice(0, text.indexOf('waiting on ') + 11);
    const wider = `${lead}${what.slice(0, shown.length + 1).join(', ')}, and ${what.length - shown.length - 1} more`;
    expect(wider.length).toBeGreaterThan(MAX_TASK_NOTE_LENGTH);
  });

  test('a single item longer than the whole note is counted, never written: the note still fits', () => {
    const next = stored(failWrite(task({ deadline: NOW }), LATER, { what: ['x'.repeat(5000), 'y'], asOf: NOW }));
    expect((next.history.at(-1) as { text: string }).text).toBe(
      `failed: deadline passed (it was due ${NOW}); as of ${NOW} it was waiting on 2 things`,
    );
  });

  test('a task with no triage record is refused', () => {
    expect(failWrite(workTask({ stage: 'work', deadline: NOW }) as WorkTask, LATER)).toMatchObject({ kind: 'refused' });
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
