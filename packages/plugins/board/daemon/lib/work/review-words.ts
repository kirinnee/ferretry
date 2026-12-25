import { type Task, type TaskId } from '../../../contract/index.ts';
import { isQuick } from './quick-path.ts';
import { needsRounds } from './needs-rounds.ts';
import type { ReviewMarks } from './review-marks.ts';
import { reviewStandingOf } from './review-marks.ts';

/** Which of these words a built task wears, if either (`WORK_BADGES`): the ONE place that decides whether nobody else looked. */
export type ReviewWords = 'not-reviewed' | 'nobody-looked';

const BUILT_STAGES: ReadonlySet<string> = new Set(['built', 'proven', 'done']);

/** Whether a task stands at a stage only a built task reaches (never a dropped one: its badge says dropped). */
const isBuilt = (task: Task): boolean => task.dropped === null && BUILT_STAGES.has(task.work?.stage ?? '');

/**
 * What the pages say of tasks that are built, proven or done: `not-reviewed` for a make task no round passed for the plan that stands
 * (a merge or a hand move built it), `nobody-looked` for a quick one. A task is left out when it was reviewed, when it is not built, when
 * it is a helper's task (a sub-card; its parent's review judges it), when Loops is not live, or when the marks cannot be read: whether it was looked at is then not known, so the pages say nothing by guess.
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
    if (isQuick(task)) {
      words.set(task.id, 'nobody-looked');
      continue;
    }
    if (!needsRounds(task)) continue;
    marks ??= (await reviews.snapshot?.().catch(() => undefined)) ?? reviews;
    const standing = await reviewStandingOf(task, marks).catch(() => undefined);
    if (standing?.kind === 'none' || standing?.kind === 'merge-built') words.set(task.id, 'not-reviewed');
  }
  return words;
};
