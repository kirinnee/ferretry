/**
 * THE BOARD ASKS WHOEVER TAKES PART IN A TASK (`board.course`, contract `course.ts`): the one reader of those sources. Nobody contributes:
 * no worker, nothing open, nothing held. A source that throws or answers a wrong shape is never "nothing": the question fails, and the
 * caller keeps the task where it stands.
 */
import {
  type CourseHold,
  CourseHoldSchema,
  type Task,
  type TaskCourse,
  type TaskWorker,
  TaskWorkerSchema,
} from '../../../contract/index.ts';

export interface CourseRead {
  workers(roster: ReadonlySet<string>): Promise<readonly TaskWorker[]>;
  /** Every task something still runs on. The plugins are all up before the board's clocks start, so no source means nothing runs. */
  open(): Promise<readonly string[]>;
  /** What holds this task back from `built`: the first source's word. `undefined`: nothing. */
  hold(task: Task): Promise<CourseHold | undefined>;
}

/** How long a hold may take to answer: it is asked while the task's write is open, and a source that hangs may not hang the board. */
export const HOLD_WAIT_MS = 2_000;

export const readCourse = (
  sources: () => readonly TaskCourse[],
  /** Waits that long, or until it is told to stop. Absent: a hold has all the time (tests). */
  sleep?: (ms: number, stop: AbortSignal) => Promise<void>,
): CourseRead => ({
  workers: async roster => {
    const rows: TaskWorker[] = [];
    for (const source of sources())
      for (const row of (await source.workers?.(roster)) ?? []) rows.push(TaskWorkerSchema.parse(row));
    return rows;
  },
  open: async () => {
    const ids: string[] = [];
    for (const source of sources()) ids.push(...((await source.open?.()) ?? []));
    return ids;
  },
  hold: async task => {
    const version = task.work.spec?.version;
    const asked = [{ task: task.id, ...(version === undefined ? {} : { planVersion: version }) }];
    const answer = async (): Promise<CourseHold | undefined> => {
      for (const source of sources()) {
        const hold = (await source.holds?.(asked))?.get(task.id);
        if (hold !== undefined) return CourseHoldSchema.parse(hold);
      }
      return undefined;
    };
    if (sleep === undefined) return await answer();
    const answered = new AbortController();
    const late = sleep(HOLD_WAIT_MS, answered.signal).then((): never => {
      throw new Error('no answer in time');
    });
    try {
      return await Promise.race([answer(), late]);
    } finally {
      answered.abort();
    }
  },
});

/** What a move or a done says when a source cannot answer: the task stays, and the same command is the next step. */
export const courseUnreadWords = (id: string): string =>
  `whether anything still holds &${id} back cannot be read right now, so it stays where it is: try again in a minute`;
