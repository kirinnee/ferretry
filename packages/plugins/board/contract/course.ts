import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { CardIdSchema } from './refs.ts';

/**
 * THE COURSE OF A TASK, when somebody beside its own ferret takes part in it: other ferrets work on it, something still runs on it, or it may not
 * be called built yet. The Board DECLARES this one hook (`board.course`) and knows nothing of who answers; a plugin contributes a
 * {@link TaskCourse} with the parts it has something for. Nobody contributes: no task is held, and its ferret finishes it by itself.
 *
 * Unlike `places` (words beside a thing, where silence is no harm) this is a LOCK. So a source that cannot answer THROWS, and the Board then
 * keeps the task where it stands and says so; it never takes a failure for "nothing holds it".
 */
export interface TaskCourse {
  /**
   * The live ferrets that work on tasks for this source, of the ONE roster the Board took: one row each. A list that may be cut short
   * throws, and capacity is unknown for the tick.
   */
  workers?(roster: ReadonlySet<string>): Promise<readonly TaskWorker[]>;
  /** The tasks something of this source still runs on or waits for: such a task is not over, whatever its ferret says. */
  open?(): Promise<readonly string[]>;
  /** What holds each of these tasks back from `built`, by task id. A task that is not named is held by nothing. ONE call for a page of tasks. */
  holds?(tasks: readonly HeldQuestion[]): Promise<ReadonlyMap<string, CourseHold>>;
}

export const TaskWorkerSchema = z.strictObject({
  task: CardIdSchema,
  ferret: z.string().min(1),
  project: z.string().min(1),
  /** `false`: it winds down. It still holds its place, and no longer one that the source keeps for its next ferret. */
  open: z.boolean().optional(),
});
export type TaskWorker = z.infer<typeof TaskWorkerSchema>;

/** The task asked about, with the version of its plan that stands: an answer for an older version is no answer. */
export interface HeldQuestion {
  readonly task: string;
  readonly planVersion?: number;
}

export const CourseHoldSchema = z.strictObject({
  /** Why it is not built yet and the ONE next step, in the source's own words. A refused move and a done that moved nothing both say it. */
  why: z.string().trim().min(1).max(1_200),
  /** Which hold it is, when the same words may come again (a second run on one task): a done that meets a new one is told of it again. */
  key: z.string().min(1).max(100).optional(),
  /** The source asks the owner about it already: the ferret is not started again for the next step, it waits for the owner. */
  asksOwner: z.literal(true).optional(),
});
export type CourseHold = z.infer<typeof CourseHoldSchema>;

export const Course = defineHook('board.course', { mode: 'contribute', item: z.custom<TaskCourse>() });
