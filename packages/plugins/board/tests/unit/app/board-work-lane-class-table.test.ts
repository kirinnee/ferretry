import { describe, expect, it } from 'bun:test';
import { NO_BOARD_FILTERS, mergeBoard, toServerQuery } from '../../../app/lib/board-model.ts';
import { phoneLanes } from '../../../app/lib/board-phone.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { boardTask, fakeDaemon, fakeEnvironment, fakePort, flush, laptop, PROJECT } from './board-support.ts';

/**
 * THE CLASS, AS A TABLE: every mix of stored lane (an open old lane, the closed old lane, a Work lane id), snoozed (yes/no)
 * and dropped (yes/no), in each state filter. For each state the laptop and every phone chip must show the same cards, the
 * same count on EVERY chip of the strip, and the same "Show more" results, at a page size that holds everything and at a
 * page size of one. A dropped task reads as Done wherever it is stored, so a chip that did not read a lane still counts its
 * dropped tasks (the daemon counts them apart from the lane's open count).
 */
const DROPPED = { at: '2026-12-01T00:00:00.000Z', reason: 'no' };
const snooze = (laneId: string) => ({ until: '2099-01-01T00:00:00.000Z', laneId });
type Task = ReturnType<typeof boardTask>;
const TASKS: readonly Task[] = [
  boardTask('F1', { laneId: 'implement', lane: 'doing', badges: [] }),
  boardTask('F2', { laneId: 'implement', lane: 'parked', badges: [], snoozed: snooze('implement') }),
  boardTask('F3', { laneId: 'closed', lane: 'done', badges: [] }),
  boardTask('F4', { laneId: 'closed', lane: 'done', badges: [], snoozed: snooze('closed') }),
  boardTask('F5', { laneId: 'implement', lane: 'done', badges: [], dropped: DROPPED }),
  boardTask('F6', { laneId: 'implement', lane: 'done', badges: [], dropped: DROPPED, snoozed: snooze('implement') }),
  boardTask('F7', { laneId: 'closed', lane: 'done', badges: [], dropped: DROPPED }),
  boardTask('F8', { laneId: 'todo', lane: 'new', badges: [] }),
  boardTask('F9', { laneId: 'todo', lane: 'parked', badges: [], snoozed: snooze('todo') }),
  boardTask('F10', { laneId: 'doing', lane: 'doing', badges: [] }),
  boardTask('F11', { laneId: 'done', lane: 'done', badges: [] }),
  boardTask('F12', { laneId: 'doing', lane: 'done', badges: [], dropped: DROPPED }),
];
type State = 'open' | 'closed' | 'dropped' | 'all';
const STATES: State[] = ['open', 'closed', 'dropped', 'all'];
const LANES: string[] = ['new', 'doing', 'done', 'parked'];
const CLOSED_LANES = ['closed', 'done'];

const shownIn = (state: State): readonly Task[] =>
  TASKS.filter(task => {
    if (state === 'all') return true;
    if (state === 'dropped') return task.dropped !== null;
    if (task.dropped !== null) return false;
    return CLOSED_LANES.includes(task.laneId) === (state === 'closed');
  });
const wanted = (state: State, lane: string): string[] =>
  shownIn(state)
    .filter(task => task.lane === lane)
    .map(task => task.id)
    .sort();

interface Answer {
  readonly ids: (lane: string) => string[];
  readonly counts: Readonly<Record<string, number>>;
  /** Whether the board drew a group: a read that brought no task draws none (a known gap, noted for the E16 part). */
  readonly drawn: boolean;
}

/** Reads the board as the page does (one lane, or all of them), then pages `drain` to its end before reading the answer. */
const answer = async (state: State, laneIds: readonly string[] | undefined, pageSize: number, drain?: string) => {
  const filters = { ...NO_BOARD_FILTERS, state };
  const store = new DaemonBoardStore(fakePort({ ...fakeDaemon(TASKS, { pageSize }).port }), fakeEnvironment());
  const query = { ...toServerQuery(filters), ...(laneIds === undefined ? {} : { laneIds: [...laneIds] }) };
  const { key } = store.watch(query, [laptop]);
  await flush();
  for (let page = 0; drain !== undefined && page < 20; page += 1) {
    await store.loadMore(key, laptop.daemonId, PROJECT, drain);
    await flush();
  }
  const slice = store.view(key)?.slices.get(laptop.daemonId);
  if (slice === undefined) throw new Error('no slice');
  const group = mergeBoard(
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
  ).groups[0];
  const ids = (lane: string) =>
    (group?.lanes.find(candidate => candidate.id === lane)?.cards.map(card => card.task.id) ?? []).sort();
  const counts = Object.fromEntries((group === undefined ? [] : phoneLanes(group, false)).map(c => [c.id, c.count]));
  return { ids, counts, drawn: group !== undefined } satisfies Answer;
};

const countsWanted = (state: State) => Object.fromEntries(LANES.map(lane => [lane, wanted(state, lane).length]));
const countsOf = (counts: Readonly<Record<string, number>>) =>
  Object.fromEntries(LANES.map(lane => [lane, counts[lane] ?? 0]));

describe.each(STATES)('every stored-lane x snoozed x dropped mix, State: %s', state => {
  describe.each([50, 1])('page size %d', size => {
    it('the laptop shows the right cards and counts on every column', async () => {
      const { ids, counts } = await answer(state, undefined, size);
      // At a page of one a column shows what was read; its count is still the whole.
      expect(countsOf(counts)).toEqual(countsWanted(state));
      if (size === 50) for (const lane of LANES) expect(ids(lane)).toEqual(wanted(state, lane));
    });

    it.each(LANES)('Show more on %s on the laptop reaches every card of that column', async lane => {
      const { ids } = await answer(state, undefined, size, lane);
      expect(ids(lane)).toEqual(wanted(state, lane));
    });

    it.each(LANES)('a phone on the %s chip counts every chip right and shows its own cards', async chip => {
      const { ids, counts, drawn } = await answer(state, [chip], size);
      // The one gap: a chip with nothing to show under this state, and no task of another lane read with it, draws no strip.
      if (!drawn) return expect(wanted(state, chip)).toEqual([]);
      expect(countsOf(counts)).toEqual(countsWanted(state));
      if (size === 50) expect(ids(chip)).toEqual(wanted(state, chip));
    });

    it.each(LANES)('Show more on the %s chip of a phone reaches every card of that chip', async chip => {
      const { ids, counts, drawn } = await answer(state, [chip], size, chip);
      if (!drawn) return expect(wanted(state, chip)).toEqual([]);
      expect(ids(chip)).toEqual(wanted(state, chip));
      expect(countsOf(counts)).toEqual(countsWanted(state));
    });
  });
});
