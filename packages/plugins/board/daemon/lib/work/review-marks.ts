import type { TaskId } from '../../../contract/index.ts';
import type { ReviewMark } from '../../../contract/reviews-file.ts';
import type { ReviewStanding } from './review-gate.ts';

/**
 * Where the board remembers that a round PASSED a task (`state/board/reviews.json`), kept apart from the task so the task's own
 * shape does not move. `passed()` writes it; the move to built and a done at work read it. A failure to READ is `unreadable`
 * (never a pass); a failure to WRITE throws, so a pass is never taken for built without its mark.
 */
export interface ReviewMarks {
  /** What the file says of `task`: a pass for a spec version, none, unreadable, or `off` when Loops is switched off. */
  standing(task: TaskId): Promise<ReviewStanding>;
  /** Records a pass (idempotent: a newer spec version replaces an older one, the same version keeps the first). */
  mark(task: TaskId, mark: ReviewMark): Promise<void>;
}
