/**
 * The reads the daemon's own automation makes of the board: whole or partial snapshots of stored cards with the lanes of
 * the boards they are on, and the sweep's derived views. Nothing here writes. Each read asks the store for no more than
 * it needs (the named cards, one card's neighbourhood, the open board, or every card only when a caller says so).
 */
import type { BoardProjectId, Task, TaskId, TaskView } from '../../../contract/index.ts';
import { gatherDerivation, type SweepScope, sweepViews } from './derive.ts';
import { BoardIndex, type LaneSets, taskCategory } from './graph.ts';
import type { BoardScope, BoardSnapshot, BoardStore } from './ports.ts';
import { compareViews, isOpenOnBoard } from './query.ts';
import { listedIndex, openWorking } from './working-index.ts';

/** Stored tasks with the lanes of every board they are on. */
export interface Snapshot {
  readonly cards: readonly Task[];
  readonly laneSets: LaneSets;
}

type ReadPorts = Parameters<typeof gatherDerivation>[3] & {
  readonly store: BoardStore;
  readonly machineId: () => string | undefined;
};

export class BoardReads {
  constructor(
    private readonly ports: ReadPorts,
    private readonly laneSetsOf: (projects: readonly BoardProjectId[]) => Promise<LaneSets>,
  ) {}

  /** Every readable task, as stored (`scope` narrows it), with each board's lanes: one store read, nothing derived. */
  async snapshot(scope: BoardScope = 'all'): Promise<Snapshot> {
    return await this.withLanes((await this.ports.store.read(scope)).cards);
  }

  /** The named tasks that exist, with their boards' lanes: one indexed read each, never a scan. */
  async snapshotOf(ids: readonly TaskId[]): Promise<Snapshot> {
    return await this.withLanes(await this.ports.store.many(ids));
  }

  /** The index a read of these listed tasks derives from: parents the list lacks (archived ones) are in it, never in the list. */
  async indexOf(cards: readonly Task[], open: boolean): Promise<BoardIndex> {
    return await listedIndex(this.ports, cards, open);
  }

  /** A task with its ancestors, live descendants and dependency neighbours, and their lanes. */
  async snapshotAround(id: TaskId): Promise<Snapshot> {
    return await this.withLanes(await this.ports.store.neighbourhood(id));
  }

  /**
   * The views a sweep reads (the open tasks, or one ferret's), with every board's lanes (see {@link sweepViews}) and the
   * stored `cards` they were derived from, so a caller that needs both reads the board once.
   */
  async sweepBoard(
    signal?: AbortSignal,
    scope: SweepScope = 'open',
  ): Promise<{ readonly views: readonly TaskView[] } & Snapshot & Pick<BoardSnapshot, 'quarantined'>> {
    const snapshot = scope === 'open' ? await openWorking(this.ports.store) : await this.ports.store.read();
    const { cards } = snapshot;
    const laneSets = await this.laneSetsOf(cards.map(task => task.projectId));
    const index = await this.indexOf(cards, scope === 'open');
    return {
      views: await sweepViews(cards, index, laneSets, scope, this.ports, signal),
      laneSets,
      cards,
      quarantined: snapshot.quarantined,
    };
  }

  /** Every open orphaned task in board order, with every board's lanes: `sweepBoard`'s one read, narrowed. */
  async orphanedCards(): Promise<{ readonly views: readonly TaskView[]; readonly laneSets: LaneSets }> {
    const { views, laneSets } = await this.sweepBoard();
    const orphaned = views
      .filter(
        view => view.activity === 'orphaned' && isOpenOnBoard(taskCategory(view, laneSets), view.dropped !== null),
      )
      .sort(compareViews);
    return { views: orphaned, laneSets };
  }

  private async withLanes(cards: readonly Task[]): Promise<Snapshot> {
    return { cards, laneSets: await this.laneSetsOf(cards.map(task => task.projectId)) };
  }
}
