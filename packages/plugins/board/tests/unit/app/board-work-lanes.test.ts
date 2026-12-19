import { describe, expect, it } from 'bun:test';
import { WORK_LANES, type LaneSet, type TaskView } from '../../../contract/index.ts';
import {
  type BoardMachineData,
  inLane,
  laneKeyOf,
  NO_BOARD_FILTERS,
  taskMatchesQuery,
  toServerQuery,
} from '../../../app/lib/board-model.ts';
import { phoneLanes } from '../../../app/lib/board-phone.ts';
import { ferretNamer, taskSegments } from '../../../app/lib/board-present.ts';
import { categoryOfWorkLane, isWorkBoard, workColumns, workLaneFed } from '../../../app/lib/board-work-lanes.ts';
import { COUNTS, PROJECT, boardTask, laneSetFor, laptop, mergeBoardAt } from './board-support.ts';

const names = ferretNamer(new Map());
const NOW = Date.parse('2026-08-01T12:00:00.000Z');

/** A task as the daemon serves it once it carries its Work lane. */
const laned = (id: string, lane: string, extra: Record<string, unknown> = {}): TaskView =>
  boardTask(id, { lane, badges: [], effectiveTopic: null, ...extra });

const make = (stage: string, extra: Record<string, unknown> = {}) => ({ work: { kind: 'make', stage }, ...extra });

const data = (
  tasks: TaskView[],
  extra: Partial<BoardMachineData> = {},
  laneSet: LaneSet | null = laneSetFor(),
): BoardMachineData => ({
  daemonId: laptop.daemonId,
  machine: 'laptop',
  version: '5.0.0',
  cards: tasks,
  laneSets: new Map([[PROJECT, laneSet]]),
  counts: COUNTS,
  quarantined: [],
  laneCounts: new Map(),
  moreLanes: new Set<string>(),
  ...extra,
});

const laneOf = (model: ReturnType<typeof mergeBoardAt>, id: string) =>
  model.groups[0]?.lanes.find(lane => lane.id === id);

describe('taskMatchesQuery on a Work lane id', () => {
  const query = (laneIds: readonly string[]) => ({ ...toServerQuery(NO_BOARD_FILTERS), laneIds });

  it('keeps a legacy task under the Work lane the daemon says it stands in, and still the lane it is stored under', () => {
    const legacy = laned('F1', 'doing', { laneId: 'implement' });
    expect(taskMatchesQuery(legacy, laneSetFor(), query(['doing']))).toBe(true);
    expect(taskMatchesQuery(legacy, laneSetFor(), query(['implement']))).toBe(true);
    expect(taskMatchesQuery(legacy, laneSetFor(), query(['new']))).toBe(false);
    expect(taskMatchesQuery(laned('F2', 'doing', { laneId: 'doing' }), laneSetFor(), query(['doing']))).toBe(true);
  });
});

