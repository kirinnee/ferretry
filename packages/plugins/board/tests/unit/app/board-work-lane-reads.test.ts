import { describe, expect, it } from 'bun:test';
import { NO_BOARD_FILTERS, laneKeyOf, mergeBoard, toServerQuery } from '../../../app/lib/board-model.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { phoneLanes } from '../../../app/lib/board-phone.ts';
import { boardTask, fakeDaemon, fakeEnvironment, fakePort, flush, laptop, PROJECT } from './board-support.ts';

/**
 * A Work lane is a column of several stored lanes: its own id AND every old lane whose category maps to it. Every task on a
 * machine that never wrote `work` is stored under an old lane, so a read, a "Show more" and a phone chip all have to
 * reach the old lanes through the column, not only the lane that shares its id.
 */
const legacy = (id: string, stored: string, lane: string, extra: Record<string, unknown> = {}) =>
  boardTask(id, { laneId: stored, lane, badges: [], ...extra });

const watchOf = (daemon: ReturnType<typeof fakeDaemon>, query = toServerQuery(NO_BOARD_FILTERS)) => {
  const port = fakePort({ ...daemon.port });
  const store = new DaemonBoardStore(port, fakeEnvironment());
  const { key } = store.watch(query, [laptop]);
  return {
    store,
    key,
    port,
    slice: () => store.view(key)?.slices.get(laptop.daemonId),
    ids: () => [...(store.view(key)?.slices.get(laptop.daemonId)?.cards.keys() ?? [])].sort(),
  };
};

describe('Show more on a Work column fed by an old lane', () => {
  it('reads the next page of the old lane that feeds Doing', async () => {
    const daemon = fakeDaemon(
      Array.from({ length: 5 }, (_, i) => legacy(`F${i + 1}`, 'implement', 'doing')),
      { pageSize: 2 },
    );
    const view = watchOf(daemon);
    await flush();
    expect(view.ids()).toHaveLength(2);
    // BoardPage hands the COLUMN id (a Work lane id) to the store.
    await view.store.loadMore(view.key, laptop.daemonId, PROJECT, 'doing');
    expect(view.ids()).toHaveLength(4);
    await view.store.loadMore(view.key, laptop.daemonId, PROJECT, 'doing');
    expect(view.ids()).toHaveLength(5);
  });

  it('reads the next page of the old closed lane that feeds Done, in the closed view', async () => {
    const daemon = fakeDaemon(
      Array.from({ length: 5 }, (_, i) => legacy(`F${i + 1}`, 'closed', 'done')),
      { pageSize: 2 },
    );
    const view = watchOf(daemon, { ...toServerQuery(NO_BOARD_FILTERS), state: 'closed' });
    await flush();
    expect(view.ids()).toHaveLength(2);
    await view.store.loadMore(view.key, laptop.daemonId, PROJECT, 'done');
    expect(view.ids()).toHaveLength(4);
  });

  it('pages every stored lane that feeds the column at once, and no other lane', async () => {
    const daemon = fakeDaemon(
      [
        ...Array.from({ length: 3 }, (_, i) => legacy(`F${i + 1}`, 'implement', 'doing')),
        ...Array.from({ length: 3 }, (_, i) => legacy(`F${i + 4}`, 'todo', 'new')),
      ],
      { pageSize: 2 },
    );
    const view = watchOf(daemon);
    await flush();
    expect(view.ids()).toHaveLength(4);
    await view.store.loadMore(view.key, laptop.daemonId, PROJECT, 'doing');
    expect(view.ids()).toEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
  });
});

describe('a phone reading one Work lane', () => {
  it('reads the old lanes that feed it, so a legacy task shows under its chip', async () => {
    const daemon = fakeDaemon([
      legacy('F1', 'implement', 'doing'),
      boardTask('F2', { laneId: 'doing', lane: 'doing', badges: [], work: { kind: 'make', stage: 'work' } }),
      legacy('F3', 'todo', 'new'),
    ]);
    const view = watchOf(daemon, { ...toServerQuery(NO_BOARD_FILTERS), laneIds: ['doing'] });
    await flush();
    expect(view.ids()).toEqual(['F1', 'F2']);
    expect(view.slice()?.readLanes.has(laneKeyOf(PROJECT, 'implement'))).toBe(true);
    expect(view.slice()?.readLanes.has(laneKeyOf(PROJECT, 'todo'))).toBe(false);
  });

  it('counts the lanes it did not read from the daemon, through the store end to end', async () => {
    const daemon = fakeDaemon([
      legacy('F1', 'implement', 'doing'),
      legacy('F2', 'todo', 'new'),
      legacy('F3', 'todo', 'new'),
      legacy('F4', 'todo', 'new'),
    ]);
    const view = watchOf(daemon, { ...toServerQuery(NO_BOARD_FILTERS), laneIds: ['doing'] });
    await flush();
    const slice = view.slice();
    if (slice === undefined) throw new Error('no slice');
    const model = mergeBoard(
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
          moreLanes: slice.moreLanes,
          readLanes: slice.readLanes,
        },
      ],
      NO_BOARD_FILTERS,
      Date.now(),
    );
    const chips = phoneLanes(model.groups[0] as never, true);
    expect(chips.find(chip => chip.id === 'doing')?.count).toBe(1);
    expect(chips.find(chip => chip.id === 'new')?.count).toBe(3);
  });
});
