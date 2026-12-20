/** W4 composition: the existing indexed board read and roster feed a pure join preview. */
import type { TaskId } from '../contract/index.ts';
import type { BoardStore, LaneSetSource } from './lib/board/ports.ts';
import { BoardIndex, type LaneSets } from './lib/board/graph.ts';
import { openWorking } from './lib/board/working-index.ts';
import { WorkJoinRead } from './lib/work/join-read.ts';
import type { JoinTrains } from './lib/work/join.ts';
import { joinTrainsOf } from './lib/work/join-trains.ts';
import { UNIT_READ_STAGES } from './lib/work/units.ts';
import type { TrainBoard } from './lib/work/trains-read.ts';

interface WorkJoinNeeds {
  readonly store: Pick<BoardStore, 'read' | 'get' | 'many' | 'childrenOf' | 'workAt'>;
  readonly lanes: Pick<LaneSetSource, 'laneSet'>;
  readonly machineId: () => string | undefined;
  readonly running: () => Promise<ReadonlySet<string>>;
  readonly now: () => string;
  readonly trains?: (board: TrainBoard) => JoinTrains;
}

export const workJoinRead = (needs: WorkJoinNeeds): WorkJoinRead =>
  new WorkJoinRead({
    board: async (intent: TaskId): Promise<TrainBoard> => {
      const [open, eligible] = await Promise.all([openWorking(needs.store), needs.store.workAt(UNIT_READ_STAGES)]);
      const tasks = [...new Map([...open.cards, ...eligible].map(task => [task.id, task])).values()];
      const root = tasks.find(task => task.id === intent) ?? (await needs.store.get(intent));
      const listed = root === undefined ? tasks : [...tasks.filter(task => task.id !== intent), root];
      // Listings summarize specs. Read their complete stored facts before W3 resolves stacks from spec text.
      const full = new Map(
        (
          await Promise.all(
            listed.filter(task => task.work?.spec !== undefined).map(async task => await needs.store.get(task.id)),
          )
        ).flatMap(task => (task === undefined ? [] : [[task.id, task] as const])),
      );
      const cards = listed.map(task => full.get(task.id) ?? task);
      const found = await Promise.all(
        [...new Set(cards.map(task => task.projectId))].map(
          async project => [project, await needs.lanes.laneSet(project)] as const,
        ),
      );
      const laneSets: LaneSets = new Map(
        found.flatMap(([project, lanes]) => (lanes === null ? [] : [[project, lanes]])),
      );
      return {
        index: new BoardIndex(cards, needs.machineId() ?? cards[0]?.machineId ?? ''),
        laneSets,
        unreadable: open.quarantined.map(task => task.id),
      };
    },
    running: needs.running,
    now: needs.now,
    trains: needs.trains ?? joinTrainsOf,
  });
