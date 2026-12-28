import { describe, expect, it } from 'bun:test';
import { WORK_LANES, type TaskView } from '../../../contract/index.ts';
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
import { categoryOfWorkLane } from '../../../app/lib/board-work-lanes.ts';
import { COUNTS, PROJECT, boardTask, laptop, mergeBoardAt } from './board-support.ts';

const names = ferretNamer(new Map());
const NOW_ISO = '2026-08-01T12:00:00.000Z';
const NOW = Date.parse(NOW_ISO);

/** A task as the daemon serves it once it carries its Work lane. */
const laned = (id: string, lane: string, extra: Record<string, unknown> = {}): TaskView =>
  boardTask(id, { lane, badges: [], effectiveTopic: null, ...extra });

const make = (stage: string, extra: Record<string, unknown> = {}) => ({ work: { kind: 'make', stage }, ...extra });

const data = (tasks: TaskView[], extra: Partial<BoardMachineData> = {}): BoardMachineData => ({
  daemonId: laptop.daemonId,
  machine: 'laptop',
  version: '5.0.0',
  cards: tasks,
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

  it('keeps a task under the Work lane it stands in', () => {
    const task = laned('F1', 'doing', { laneId: 'doing' });
    expect(taskMatchesQuery(task, query(['doing']))).toBe(true);
    expect(taskMatchesQuery(task, query(['new']))).toBe(false);
  });

  it('judges a task its daemon names no lane for by whether it is dropped, against the state asked', () => {
    // Arrange — an older daemon's answer carries no lane
    const unlaned = { ...laned('F1', 'doing'), lane: undefined } as unknown as TaskView;
    const dropped = {
      ...unlaned,
      id: 'F2',
      dropped: { reason: 'no', at: NOW_ISO, by: { kind: 'owner' } },
    } as unknown as TaskView;
    const asking = (state: 'dropped' | 'all') => ({ ...toServerQuery(NO_BOARD_FILTERS), state });

    // Act / Assert
    expect(taskMatchesQuery(unlaned, asking('dropped'))).toBe(false);
    expect(taskMatchesQuery(dropped, asking('dropped'))).toBe(true);
    expect(taskMatchesQuery(unlaned, asking('all'))).toBe(true);
  });
});

