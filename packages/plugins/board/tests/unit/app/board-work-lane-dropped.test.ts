import { describe, expect, it } from 'bun:test';
import { NO_BOARD_FILTERS, mergeBoard, toServerQuery } from '../../../app/lib/board-model.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { phoneLanes } from '../../../app/lib/board-phone.ts';
import { laneNamed, showsDropped } from '../../../app/lib/board-work-lanes.ts';
import { boardTask, fakeDaemon, fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';

/**
 * A DROPPED task stays stored under the old lane it was dropped from, and the daemon reads it as the Work lane `done`. So
 * while the state shows dropped tasks (`dropped` or `all`) a Done chip must read EVERY stored lane, and under `dropped` the
 * counts (which leave dropped tasks out) say nothing about what is shown: no unread lane adds its open tasks to a chip.
 */
const DROPPED = { at: '2026-12-01T00:00:00.000Z', reason: 'no' };
const dropped = (id: string, laneId: string) => boardTask(id, { laneId, lane: 'done', badges: [], dropped: DROPPED });
const open = (id: string, laneId: string, lane: string) => boardTask(id, { laneId, lane, badges: [] });
const tasks = () => [
  dropped('F1', 'implement'),
  open('F2', 'implement', 'doing'),
  open('F3', 'implement', 'doing'),
  dropped('F4', 'closed'),
  open('F5', 'review', 'built'),
];

type Lanes = { lanes: { id: string; total: number; more: boolean; cards: { task: { id: string } }[] }[] };

const read = async (state: 'dropped' | 'all', laneIds?: string[], from = tasks(), pageSize?: number) => {
  const filters = { ...NO_BOARD_FILTERS, state };
  const daemon = pageSize === undefined ? fakeDaemon(from) : fakeDaemon(from, { pageSize });
  const store = new DaemonBoardStore(fakePort({ ...daemon.port }), fakeEnvironment());
  const { key } = store.watch({ ...toServerQuery(filters), ...(laneIds === undefined ? {} : { laneIds }) }, [laptop]);
  await flush();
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
  ).groups[0] as never as Lanes;
  const idsOf = (lane: string) => group.lanes.find(l => l.id === lane)?.cards.map(card => card.task.id) ?? [];
  const chips = Object.fromEntries(phoneLanes(group as never, false).map(chip => [chip.id, chip.count]));
  return { idsOf, chips, group };
};

describe('State: dropped on the laptop and the phone', () => {
  it('the laptop shows both dropped tasks in Done, whatever lane each was dropped from', async () => {
    const { idsOf } = await read('dropped');
    expect(idsOf('done')).toEqual(['F1', 'F4']);
  });

  it('the phone Done chip reads every stored lane and shows the same two tasks', async () => {
    const { idsOf } = await read('dropped', ['done']);
    expect(idsOf('done')).toEqual(['F1', 'F4']);
  });

  it('the phone chips count no open task under dropped', async () => {
    const { chips } = await read('dropped', ['done']);
    expect(chips).toMatchObject({ doing: 0, built: 0, done: 2 });
  });

  it('a phone on another chip adds no unread lane open count under dropped', async () => {
    // Doing reads implement (and its Work lane): review is never read, and its open F5 must not appear under Built.
    const { chips, group } = await read('dropped', ['doing']);
    expect(chips).toMatchObject({ doing: 0, built: 0 });
    expect(group.lanes.find(lane => lane.id === 'built')?.total).toBe(0);
  });

  it('a lane with another page adds none of its open count under dropped', async () => {
    // implement holds two dropped and two open tasks; a page of one leaves more to read, and the open two are not among them.
    const from = [
      dropped('F1', 'implement'),
      dropped('F6', 'implement'),
      open('F2', 'implement', 'doing'),
      open('F3', 'implement', 'doing'),
    ];
    const { group } = await read('dropped', undefined, from, 1);
    expect(group.lanes.find(lane => lane.id === 'doing')?.total).toBe(0);
    expect(group.lanes.find(lane => lane.id === 'done')?.more).toBe(true);
  });

  it('the laptop and the phone agree on every chip under dropped', async () => {
    const laptopChips = (await read('dropped')).chips;
    const phoneChips = (await read('dropped', ['done'])).chips;
    expect(phoneChips).toEqual(laptopChips);
  });
});

describe('State: all on the laptop and the phone', () => {
  it('the phone Done chip reads every stored lane and shows the dropped tasks of each', async () => {
    const { idsOf } = await read('all', ['done']);
    expect(idsOf('done')).toEqual(['F1', 'F4']);
  });

  it('the phone chips count the open tasks the Done read brought in, as the laptop does', async () => {
    const laptopChips = (await read('all')).chips;
    const phoneChips = (await read('all', ['done'])).chips;
    expect(phoneChips).toEqual(laptopChips);
    expect(phoneChips).toMatchObject({ doing: 2, built: 1, done: 2 });
  });
});

describe('which stored lanes a named lane reads', () => {
  const laneSet = { lanes: [{ id: 'implement', name: 'Implement', category: 'active' as const }] };
  it('Done is read from any lane only while dropped tasks are shown', () => {
    expect(laneNamed('done', 'implement', laneSet, 'dropped')).toBe(true);
    expect(laneNamed('done', 'implement', laneSet, 'all')).toBe(true);
    expect(laneNamed('done', 'implement', laneSet, 'open')).toBe(false);
    expect(laneNamed('done', 'implement', laneSet, 'closed')).toBe(false);
  });

  it('only dropped and all show dropped tasks', () => {
    expect([showsDropped('dropped'), showsDropped('all'), showsDropped('open'), showsDropped('closed')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
