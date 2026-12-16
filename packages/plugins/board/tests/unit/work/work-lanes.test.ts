import { describe, expect, test } from 'bun:test';
import {
  CardStageSchema,
  LANE_CATEGORIES,
  WORK_LANES,
  workLaneOfOldLane,
  workBadges,
  workLaneCategory,
  workLaneOf,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { workBlock } from '../../support/work.ts';

describe('workLaneOf', () => {
  const table = [
    ['triage', false, 'new'],
    ['discovery', false, 'discovery'],
    ['spec', false, 'spec'],
    ['plans', false, 'spec'],
    ['work', false, 'ready'],
    ['work', true, 'doing'],
    ['built', false, 'built'],
    ['built', true, 'proving'],
    ['proven', false, 'done'],
    ['done', false, 'done'],
    ['stalled', false, 'ready'],
    ['stalled', true, 'ready'],
    ['parked', false, 'parked'],
    ['failed', false, 'done'],
    ['dropped', false, 'done'],
    ['superseded', false, 'done'],
  ] as const;

  test.each(table)('%s (running %p) is in %s', (stage, running, lane) => {
    expect(workLaneOf(stage, running)).toBe(lane);
  });

  test('every stage has a lane, and every lane is one of the nine', () => {
    const lanes = new Set(WORK_LANES.map(lane => lane.id));
    for (const stage of CardStageSchema.options) {
      for (const running of [false, true]) expect(lanes.has(workLaneOf(stage, running))).toBe(true);
    }
    expect(WORK_LANES).toHaveLength(9);
  });

  test('every lane reads as a known category', () => {
    for (const lane of WORK_LANES) expect(LANE_CATEGORIES).toContain(workLaneCategory(lane.id));
    expect(workLaneCategory('done')).toBe('closed');
    expect(workLaneCategory('ready')).toBe('backlog');
  });
});

describe('workLaneOfTask', () => {
  test('a task with no work block has no Work lane of its own', () => {
    expect(workLaneOfTask({ assignee: 'helper' })).toBeUndefined();
  });

  test('an assignee means running: work is Doing, no assignee is Ready', () => {
    expect(workLaneOfTask({ work: workBlock(), assignee: 'helper' })).toBe('doing');
    expect(workLaneOfTask({ work: workBlock(), assignee: null })).toBe('ready');
  });
});

describe('workLaneOfOldLane', () => {
  const table = [
    ['backlog', 'new'],
    ['active', 'doing'],
    ['review', 'doing'],
    ['shipped', 'built'],
    ['verify', 'proving'],
    ['closed', 'done'],
    [undefined, 'new'],
  ] as const;

  test.each(table)('category %p reads as %s', (category, lane) => {
    expect(workLaneOfOldLane(category, { parked: false, dropped: false })).toBe(lane);
  });

  test('a held snooze is Parked, whatever the category', () => {
    expect(workLaneOfOldLane('active', { parked: true, dropped: false })).toBe('parked');
  });

  test('a dropped task is Done, even when it was also snoozed', () => {
    expect(workLaneOfOldLane('backlog', { parked: true, dropped: true })).toBe('done');
  });
});

describe('workBadges', () => {
  const base = { stage: null, dropped: false, hasDeadline: false, blocked: false, asksOwner: false } as const;

  test('a task with nothing to say wears nothing', () => {
    expect(workBadges(base)).toEqual([]);
  });

  test('badges come in the fixed order', () => {
    expect(workBadges({ ...base, stage: 'stalled', hasDeadline: true, blocked: true, asksOwner: true })).toEqual([
      'blocked',
      'stalled',
      'needs-you',
      'deadline',
    ]);
  });

  test.each(['failed', 'superseded', 'dropped'] as const)('stage %s wears its own badge only', stage => {
    expect(workBadges({ ...base, stage, hasDeadline: true, blocked: true, asksOwner: true })).toEqual([stage]);
  });

  test('a finished task wears no blocked, needs-you or deadline badge', () => {
    expect(workBadges({ ...base, stage: 'done', hasDeadline: true, blocked: true, asksOwner: true })).toEqual([]);
  });

  test('a dropped pre-block task wears dropped', () => {
    expect(workBadges({ ...base, dropped: true, blocked: true })).toEqual(['dropped']);
  });
});
