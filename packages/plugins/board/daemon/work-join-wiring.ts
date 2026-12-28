/** W4 composition: the existing indexed board read and roster feed a pure join preview. */
import type { Task, TaskCourse, TaskId } from '../contract/index.ts';
import type { BoardCaller, BoardStanding } from './lib/board/authority.ts';
import type { BoardStore, ProjectBoards } from './lib/board/ports.ts';
import { BoardIndex } from './lib/board/graph.ts';
import { openWorking } from './lib/board/working-index.ts';
import { repoOrdersOf } from './lib/board/merge-gate.ts';
import { WorkJoinRead } from './lib/work/join-read.ts';
import type { JoinBoard, JoinTrains } from './lib/work/join.ts';
import { readCourse } from './lib/work/course.ts';
import { joinTrainsOf } from './lib/work/join-trains.ts';
import { UNIT_READ_STAGES } from './lib/work/units.ts';

interface WorkJoinNeeds {
  readonly store: Pick<BoardStore, 'read' | 'get' | 'many' | 'childrenOf' | 'workAt'>;
  readonly projects: Pick<ProjectBoards, 'repoOrder'>;
  readonly standing: (caller: BoardCaller, task: Task) => Promise<BoardStanding>;
  readonly machineId: () => string | undefined;
  readonly running: () => Promise<ReadonlySet<string>>;
  readonly course: () => readonly TaskCourse[];
  readonly now: () => string;
  readonly trains?: JoinTrains;
}

export const workJoinRead = (needs: WorkJoinNeeds): WorkJoinRead =>
  new WorkJoinRead({
    board: async (intent: TaskId): Promise<JoinBoard> => {
      const [open, eligible] = await Promise.all([openWorking(needs.store), needs.store.workAt(UNIT_READ_STAGES)]);
      const tasks = [...new Map([...open.cards, ...eligible].map(task => [task.id, task])).values()];
      const root = tasks.find(task => task.id === intent) ?? (await needs.store.get(intent));
      const listed = root === undefined ? tasks : [...tasks.filter(task => task.id !== intent), root];
      // Listings summarize specs. Read their complete stored facts before W3 resolves stacks from spec text.
      const full = new Map(
        (
          await Promise.all(
            listed.filter(task => task.work.spec !== undefined).map(async task => await needs.store.get(task.id)),
          )
        ).flatMap(task => (task === undefined ? [] : [[task.id, task] as const])),
      );
      const cards = listed.map(task => full.get(task.id) ?? task);
      return {
        index: new BoardIndex(cards, needs.machineId() ?? cards[0]?.machineId ?? ''),
        repoOrders: await repoOrdersOf(cards, project => needs.projects.repoOrder(project)),
        unitIds: new Set(eligible.map(task => task.id)),
        unreadable: open.quarantined.map(task => task.id),
      };
    },
    running: needs.running,
    roles: readCourse(needs.course).workers,
    standing: needs.standing,
    now: needs.now,
    trains: needs.trains ?? joinTrainsOf,
  });
