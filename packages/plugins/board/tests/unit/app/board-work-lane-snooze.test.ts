import { describe, expect, it } from 'bun:test';
import { NO_BOARD_FILTERS, mergeBoard, toServerQuery } from '../../../app/lib/board-model.ts';
import { phoneLanes } from '../../../app/lib/board-phone.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { groupTaskCount } from '../../../app/lib/board-view.ts';
import { sourceCategory } from '../../../app/lib/board-work-lanes.ts';
import { boardTask, fakeDaemon, fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';

/**
 * A SNOOZED legacy task stays stored under its old lane (`implement`) while the daemon reads it as `parked`, and a state
 * filter can hide a lane the board never read. Both must leave every lane's number and "Show more" right, on the laptop
 * and on a phone that reads one lane at a time.
 */
const doing = (id: string) => boardTask(id, { laneId: 'implement', lane: 'doing', badges: [] });
const closed = (id: string) => boardTask(id, { laneId: 'closed', lane: 'done', badges: [] });
const snoozed = (id: string) =>
  boardTask(id, {
    laneId: 'implement',
    lane: 'parked',
    badges: [],
    snoozed: { until: '2099-01-01T00:00:00.000Z', laneId: 'implement' },
  });

const watchOf = (
  tasks: ReturnType<typeof boardTask>[],
  pageSize: number | undefined,
  query: ReturnType<typeof toServerQuery>,
) => {
  const daemon = fakeDaemon(tasks, pageSize === undefined ? {} : { pageSize });
  const store = new DaemonBoardStore(fakePort({ ...daemon.port }), fakeEnvironment());
  const { key } = store.watch(query, [laptop]);
  return { store, key };
};

const modelOf = (store: DaemonBoardStore, key: string, filters = NO_BOARD_FILTERS) => {
  const slice = store.view(key)?.slices.get(laptop.daemonId);
  if (slice === undefined) throw new Error('no slice');
  return mergeBoard(
    [
      {
        daemonId: laptop.daemonId,
        machine: 'laptop',
        version: slice.version,
        cards: [...slice.cards.values()],
        laneSets: slice.laneSets,
        counts: slice.counts,
        quarantined: slice.quarantined,
        laneCounts: slice.laneCounts,
        snoozedCounts: slice.snoozedCounts,
        droppedCounts: slice.droppedCounts,
        moreLanes: slice.moreLanes,
        readLanes: slice.readLanes,
      },
    ],
    filters,
    Date.now(),
  );
};

const groupOf = (model: ReturnType<typeof modelOf>) => {
  const group = model.groups[0];
  if (group === undefined) throw new Error('no group');
  return group;
};
const lane = (model: ReturnType<typeof modelOf>, id: string) => {
  const found = groupOf(model).lanes.find(candidate => candidate.id === id);
  if (found === undefined) throw new Error(`no lane ${id}`);
  return found;
};

describe('a snoozed legacy task on a phone', () => {
  it('shows under the Parked chip and not under Doing', async () => {
    const tasks = [snoozed('F1'), doing('F2')];
    const parkedView = watchOf(tasks, undefined, { ...toServerQuery(NO_BOARD_FILTERS), laneIds: ['parked'] });
    await flush();
    const parked = modelOf(parkedView.store, parkedView.key);
    expect(lane(parked, 'parked').cards.map(card => card.task.id)).toEqual(['F1']);
    expect(lane(parked, 'doing').cards.map(card => card.task.id)).not.toContain('F1');
    const doingView = watchOf(tasks, undefined, { ...toServerQuery(NO_BOARD_FILTERS), laneIds: ['doing'] });
    await flush();
    const doingModel = modelOf(doingView.store, doingView.key);
    expect(lane(doingModel, 'doing').cards.map(card => card.task.id)).toEqual(['F2']);
  });

  it('counts Parked 1 and Doing 1 on either chip', async () => {
    for (const at of ['parked', 'doing']) {
      const view = watchOf([snoozed('F1'), doing('F2')], undefined, {
        ...toServerQuery(NO_BOARD_FILTERS),
        laneIds: [at],
      });
      await flush();
      const chips = phoneLanes(groupOf(modelOf(view.store, view.key)) as never, true);
      expect({
        at,
        parked: chips.find(chip => chip.id === 'parked')?.count,
        doing: chips.find(chip => chip.id === 'doing')?.count,
      }).toEqual({
        at,
        parked: 1,
        doing: 1,
      });
    }
  });
});

describe('a snoozed legacy task on the laptop', () => {
  it('counts Parked 1 and Doing 3, and Show more on Parked reaches it', async () => {
    const tasks = [doing('F1'), doing('F2'), doing('F3'), snoozed('F9')];
    const view = watchOf(tasks, 2, toServerQuery(NO_BOARD_FILTERS));
    await flush();
    const first = modelOf(view.store, view.key);
    expect(lane(first, 'doing').total).toBe(3);
    expect(lane(first, 'doing').more).toBe(true);
    expect(lane(first, 'parked').total).toBe(1);
    expect(lane(first, 'parked').more).toBe(true);
    await view.store.loadMore(view.key, laptop.daemonId, groupOf(first).projectId, 'parked');
    const next = modelOf(view.store, view.key);
    expect(lane(next, 'parked').cards.map(card => card.task.id)).toEqual(['F9']);
    expect(lane(next, 'parked').total).toBe(1);
    expect(lane(next, 'doing').total).toBe(3);
  });
});

describe('a board filtered to closed tasks', () => {
  const tasks = [doing('F1'), doing('F2'), doing('F3'), snoozed('F8'), closed('F9')];
  const closedFilters = { ...NO_BOARD_FILTERS, state: 'closed' as const };

  it('on the laptop counts no open task in an open lane, and the header counts the closed one', async () => {
    const view = watchOf(tasks, undefined, { ...toServerQuery(NO_BOARD_FILTERS), state: 'closed' });
    await flush();
    const model = modelOf(view.store, view.key, closedFilters);
    for (const id of ['new', 'ready', 'doing', 'built', 'proving', 'parked']) {
      expect({ id, total: lane(model, id).total, more: lane(model, id).more }).toEqual({ id, total: 0, more: false });
    }
    expect(lane(model, 'done').total).toBe(1);
    expect(groupTaskCount(groupOf(model), false)).toBe(1);
  });

  it('on a phone counts no open chip', async () => {
    for (const at of ['done']) {
      const view = watchOf(tasks, undefined, { ...toServerQuery(NO_BOARD_FILTERS), state: 'closed', laneIds: [at] });
      await flush();
      const chips = phoneLanes(groupOf(modelOf(view.store, view.key, closedFilters)) as never, false);
      expect({
        at,
        doing: chips.find(chip => chip.id === 'doing')?.count,
        parked: chips.find(chip => chip.id === 'parked')?.count,
        done: chips.find(chip => chip.id === 'done')?.count,
      }).toEqual({ at, doing: 0, parked: 0, done: 1 });
    }
  });
});

describe('the category a counted lane reads as', () => {
  const laneSet = { lanes: [{ id: 'implement', name: 'Implement', category: 'active' as const, staleAfter: '3d' }] };

  it('is the old lane own category, a Work lane category, or none for a lane it does not know', () => {
    expect(sourceCategory('implement', laneSet)).toBe('active');
    expect(sourceCategory('done', laneSet)).toBe('closed');
    expect(sourceCategory('doing', null)).toBe('active');
    expect(sourceCategory('sideways', laneSet)).toBeNull();
  });
});
