import { livePrs, type Task, type TaskId } from '../../../contract/index.ts';
import type { ReviewMark } from '../../../contract/reviews-file.ts';
import { asksMergedGreen } from './github-moves.ts';
import type { ReviewStanding } from './review-gate.ts';

/**
 * Where the board remembers that a round PASSED a task (`state/board/reviews.json`), kept apart from the task so the task's own
 * shape does not move. `passed()` writes it; the move to built and a done at work read it. A failure to READ is `unreadable`
 * (never a pass); a failure to WRITE throws, so a pass is never taken for built without its mark.
 */
export interface ReviewMarks {
  /** What the file says of `task`: a pass for a spec version, none, unreadable, or `off` when Loops is not live. `stands` is the spec version that stands now. */
  standing(task: TaskId, stands?: number): Promise<ReviewStanding>;
  /** Records a pass (idempotent: a newer spec version replaces an older one, the same version keeps the first). */
  mark(task: TaskId, mark: ReviewMark): Promise<void>;
}

/**
 * What a ferret's move or done is judged against: the mark file, except for a plan the MERGE builds (`Built check: merged green`), which no
 * round reads. For that plan a ferret may move the task once it has pull requests and every one is merged (checks that never read as
 * passing, or a watch that is off, would otherwise leave nobody able to); no mark is written, so the pages say "not reviewed".
 */
export const reviewStandingOf = async (task: Task, reviews: Pick<ReviewMarks, 'standing'>): Promise<ReviewStanding> => {
  const standing = await reviews.standing(task.id, task.work.spec?.version);
  if (standing.kind === 'off' || !asksMergedGreen(task.work.spec?.markdown)) return standing;
  const prs = livePrs(task);
  return { kind: 'merge-built', merged: prs.length > 0 && prs.every(pr => pr.state === 'merged') };
};