describe('a Work board', () => {
  it('draws the nine fixed lanes in board order, empty ones too', () => {
    const model = mergeBoardAt([data([laned('F1', 'doing')])], NO_BOARD_FILTERS);
    expect(model.groups[0]?.work).toBe(true);
    expect(model.groups[0]?.lanes.map(lane => lane.name)).toEqual([
      'New',
      'Discovery',
      'Spec',
      'Ready',
      'Doing',
      'Built',
      'Proving',
      'Done',
      'Parked',
    ]);
    expect(laneOf(model, 'doing')?.cards.map(task => task.task.id)).toEqual(['F1']);
    expect(laneOf(model, 'ready')?.cards).toEqual([]);
    expect(model.groups[0]?.unplaced).toEqual([]);
  });

  it('places a task by the lane the daemon says, not by its old lane id', () => {
    const model = mergeBoardAt(
      [
        data([
          laned('F1', 'spec', make('spec', { laneId: 'spec' })),
          laned('F2', 'proving', { laneId: 'tested' }),
          laned('F3', 'parked', { laneId: 'implement' }),
        ]),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(model, 'spec')?.cards.map(task => task.task.id)).toEqual(['F1']);
    expect(laneOf(model, 'proving')?.cards.map(task => task.task.id)).toEqual(['F2']);
    expect(laneOf(model, 'parked')?.cards.map(task => task.task.id)).toEqual(['F3']);
    expect(laneOf(model, 'doing')?.cards).toEqual([]);
  });

  it("keeps an old lane's tasks on the lane the daemon mapped them to (a legacy task is read, never moved)", () => {
    const model = mergeBoardAt(
      [data([laned('F1', 'new', { laneId: 'todo' }), laned('F2', 'built', { laneId: 'merged' })])],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(model, 'new')?.cards.map(task => task.task.id)).toEqual(['F1']);
    expect(laneOf(model, 'built')?.cards.map(task => task.task.id)).toEqual(['F2']);
  });

  it('reads the category of each lane: Done is the closed one, so it hides with closed work', () => {
    const model = mergeBoardAt([data([laned('F1', 'done')])], NO_BOARD_FILTERS);
    expect(model.groups[0]?.lanes.map(lane => lane.category)).toEqual([
      'backlog',
      'active',
      'active',
      'backlog',
      'active',
      'shipped',
      'verify',
      'closed',
      'backlog',
    ]);
    expect(phoneLanes(model.groups[0] as never, true).map(lane => lane.name)).toEqual([
      'New',
      'Discovery',
      'Spec',
      'Ready',
      'Doing',
      'Built',
      'Proving',
      'Parked',
    ]);
    expect(phoneLanes(model.groups[0] as never, false)).toHaveLength(9);
  });

  it('counts a lane as what was read plus what the pages that feed it still hold', () => {
    const model = mergeBoardAt(
      [data([laned('F1', 'doing', { laneId: 'implement' }), laned('F2', 'doing', { laneId: 'implement' })])],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(model, 'doing')?.total).toBe(2);
    expect(laneOf(model, 'doing')?.more).toBe(false);

    const paged = mergeBoardAt(
      [
        data([laned('F1', 'doing', { laneId: 'implement' }), laned('F2', 'doing', { laneId: 'implement' })], {
          laneCounts: new Map([
            [
              PROJECT,
              new Map([
                ['implement', 7],
                ['todo', 3],
              ]),
            ],
          ]),
          moreLanes: new Set([laneKeyOf(PROJECT, 'implement')]),
          // Both lanes were read; Todo came back empty (the page's filters left nothing) and has no more pages.
          readLanes: new Set([laneKeyOf(PROJECT, 'implement'), laneKeyOf(PROJECT, 'todo')]),
        }),
      ],
      NO_BOARD_FILTERS,
    );
    // 2 read + 5 unread in the page that feeds Doing; Todo was read and has no more pages, so New is what it shows.
    expect(laneOf(paged, 'doing')?.total).toBe(7);
    expect(laneOf(paged, 'doing')?.more).toBe(true);
    expect(laneOf(paged, 'new')?.total).toBe(0);
    expect(laneOf(paged, 'new')?.more).toBe(false);
  });

  it('counts a lane nothing read at its full daemon count (a phone reading one lane)', () => {
    const phone = (readLanes: ReadonlySet<string> | undefined) =>
      mergeBoardAt(
        [
          data([laned('F1', 'doing', { laneId: 'implement' })], {
            laneCounts: new Map([
              [
                PROJECT,
                new Map([
                  ['implement', 1],
                  ['todo', 3],
                ]),
              ],
            ]),
            ...(readLanes === undefined ? {} : { readLanes }),
          }),
        ],
        NO_BOARD_FILTERS,
      );
    // Only the Doing page was read: the New chip still says what the daemon holds, with or without the read set.
    for (const model of [phone(new Set([laneKeyOf(PROJECT, 'implement')])), phone(undefined)]) {
      const chips = phoneLanes(model.groups[0] as never, true);
      expect(chips.find(chip => chip.id === 'new')?.count).toBe(3);
      expect(chips.find(chip => chip.id === 'doing')?.count).toBe(1);
      expect(laneOf(model, 'new')?.more).toBe(false);
    }
    // A lane that WAS read and came back empty adds nothing above what it shows.
    const read = phone(new Set([laneKeyOf(PROJECT, 'implement'), laneKeyOf(PROJECT, 'todo')]));
    expect(laneOf(read, 'new')?.total).toBe(0);
  });

  it('counts an unread old lane into the lane its category feeds, and a lane the build does not know into nothing', () => {
    const columns = workColumns(
      [],
      {
        laneSet: laneSetFor(),
        counts: new Map([
          ['todo', 2],
          ['closed', 4],
          ['nowhere', 9],
        ]),
        hasMore: () => false,
        read: () => false,
      },
      () => 0,
    );
    expect(columns.find(lane => lane.id === 'new')?.total).toBe(2);
    expect(columns.find(lane => lane.id === 'done')?.total).toBe(4);
    expect(columns.reduce((sum, lane) => sum + lane.total, 0)).toBe(6);
  });

  it('feeds a Work lane id into itself and an unknown lane into nothing', () => {
    const laneSet = laneSetFor();
    expect(workLaneFed('implement', laneSet)).toBe('doing');
    expect(workLaneFed('merged', laneSet)).toBe('built');
    expect(workLaneFed('tested', laneSet)).toBe('proving');
    expect(workLaneFed('closed', laneSet)).toBe('done');
    expect(workLaneFed('todo', laneSet)).toBe('new');
    expect(workLaneFed('parked', laneSet)).toBe('parked');
    expect(workLaneFed('parked', null)).toBe('parked');
    expect(workLaneFed('somewhere', laneSet)).toBeNull();

    const columns = workColumns(
      [{ task: { lane: 'doing', laneId: 'doing' } }],
      {
        laneSet: null,
        counts: new Map([
          ['doing', 4],
          ['nowhere', 9],
        ]),
        hasMore: () => true,
      },
      () => 0,
    );
    expect(columns.find(lane => lane.id === 'doing')).toMatchObject({ total: 4, more: true });
    expect(columns.reduce((sum, lane) => sum + lane.total, 0)).toBe(4);
  });

  it('is a Work board only when every task says its lane, so no board is half one and half the other', () => {
    expect(isWorkBoard([])).toBe(false);
    expect(isWorkBoard([laned('F1', 'new'), boardTask('F2')])).toBe(false);
    expect(isWorkBoard([laned('F1', 'new')])).toBe(true);
    const older = mergeBoardAt([data([boardTask('F1'), boardTask('F2', { laneId: 'review' })])], NO_BOARD_FILTERS);
    expect(older.groups[0]?.work).toBe(false);
    expect(older.groups[0]?.lanes.map(lane => lane.id)).toEqual(laneSetFor().lanes.map(lane => lane.id));
  });

  it('applies the lane filter by Work lane id or name', () => {
    const task = laned('F1', 'doing', { laneId: 'implement' });
    expect(inLane('doing', task, null)).toBe(true);
    expect(inLane('Doing', task, null)).toBe(true);
    expect(inLane('review', task, null)).toBe(false);
    expect(inLane('Ready', task, null)).toBe(false);
    expect(inLane('implement', task, laneSetFor())).toBe(true);
    const model = mergeBoardAt([data([task, laned('F2', 'ready')])], { ...NO_BOARD_FILTERS, lane: 'Doing' });
    expect(model.cards.map(card => card.task.id)).toEqual(['F1']);
  });

  it("reads a Work lane's category for a task whose lane id its lane set does not know", () => {
    expect(categoryOfWorkLane(undefined)).toBeNull();
    expect(categoryOfWorkLane('done')).toBe('closed');
    const query = toServerQuery({ ...NO_BOARD_FILTERS, state: 'open' });
    const done = laned('F1', 'done', { laneId: 'done' });
    expect(taskMatchesQuery(done, laneSetFor(), query)).toBe(false);
    expect(taskMatchesQuery(laned('F2', 'doing', { laneId: 'doing' }), laneSetFor(), query)).toBe(true);
  });

  it('has a lane for every Work lane id', () => {
    expect(WORK_LANES).toHaveLength(9);
  });
});

describe('what a Work task face says', () => {
  const segmentsOf = (task: TaskView) =>
    taskSegments(task, { names, now: NOW, category: 'active', machine: null }).map(segment => segment.key);

  it('names its kind and stage right after the id', () => {
    const task = laned('F1', 'doing', make('work'));
    const segments = taskSegments(task, { names, now: NOW, category: 'active', machine: null });
    expect(segments.slice(0, 3).map(segment => segment.key)).toEqual(['ref', 'kind', 'stage']);
    expect(segments[1]).toMatchObject({ text: 'make', tone: 'accent' });
    expect(segments[2]).toMatchObject({ text: 'work' });
  });

  it('says "find out" for a find-out task and keeps a stalled task\'s stage', () => {
    const task = laned('F1', 'ready', { work: { kind: 'find-out', stage: 'stalled' }, badges: ['stalled'] });
    const segments = taskSegments(task, { names, now: NOW, category: 'backlog', machine: null });
    expect(segments.find(segment => segment.key === 'kind')?.text).toBe('find out');
    expect(segments.find(segment => segment.key === 'stage')?.text).toBe('stalled');
    expect(segments.find(segment => segment.key === 'badge-stalled')?.text).toBe('waiting for a slot');
  });

  it('wears every badge the daemon sent, ahead of the activity, and a blocked one by its count', () => {
    const task = laned('F1', 'ready', {
      badges: ['blocked', 'needs-you', 'deadline'],
      blockedBy: [{ id: 'F9' }],
      ...make('work'),
    });
    const keys = segmentsOf(task);
    expect(keys.indexOf('badge-needs-you')).toBeLessThan(keys.indexOf('activity'));
    expect(keys).toContain('badge-deadline');
    expect(keys.filter(key => key === 'blocked')).toHaveLength(1);
  });

  it('shows a task held by something that is not a task as "blocked", without a count', () => {
    const task = laned('F1', 'ready', { badges: ['blocked'], blockedBy: [] });
    const blocked = taskSegments(task, { names, now: NOW, category: 'backlog', machine: null }).find(
      segment => segment.key === 'blocked',
    );
    expect(blocked).toMatchObject({ text: 'blocked', icon: 'blocked' });
  });

  it('words each finished badge', () => {
    for (const badge of ['failed', 'superseded', 'dropped'] as const) {
      const task = laned('F1', 'done', { badges: [badge] });
      expect(taskSegments(task, { names, now: NOW, category: 'closed', machine: null }).map(s => s.key)).toContain(
        `badge-${badge}`,
      );
    }
  });

  it('words the dangling badge: a wait that can never end', () => {
    const task = laned('F1', 'ready', { badges: ['dangling'], ...make('work') });
    const segment = taskSegments(task, { names, now: NOW, category: 'active', machine: null }).find(
      each => each.key === 'badge-dangling',
    );
    expect(segment).toMatchObject({ text: 'wait can never end', tone: 'err' });
  });

  it('adds nothing to a task with no work block and no badges (an older task reads exactly as before)', () => {
    expect(segmentsOf(boardTask('F1'))).toEqual(['ref', 'activity', 'people']);
    expect(segmentsOf(laned('F1', 'new'))).toEqual(['ref', 'activity', 'people']);
  });
});
