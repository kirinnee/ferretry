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
  IDLE,
  endedUnbuilt,
  effectiveStage,
  buildRecorded,
  specApproved,
  provenRecorded,
  workBlockerDone,
  linkedUnder,
  prCoversSpec,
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
    ['proven', false, 'done'],
    ['done', false, 'done'],
    ['stalled', false, 'ready'],
    ['stalled', true, 'ready'],
    ['parked', false, 'parked'],
    ['failed', false, 'done'],
    ['dropped', false, 'done'],
    ['superseded', false, 'done'],
  ] as const;

  test.each(table)('%s (running %p) is in %s', (stage, working, lane) => {
    expect(workLaneOf(stage, { working, proving: false })).toBe(lane);
  });

  test('a built task is Proving on a live proof, and a builder who stays assigned does not make it so', () => {
    expect(workLaneOf('built', { working: false, proving: true })).toBe('proving');
    expect(workLaneOf('built', { working: true, proving: false })).toBe('built');
    expect(workLaneOf('built', IDLE)).toBe('built');
  });

  test('every stage has a lane, and every lane is one of the nine', () => {
    const lanes = new Set(WORK_LANES.map(lane => lane.id));
    for (const stage of CardStageSchema.options) {
      for (const working of [false, true])
        for (const proving of [false, true]) expect(lanes.has(workLaneOf(stage, { working, proving }))).toBe(true);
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

  test('a built task keeps its builder in Built; only a live proof puts it in Proving', () => {
    const built = { stage: 'built', milestones: { builtAt: '2026-01-01T00:00:00Z' } } as const;
    expect(workLaneOfTask({ work: workBlock(built), assignee: 'helper' })).toBe('built');
    const proof = { via: 'watch', since: '2026-01-02T00:00:00Z' } as const;
    expect(workLaneOfTask({ work: workBlock({ ...built, proof }), assignee: null })).toBe('proving');
  });
});

describe('endedUnbuilt', () => {
  test.each([
    ['failed', true],
    ['dropped', true],
    ['superseded', true],
    ['done', false],
    ['proven', false],
    ['built', false],
    ['work', false],
  ] as const)('stage %s: %p', (stage, ended) => {
    expect(endedUnbuilt({ work: workBlock({ stage }) })).toBe(ended);
  });

  test('a task with no block never ended unbuilt', () => {
    expect(endedUnbuilt({})).toBe(false);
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
  const base = {
    stage: null,
    dropped: false,
    hasDeadline: false,
    blocked: false,
    dangling: false,
    asksOwner: false,
  } as const;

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

describe('the dangling badge', () => {
  const base = {
    stage: null,
    dropped: false,
    hasDeadline: false,
    blocked: true,
    dangling: true,
    asksOwner: false,
  } as const;

  test('a block that can never be freed wears dangling beside blocked', () => {
    expect(workBadges(base)).toEqual(['blocked', 'dangling']);
  });

  test('a finished task wears none of it', () => {
    expect(workBadges({ ...base, stage: 'done' })).toEqual([]);
  });
});

// 3487 round 4: ONE reading of where a task really is, for the approval, the build and the proof.
describe('the effective stage of a task parked or stalled', () => {
  test.each([
    ['parked', 'built', 'built'],
    ['parked', 'work', 'work'],
    ['stalled', 'plans', 'plans'],
    ['stalled', 'work', 'work'],
    ['parked', 'proven', 'proven'],
  ] as const)('a %s task that resumes to %s is at %s', (stage, resumeTo, expected) => {
    expect(effectiveStage(workBlock({ stage, resumeTo }))).toBe(expected);
  });

  test('a parked task with nowhere to return stays parked, and any other stage is its own', () => {
    expect(effectiveStage(workBlock({ stage: 'parked' }))).toBe('parked');
    expect(effectiveStage(workBlock({ stage: 'work', resumeTo: 'built' }))).toBe('work');
  });

  test.each([
    ['parked', 'built', true, true],
    ['parked', 'proven', true, true],
    ['parked', 'work', false, true],
    ['parked', 'spec', false, false],
    ['stalled', 'plans', false, true],
    ['stalled', 'work', false, true],
    ['stalled', 'triage', false, false],
  ] as const)('a %s task that resumes to %s reads built %s and approved %s', (stage, resumeTo, built, approved) => {
    const work = workBlock({ stage, resumeTo });
    expect(buildRecorded(work)).toBe(built);
    expect(specApproved(work)).toBe(approved);
    expect(workBlockerDone({ work }, 'shipped', false)).toBe(built);
  });

  test('a recorded proof is the proven stage, a parked task that returns to it, or the milestone', () => {
    expect(provenRecorded(workBlock({ stage: 'proven' }))).toBe(true);
    expect(provenRecorded(workBlock({ stage: 'parked', resumeTo: 'proven' }))).toBe(true);
    expect(provenRecorded(workBlock({ stage: 'parked', resumeTo: 'built' }))).toBe(false);
    expect(provenRecorded(workBlock({ stage: 'work', milestones: { provenAt: '2026-10-30T09:00:00.000Z' } }))).toBe(
      true,
    );
    expect(provenRecorded(workBlock({ stage: 'built' }))).toBe(false);
  });

  test('a parked task that ended unbuilt never frees a wait', () => {
    expect(workBlockerDone({ work: workBlock({ stage: 'failed', resumeTo: 'built' }) }, 'shipped', false)).toBe(false);
  });
});

describe('the spec version a PR covers', () => {
  const stored = (version: number) => workBlock({ spec: { version, bytes: 0 } });
  test('a PR is linked under the version that stands, and under none when the task has no spec', () => {
    expect(linkedUnder(stored(3))).toEqual({ specVersion: 3 });
    expect(linkedUnder(workBlock())).toEqual({});
    expect(linkedUnder(undefined)).toEqual({});
  });
  test('it covers only that version: a link made before versions were kept reads as version 1', () => {
    expect(prCoversSpec({ specVersion: 2 }, stored(2))).toBe(true);
    expect(prCoversSpec({ specVersion: 1 }, stored(2))).toBe(false);
    expect(prCoversSpec({}, stored(1))).toBe(true);
    expect(prCoversSpec({}, stored(2))).toBe(false);
    // A task with no spec has no version to cover.
    expect(prCoversSpec({ specVersion: 5 }, workBlock())).toBe(true);
    expect(prCoversSpec({}, undefined)).toBe(true);
  });
});
