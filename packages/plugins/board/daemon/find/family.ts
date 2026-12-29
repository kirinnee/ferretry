/**
 * A TASK WITH ALL THAT HANGS BELOW IT, AND THE TASKS OF SOME FERRETS (`BoardApi.family`, `BoardApi.tasksOf`): what a plugin that adds up
 * the time of a task reads. Pages of the parent index and of the owner and assignee indexes, never the whole board, and at most
 * {@link TASK_FAMILY_LIMIT} tasks; what the limit left out is said (`cut`), never dropped silently.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  type BoardProjectId,
  type Task,
  type TaskFamily,
  type TaskId,
  TASK_FAMILY_LIMIT,
  type TasksRead,
} from '../../contract/index.ts';
import type { BoardStore, LanePageCursor } from '../lib/board/index.ts';

const PAGE = 50;
/** The store takes at most this many names in one read (`ferretPage`). */
const NAMES = 32;

type Store = Pick<BoardStore, 'get' | 'childPage' | 'ferretPage' | 'lanePage'>;
type Page = (after: TaskId | undefined) => Promise<{ readonly cards: readonly Task[]; readonly next: TaskId | null }>;

/** Every page of one listing into `found`, by id; answers whether the limit left some out. */
const collect = async (page: Page, found: Map<string, Task>): Promise<boolean> => {
  let after: TaskId | undefined;
  for (;;) {
    const read = await page(after);
    for (const task of read.cards) {
      if (found.has(task.id)) continue;
      if (found.size >= TASK_FAMILY_LIMIT) return true;
      found.set(task.id, task);
    }
    if (read.next === null) return false;
    after = read.next;
  }
};

export const familyReads = (
  store: Store,
): {
  readonly family: (id: TaskId) => Promise<TaskFamily | undefined>;
  readonly tasksOf: (ferrets: readonly FerretId[]) => Promise<TasksRead>;
  readonly doneSince: (project: BoardProjectId, from: number) => Promise<TasksRead>;
} => ({
  family: async id => {
    const task = await store.get(id, { tail: 1 });
    if (task === undefined) return undefined;
    const found = new Map<string, Task>([[task.id, task]]);
    let cut = false;
    // A map keeps its order and is walked while it grows: a child found is asked for its own children in turn.
    for (const parent of found.keys()) {
      cut = await collect(
        async after =>
          await store.childPage(parent as TaskId, { limit: PAGE, tail: 1, ...(after === undefined ? {} : { after }) }),
        found,
      );
      if (cut) break;
    }
    return { task, below: [...found.values()].slice(1), cut };
  },
  tasksOf: async ferrets => {
    const names = [...new Set<string>(ferrets)];
    const found = new Map<string, Task>();
    let cut = false;
    for (let from = 0; from < names.length && !cut; from += NAMES)
      cut = await collect(
        async after =>
          await store.ferretPage(names.slice(from, from + NAMES), {
            limit: PAGE,
            tail: 1,
            ...(after === undefined ? {} : { after }),
          }),
        found,
      );
    return { tasks: [...found.values()], cut };
  },
  doneSince: async (project, from) => {
    const tasks: Task[] = [];
    let after: LanePageCursor | undefined;
    for (;;) {
      const page = await store.lanePage(
        { project, category: 'closed', lane: 'done' },
        { limit: PAGE, tail: 1, ...(after === undefined ? {} : { after }) },
      );
      for (const task of page.cards) {
        if (Date.parse(task.history.at(-1)?.at ?? task.createdAt) < from) continue;
        if (tasks.length >= TASK_FAMILY_LIMIT) return { tasks, cut: true };
        tasks.push(task);
      }
      // Tasks put in order by hand come first, the rest by their last write: once one of the rest lies in the past, so does all behind it.
      const past = page.cards.at(-1)?.order === null && page.next !== null && Date.parse(page.next.updatedAt) < from;
      if (page.next === null || past) return { tasks, cut: false };
      after = page.next;
    }
  },
});
