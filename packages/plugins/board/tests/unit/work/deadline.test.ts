import { describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import type { WorkBlock } from '../../../contract/index.ts';
import { deadlineLapsed, failWrite, pastDeadline } from '../../../daemon/lib/work/deadline.ts';
import type { WorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LATER = InstantSchema.parse('2026-10-30T10:00:30.000Z');
const task = (work: Partial<WorkBlock> = {}, over: Partial<WorkTask> = {}): WorkTask =>
  workTask({ triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over) as WorkTask;

describe('the one deadline rule: a task own row and the clock', () => {
  test.each([
    ...(['triage', 'discovery', 'spec', 'plans', 'work'] as const).map(stage => [stage, { stage }] as const),
    ['stalled on its way back to work', { stage: 'stalled', resumeTo: 'work' }],
    ['stalled on its way back to the spec', { stage: 'stalled', resumeTo: 'spec' }],
    ['stalled on its way back to the plans', { stage: 'stalled', resumeTo: 'plans' }],
    ['stalled with no resume target recorded', { stage: 'stalled' }],
  ] as const)('a task at %s past its deadline lapsed', (_what, work) => {
    expect(deadlineLapsed(task({ ...work, deadline: NOW }), LATER)).toBe(true);
  });

  test.each(['built', 'proven', 'done', 'parked', 'failed', 'superseded', 'dropped'] as const)(
    'a task at %s is not judged: it is finished for its kind, or has left the schedule',
    stage => {
      expect(deadlineLapsed(task({ stage, deadline: NOW }), LATER)).toBe(false);
    },
  );

  test('a deadline ahead of the clock, exactly at it, or absent has not lapsed', () => {
    expect(deadlineLapsed(task({ deadline: '2026-11-01T00:00:00.000Z' }), LATER)).toBe(false);
    expect(deadlineLapsed(task({ deadline: LATER }), LATER)).toBe(false);
    expect(deadlineLapsed(task(), LATER)).toBe(false);
  });

  test('a dropped task has not lapsed', () => {
    expect(deadlineLapsed(task({ deadline: NOW }, { dropped: { reason: 'no', at: NOW } as never }), LATER)).toBe(false);
  });

  test('a deadline that is no instant fails nothing and throws nothing', () => {
    expect(deadlineLapsed(task({ deadline: 'soon' as never }), LATER)).toBe(false);
  });
});

// Deadline transitions do not consume triage, discovery, capacity, wait details or a resume target.
describe('the deadline write uses the shared move table without triage', () => {
  test.each(['find-out', 'make', 'act', 'watch'] as const)(
    '%s: every active unfinished stage fails with a row-only note',
    kind => {
      for (const stage of ['triage', 'discovery', 'spec', 'plans', 'work', 'stalled'] as const) {
        const current = task({
          kind,
          stage,
          triage: undefined,
          deadline: NOW,
          ...(stage === 'stalled' ? { resumeTo: 'spec' as const } : {}),
        });
        const next = failWrite(current, LATER);
        expect(next?.work).toMatchObject({ kind, stage: 'failed' });
        expect(next?.work?.resumeTo).toBeUndefined();
        expect(next?.history.at(-1)).toMatchObject({
          type: 'note',
          text: `Deadline ${NOW} passed; failed as of ${LATER}.`,
          actor: { kind: 'daemon' },
          at: LATER,
        });
      }
    },
  );

  test.each(['built', 'proven', 'done', 'failed', 'superseded', 'dropped', 'parked'] as const)(
    '%s stays unchanged even past its deadline',
    stage => {
      expect(failWrite(task({ stage, deadline: NOW }), LATER)).toBeNull();
    },
  );

  test('a postponed or removed deadline is skipped', () => {
    expect(failWrite(task(), LATER)).toBeNull();
    expect(failWrite(task({ deadline: LATER }), LATER)).toBeNull();
  });
});

describe('the sweep reads the same pure rules as the plan', () => {
  test('pastDeadline is Part D’s reading of the clock: strictly after, any stage, total', () => {
    expect(pastDeadline(task({ deadline: NOW }), LATER)).toBe(true);
    expect(pastDeadline(task({ deadline: LATER }), LATER)).toBe(false);
    expect(pastDeadline(task({ stage: 'built', deadline: NOW }), LATER)).toBe(true);
    expect(pastDeadline(task(), LATER)).toBe(false);
    expect(pastDeadline(task({ deadline: 'soon' as never }), LATER)).toBe(false);
  });
});

describe('the stop a failed task is owed is committed in the write that fails it (E6h-v2)', () => {
  const STOP = { config: 'cfg' } as const;
  const failed = (current: WorkTask, ...stop: [] | [undefined]) => {
    const next = failWrite(current, LATER, stop.length === 0 ? STOP : undefined);
    if (next === null) throw new Error('expected the task to fail');
    return next;
  };

  test('a held task gets a stop intent naming its holder, in the SAME write that sets failed', () => {
    const next = failed(task({ deadline: NOW }, { assignee: 'h-9' }));
    expect(next.work?.stage).toBe('failed');
    expect(next.work?.intent).toEqual({
      id: 1,
      kind: 'stop',
      key: 'work-stop:F1:1',
      ferret: 'h-9',
      config: 'cfg',
      attempt: 0,
    });
  });

  test('an unheld make or watch task is owed one too (its rounds or timer are not a ferret the board holds); an unheld leaf is not', () => {
    for (const kind of ['make', 'watch'] as const)
      expect(failed(task({ kind, deadline: NOW })).work?.intent).toMatchObject({ kind: 'stop', key: 'work-stop:F1:1' });
    expect(failed(task({ kind: 'find-out', deadline: NOW })).work?.intent).toBeUndefined();
  });

  test('with dispatch off (no stop config) nothing is written but the fail', () => {
    expect(failed(task({ deadline: NOW }, { assignee: 'h-9' }), undefined).work?.intent).toBeUndefined();
  });

  test('a task that already holds an OPEN start, continue or lead intent has it SUPERSEDED by the stop it is owed (never lost behind it); an open stop is kept; a closed one is never reused: the next id', () => {
    const open = { id: 2, kind: 'start', key: 'work:F1:2', config: 'old', attempt: 1 } as const;
    expect(failed(task({ deadline: NOW, intent: open }, { assignee: 'h-9' })).work?.intent).toMatchObject({
      id: 3,
      kind: 'stop',
      key: 'work-stop:F1:3',
      ferret: 'h-9',
    });
    // a make task nobody holds, with a start open: the rounds' stop is still owed
    expect(failed(task({ deadline: NOW, kind: 'make', intent: open }, { assignee: null })).work?.intent).toMatchObject({
      id: 3,
      kind: 'stop',
    });
    const stopping = { id: 4, kind: 'stop', key: 'work-stop:F1:4', config: 'old', attempt: 1 } as const;
    expect(failed(task({ deadline: NOW, intent: stopping }, { assignee: 'h-9' })).work?.intent).toEqual(stopping);
    const closed = { ...open, outcome: { kind: 'done' } } as const;
    expect(failed(task({ deadline: NOW, intent: closed }, { assignee: 'h-9' })).work?.intent).toMatchObject({
      id: 3,
      key: 'work-stop:F1:3',
    });
  });
});