describe('a Work board', () => {
  it('draws the nine fixed lanes in board order, empty ones too', () => {
    const model = mergeBoardAt([data([laned('F1', 'doing')])], NO_BOARD_FILTERS);
    expect(model.groups[0]?.lanes.map(lane => lane.name)).toEqual([
      'Triage',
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
  });

  it('places a task by the lane the daemon says', () => {
    const model = mergeBoardAt(
      [
        data([
          laned('F1', 'spec', make('spec', { laneId: 'spec' })),
          laned('F2', 'proving', { laneId: 'proving' }),
          laned('F3', 'parked', { laneId: 'parked' }),
        ]),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(model, 'spec')?.cards.map(task => task.task.id)).toEqual(['F1']);
    expect(laneOf(model, 'proving')?.cards.map(task => task.task.id)).toEqual(['F2']);
    expect(laneOf(model, 'parked')?.cards.map(task => task.task.id)).toEqual(['F3']);
    expect(laneOf(model, 'doing')?.cards).toEqual([]);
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
      'Triage',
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
      [
        data([
          laned('F1', 'doing', { laneId: 'doing', lane: 'doing' }),
          laned('F2', 'doing', { laneId: 'doing', lane: 'doing' }),
        ]),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(model, 'doing')?.total).toBe(2);
    expect(laneOf(model, 'doing')?.more).toBe(false);

    const paged = mergeBoardAt(
      [
        data(
          [
            laned('F1', 'doing', { laneId: 'doing', lane: 'doing' }),
            laned('F2', 'doing', { laneId: 'doing', lane: 'doing' }),
          ],
          {
            laneCounts: new Map([
              [
                PROJECT,
                new Map([
                  ['doing', 7],
                  ['new', 3],
                ]),
              ],
            ]),
            moreLanes: new Set([laneKeyOf(PROJECT, 'doing')]),
            // Both lanes were read; Todo came back empty (the page's filters left nothing) and has no more pages.
            readLanes: new Set([laneKeyOf(PROJECT, 'doing'), laneKeyOf(PROJECT, 'new')]),
          },
        ),
      ],
      NO_BOARD_FILTERS,
    );
    // 2 read + 5 unread in the page that feeds Doing; Todo was read and has no more pages, so Triage is what it shows.
    expect(laneOf(paged, 'doing')?.total).toBe(7);
    expect(laneOf(paged, 'doing')?.more).toBe(true);
    expect(laneOf(paged, 'new')?.total).toBe(0);
    expect(laneOf(paged, 'new')?.more).toBe(false);
  });

  it('counts a lane nothing read at its full daemon count (a phone reading one lane)', () => {
    const phone = (readLanes: ReadonlySet<string> | undefined) =>
      mergeBoardAt(
        [
          data([laned('F1', 'doing', { laneId: 'doing', lane: 'doing' })], {
            laneCounts: new Map([
              [
                PROJECT,
                new Map([
                  ['doing', 1],
                  ['new', 3],
                ]),
              ],
            ]),
            ...(readLanes === undefined ? {} : { readLanes }),
          }),
        ],
        NO_BOARD_FILTERS,
      );
    // Only the Doing page was read: the Triage chip still says what the daemon holds, with or without the read set.
    for (const model of [phone(new Set([laneKeyOf(PROJECT, 'doing')])), phone(undefined)]) {
      const chips = phoneLanes(model.groups[0] as never, true);
      expect(chips.find(chip => chip.id === 'new')?.count).toBe(3);
      expect(chips.find(chip => chip.id === 'doing')?.count).toBe(1);
      expect(laneOf(model, 'new')?.more).toBe(false);
    }
    // A lane that WAS read and came back empty adds nothing above what it shows.
    const read = phone(new Set([laneKeyOf(PROJECT, 'doing'), laneKeyOf(PROJECT, 'new')]));
    expect(laneOf(read, 'new')?.total).toBe(0);
  });

  it('does not count a task twice that arrived live into a lane nothing read: 3 live cards and a count of 3 make 3', () => {
    const live = ['F1', 'F2', 'F3'].map(id => laned(id, 'new', { laneId: 'new', lane: 'new' }));
    const model = mergeBoardAt(
      [
        data(live, {
          laneCounts: new Map([[PROJECT, new Map([['new', 3]])]]),
          readLanes: new Set([laneKeyOf(PROJECT, 'doing')]),
        }),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(model, 'new')?.total).toBe(3);
    // And with more still to read behind them the number stays the daemon's: 3 live of 10.
    const behind = mergeBoardAt(
      [
        data(live, {
          laneCounts: new Map([[PROJECT, new Map([['new', 10]])]]),
          readLanes: new Set([laneKeyOf(PROJECT, 'doing')]),
        }),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(behind, 'new')?.total).toBe(10);
  });

  it('says a lane with a page unread whose daemon count is not known has an unknown count', () => {
    const cards = [laned('F1', 'new', { laneId: 'new', lane: 'new' })];
    const unknown = mergeBoardAt(
      [
        data(cards, {
          moreLanes: new Set([laneKeyOf(PROJECT, 'new')]),
          readLanes: new Set([laneKeyOf(PROJECT, 'new')]),
        }),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(unknown, 'new')?.countUnknown).toBe(true);
    const counted = mergeBoardAt(
      [
        data(cards, {
          laneCounts: new Map([[PROJECT, new Map([['new', 30]])]]),
          moreLanes: new Set([laneKeyOf(PROJECT, 'new')]),
          readLanes: new Set([laneKeyOf(PROJECT, 'new')]),
        }),
      ],
      NO_BOARD_FILTERS,
    );
    expect(laneOf(counted, 'new')?.countUnknown).toBeUndefined();
    expect(laneOf(counted, 'new')?.total).toBe(30);
  });

  it('applies the lane filter by Work lane id or name', () => {
    const task = laned('F1', 'doing', { laneId: 'doing', lane: 'doing' });
    expect(inLane('doing', task)).toBe(true);
    expect(inLane('Doing', task)).toBe(true);
    expect(inLane('built', task)).toBe(false);
    expect(inLane('Ready', task)).toBe(false);
    const model = mergeBoardAt([data([task, laned('F2', 'ready')])], { ...NO_BOARD_FILTERS, lane: 'Doing' });
    expect(model.cards.map(card => card.task.id)).toEqual(['F1']);
  });

  it('reads a Work lane category', () => {
    expect(categoryOfWorkLane(undefined)).toBeNull();
    expect(categoryOfWorkLane('done')).toBe('closed');
    const query = toServerQuery({ ...NO_BOARD_FILTERS, state: 'open' });
    const done = laned('F1', 'done', { laneId: 'done' });
    expect(taskMatchesQuery(done, query)).toBe(false);
    expect(taskMatchesQuery(laned('F2', 'doing', { laneId: 'doing' }), query)).toBe(true);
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
    expect(segments[1]).toMatchObject({ text: 'Make', tone: 'accent' });
    expect(segments[2]).toMatchObject({ text: 'work' });
  });

  it('says where the work of an answered Discovery goes on, never plain done, for as long as a task that came from it is open', () => {
    const ended = (open: number, next: readonly string[]) =>
      taskSegments(
        laned('F1', 'done', { work: { kind: 'find-out', stage: 'done', next }, goesOn: { open, total: next.length } }),
        { names, now: NOW, category: 'closed', machine: null },
      ).find(segment => segment.key === 'stage')?.text;
    expect(ended(1, ['F13'])).toBe('Goes on in &F13');
    expect(ended(2, ['F13', 'F14', 'F15'])).toBe('Goes on in 2 tasks');
    expect(ended(1, ['F13', 'F14'])).toBe('Goes on in 1 task');
    expect(ended(0, ['F13'])).toBe('done');
  });

  it('says "Discovery" once for a Discovery at the stage of that name', () => {
    const task = laned('F1', 'doing', { work: { kind: 'find-out', stage: 'discovery' } });
    const texts = taskSegments(task, { names, now: NOW, category: 'active', machine: null }).map(({ text }) => text);
    expect(texts.filter(text => text.toLowerCase() === 'discovery')).toEqual(['Discovery']);
  });

  it('says "Discovery" for a find-out task and keeps a stalled task\'s stage', () => {
    const task = laned('F1', 'ready', { work: { kind: 'find-out', stage: 'stalled' }, badges: ['stalled'] });
    const segments = taskSegments(task, { names, now: NOW, category: 'backlog', machine: null });
    expect(segments.find(segment => segment.key === 'kind')?.text).toBe('Discovery');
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

  it('adds nothing to a task with no badges', () => {
    expect(segmentsOf(laned('F1', 'new'))).toEqual(['ref', 'kind', 'stage', 'activity', 'people']);
  });
});
