import type { TaskId } from '../../contract/index.ts';
import type { ReviewMark } from '../../contract/reviews-file.ts';
import type { NoRoundsWhy, ReviewStanding } from '../../daemon/lib/work/review-gate.ts';
import type { PassSince, ReviewMarks } from '../../daemon/lib/work/review-marks.ts';

/**
 * The review marks in memory. `mode` plays the three ways the real file can answer besides a row: Loops off (`off`, the default, so a test that
 * moves a task by a ferret's hand keeps today's way until it asks for the gate), a file that is there (`on`) and one that cannot be read.
 */
export class MemoryReviewMarks implements ReviewMarks {
  readonly rows = new Map<string, ReviewMark>();
  /** Set: it is KNOWN that no review can run here, for the reason named (a standing of "none" then carries it). */
  noRounds: NoRoundsWhy | undefined = undefined;
  constructor(public mode: 'off' | 'on' | 'unreadable' | 'write-fails' = 'off') {}

  async standing(task: TaskId, _stands?: number, since?: PassSince): Promise<ReviewStanding> {
    if (this.mode === 'off') return { kind: 'off' };
    if (this.mode === 'unreadable') return { kind: 'unreadable' };
    const row = this.rows.get(task);
    if (row !== undefined && (since === undefined || since(row.at)))
      return { kind: 'passed', specVersion: row.specVersion };
    return this.noRounds === undefined ? { kind: 'none' } : { kind: 'none', noRounds: this.noRounds };
  }

  async mark(task: TaskId, mark: ReviewMark): Promise<void> {
    if (this.mode === 'write-fails') throw new Error('the board review marks cannot be written');
    const had = this.rows.get(task);
    if (had === undefined || had.specVersion < mark.specVersion || had.sha !== mark.sha) this.rows.set(task, mark);
  }
}
