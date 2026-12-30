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
import type { BoardStore, DonePageCursor } from '../lib/board/index.ts';

const PAGE = 50;
/** The store takes at most this many names in one read (`ferretPage`). */
const NAMES = 32;

type Store = Pick<BoardStore, 'get' | 'childPage' | 'ferretPage' | 'donePage'>;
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
  readonly family: (id: TaskId, options?: { readonly gone?: boolean }) => Promise<TaskFamily | undefined>;
  readonly tasksOf: (
    ferrets: readonly FerretId[],
    options?: { readonly gone?: { readonly from: number; readonly to: number } },
  ) => Promise<TasksRead>;
  readonly doneSince: (project: BoardProjectId, from: number) => Promise<TasksRead>;
} => ({
  family: async (id, options = {}) => {
    const task = await store.get(id, { tail: 1 });
    if (task === undefined) return undefined;
    const found = new Map<string, Task>([[task.id, task]]);
    let cut = false;
    // A map keeps its order and is walked while it grows: a child found is asked for its own children in turn.
    for (const parent of found.keys()) {
      cut = await collect(
        async after =>
          await store.childPage(parent as TaskId, {
            ...options,
            limit: PAGE,
            tail: 1,
            ...(after === undefined ? {} : { after }),
          }),
        found,
      );
      if (cut) break;
    }
    return { task, below: [...found.values()].slice(1), cut };
  },
  tasksOf: async (ferrets, { gone } = {}) => {
    const instant = (ms: number): string => new Date(ms).toISOString();
    const during = gone === undefined ? {} : { gone: { from: instant(gone.from), to: instant(gone.to) } };
    const names = [...new Set<string>(ferrets)];
    const found = new Map<string, Task>();
    let cut = false;
    for (let from = 0; from < names.length && !cut; from += NAMES)
      cut = await collect(
        async after =>
          await store.ferretPage(names.slice(from, from + NAMES), {
            ...during,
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
    const since = new Date(from).toISOString();
    let after: DonePageCursor | undefined;
    for (;;) {
      const page = await store.donePage(project, {
        since,
        limit: PAGE,
        tail: 1,
        ...(after === undefined ? {} : { after }),
      });
      tasks.push(...page.cards);
      if (page.next === null) return { tasks, cut: false };
      if (tasks.length >= TASK_FAMILY_LIMIT) return { tasks, cut: true };
      after = page.next;
    }
  },
});
