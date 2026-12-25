import type { Task, TaskId } from '../../../contract/index.ts';
import { needsRounds } from './needs-rounds.ts';
import type { ReviewMarks } from './review-marks.ts';
import { reviewStandingOf } from './review-marks.ts';

/** The word a built task wears, if any (`WORK_BADGES`): the ONE place that decides whether a task that should have been reviewed was not. */
export type ReviewWords = 'not-reviewed';

const BUILT_STAGES: ReadonlySet<string> = new Set(['built', 'proven', 'done']);

/** Whether a task stands at a stage only a built task reaches (never a dropped one: its badge says dropped). */
const isBuilt = (task: Task): boolean => task.dropped === null && BUILT_STAGES.has(task.work?.stage ?? '');

/**
 * What the pages say of tasks that are built, proven or done: `not-reviewed` for a make task no round passed for the plan that stands
 * (a merge or a hand move built it). A quick task wears no word (owner, 24 Dec 9:47 PM: a task that is tiny IS tiny). A task is left out when it was reviewed, when it is not built, when it is quick, when
 * it is a helper's task (a sub-card; its parent's review judges it), when it was decided that no loop builds it, when Loops is not live, or when the marks cannot be read: whether it was looked at is then not known, so the pages say nothing by guess.
 */
export const reviewWordsOf = async (
  tasks: readonly Task[],
  reviews: Pick<ReviewMarks, 'standing' | 'snapshot'>,
): Promise<ReadonlyMap<TaskId, ReviewWords>> => {
  const words = new Map<TaskId, ReviewWords>();
  // One read of the marks for the whole look, asked once only if some task needs it.
  let marks: Pick<ReviewMarks, 'standing'> | undefined;
  for (const task of tasks) {
    // A helper's task (a sub-card) is judged by the review of its parent task: an amber word on each would be noise and untrue.
    if (!isBuilt(task) || task.work?.kind !== 'make' || task.parent !== null) continue;
    // `needsRounds` is false for a quick task: it wears no word at all.
    if (!needsRounds(task)) continue;
    marks ??= (await reviews.snapshot?.().catch(() => undefined)) ?? reviews;
    const standing = await reviewStandingOf(task, marks).catch(() => undefined);
    if (standing?.kind === 'none' || (standing?.kind === 'merge-built' && standing.noLoop !== true))
      words.set(task.id, 'not-reviewed');
  }
  return words;
};
