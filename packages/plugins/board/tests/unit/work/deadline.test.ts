import { describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import type { WorkBlock } from '../../../contract/index.ts';
import { deadlineLapsed } from '../../../daemon/lib/work/deadline.ts';
import type { WorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LATER = InstantSchema.parse('2026-10-30T10:00:30.000Z');
const task = (work: Partial<WorkBlock> = {}, over: Partial<WorkTask> = {}): WorkTask =>
  workTask({ triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over) as WorkTask;

describe('the one deadline rule: a task own row and the clock', () => {
  test.each([
    ['work', { stage: 'work' }],
    ['stalled on its way back to work', { stage: 'stalled', resumeTo: 'work' }],
    ['stalled on its way back to the spec', { stage: 'stalled', resumeTo: 'spec' }],
    ['stalled on its way back to the plans', { stage: 'stalled', resumeTo: 'plans' }],
    ['stalled with no resume target recorded', { stage: 'stalled' }],
  ] as const)('a task at %s past its deadline lapsed', (_what, work) => {
    expect(deadlineLapsed(task({ ...work, deadline: NOW }), LATER)).toBe(true);
  });

  test.each([
    'triage',
    'discovery',
    'spec',
    'plans',
    'built',
    'proven',
    'done',
    'parked',
    'failed',
    'superseded',
    'dropped',
  ] as const)(
    'a task at %s is not judged: it is finished for its kind, has left the schedule, or holds no started job',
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
