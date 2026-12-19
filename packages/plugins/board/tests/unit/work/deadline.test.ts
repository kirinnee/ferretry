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
