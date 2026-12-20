/** W4 composition: the existing indexed board read and roster feed a pure join preview. */
import type { Task, TaskId } from '../contract/index.ts';
import type { BoardStore } from './lib/board/ports.ts';
import { openWorking } from './lib/board/working-index.ts';
import { WorkJoinRead } from './lib/work/join-read.ts';
import type { JoinTrains } from './lib/work/join.ts';
import { joinTrainsOf } from './lib/work/join-trains.ts';
import { UNIT_READ_STAGES } from './lib/work/units.ts';

interface WorkJoinNeeds {
  readonly store: Pick<BoardStore, 'read' | 'get' | 'many' | 'childrenOf' | 'workAt'>;
  readonly running: () => Promise<ReadonlySet<string>>;
  readonly now: () => string;
  readonly trains?: (tasks: readonly Task[]) => JoinTrains;
}

export const workJoinRead = (needs: WorkJoinNeeds): WorkJoinRead =>
  new WorkJoinRead({
    tasks: async (intent: TaskId): Promise<readonly Task[]> => {
      const [open, eligible] = await Promise.all([openWorking(needs.store), needs.store.workAt(UNIT_READ_STAGES)]);
      const tasks = [...new Map([...open.cards, ...eligible].map(task => [task.id, task])).values()];
      const root = tasks.find(task => task.id === intent) ?? (await needs.store.get(intent));
      if (root === undefined) return tasks;
      return [...tasks.filter(task => task.id !== intent), root];
    },
    running: needs.running,
    now: needs.now,
    trains: needs.trains ?? joinTrainsOf,
  });
