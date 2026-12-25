import type { Task, TaskId } from '../../../contract/index.ts';
import type { ReviewMark } from '../../../contract/reviews-file.ts';
import { asksMergedGreen, mergedAll } from './github-moves.ts';
import type { ReviewStanding } from './review-gate.ts';

/**
 * Where the board remembers that a round PASSED a task (`state/board/reviews.json`), kept apart from the task so the task's own
 * shape does not move. `passed()` writes it; the move to built and a done at work read it. A failure to READ is `unreadable`
 * (never a pass); a failure to WRITE throws, so a pass is never taken for built without its mark.
 */
export interface ReviewMarks {
  /** What the file says of `task`: a pass for a spec version, none, unreadable, or `off` when Loops is not live. `stands` is the spec version that stands now. */
  standing(task: TaskId, stands?: number): Promise<ReviewStanding>;
  /** The same answers from ONE read of the file, for a look at many tasks at once (absent: ask `standing` for each). */
  snapshot?(): Promise<Pick<ReviewMarks, 'standing'>>;
  /** Whether the task is one of the four and nobody else will have looked at it (`unseen.ts`). Absent: nobody asks. */
  unseen?(task: Task): Promise<boolean>;
  /** Records a pass (idempotent: a newer spec version replaces an older one, the same version keeps the first). */
  mark(task: TaskId, mark: ReviewMark): Promise<void>;
}

/**
 * What a ferret's move or done is judged against: the mark file, except for a plan the MERGE builds (`Built check: merged green`), which no
 * round reads. For that plan a ferret may move the task once a pull request is merged and none is open (a closed unmerged one is let go, as the
 * watcher does; checks that never read as passing would otherwise leave nobody able to); no mark is written, so the pages say "not reviewed".
 */
export const reviewStandingOf = async (
  task: Task,
  reviews: Pick<ReviewMarks, 'standing' | 'unseen'>,
): Promise<ReviewStanding> => {
  const standing = await reviews.standing(task.id, task.work.spec?.version);
  // Nothing holds it back, unless it is one of the four: then only the owner ends it.
  if ((standing.kind === 'off' || standing.kind === 'no-loop') && (await reviews.unseen?.(task)) === true)
    return { kind: 'none', noRounds: 'unseen' };
  // A plan that is built by the merge keeps that check with no loop too: no loop is no reason to say built before the merge.
  if (standing.kind === 'off' || !asksMergedGreen(task.work.spec?.markdown)) return standing;
  return { kind: 'merge-built', merged: mergedAll(task), ...(standing.kind === 'no-loop' ? { noLoop: true } : {}) };
};
