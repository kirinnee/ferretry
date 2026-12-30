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
import type { BoardStore, DonePageCursor, TaskPage } from '../lib/board/index.ts';

const PAGE = 50;
/** The store takes at most this many names in one read (`ferretPage`). */
const NAMES = 32;

type Store = Pick<BoardStore, 'get' | 'childPage' | 'ferretPage' | 'donePage'>;
type Page = (after: TaskId | undefined) => Promise<TaskPage<TaskId>>;

/** What was found so far, by id, and what could not be read. */
class Found {
  readonly tasks = new Map<string, Task>();
  cut = false;
  #unread = 0;

  /** Every page of one listing, until the limit. */
  async collect(page: Page): Promise<void> {
    let after: TaskId | undefined;
    for (;;) {
      const read = await page(after);
      this.#unread += read.unread ?? 0;
      for (const task of read.cards) {
        if (this.tasks.has(task.id)) continue;
        if (this.tasks.size >= TASK_FAMILY_LIMIT) {
          this.cut = true;
          return;
        }
        this.tasks.set(task.id, task);
      }
      if (read.next === null) return;
      after = read.next;
    }
  }

  get rest(): { readonly cut: boolean; readonly unread?: number } {
    return { cut: this.cut, ...(this.#unread === 0 ? {} : { unread: this.#unread }) };
  }
}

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
    const found = new Found();
    found.tasks.set(task.id, task);
    // A map keeps its order and is walked while it grows: a child found is asked for its own children in turn.
    for (const parent of found.tasks.keys()) {
      await found.collect(
        async after =>
          await store.childPage(parent as TaskId, {
            ...options,
            limit: PAGE,
            tail: 1,
            ...(after === undefined ? {} : { after }),
          }),
      );
      if (found.cut) break;
    }
    return { task, below: [...found.tasks.values()].slice(1), ...found.rest };
  },
  tasksOf: async (ferrets, { gone } = {}) => {
    const instant = (ms: number): string => new Date(ms).toISOString();
    const during = gone === undefined ? {} : { gone: { from: instant(gone.from), to: instant(gone.to) } };
    const names = [...new Set<string>(ferrets)];
    const found = new Found();
    for (let from = 0; from < names.length && !found.cut; from += NAMES)
      await found.collect(
        async after =>
          await store.ferretPage(names.slice(from, from + NAMES), {
            ...during,
            limit: PAGE,
            tail: 1,
            ...(after === undefined ? {} : { after }),
          }),
      );
    return { tasks: [...found.tasks.values()], ...found.rest };
  },
  doneSince: async (project, from) => {
    const tasks: Task[] = [];
    const since = new Date(from).toISOString();
    let after: DonePageCursor | undefined;
    let unread = 0;
    for (;;) {
      const page = await store.donePage(project, {
        since,
        limit: PAGE,
        tail: 1,
        ...(after === undefined ? {} : { after }),
      });
      tasks.push(...page.cards);
      unread += page.unread ?? 0;
      const rest = unread === 0 ? {} : { unread };
      if (page.next === null) return { tasks, cut: false, ...rest };
      if (tasks.length + unread >= TASK_FAMILY_LIMIT) return { tasks, cut: true, ...rest };
      after = page.next;
    }
  },
});
