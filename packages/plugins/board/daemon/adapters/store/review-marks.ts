import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { ReviewMark, ReviewsFile } from '../../../contract/reviews-file.ts';
import type { ReviewMarks } from '../../lib/work/review-marks.ts';
import type { ReviewStanding, WhyNoRounds } from '../../lib/work/review-gate.ts';

const EMPTY: ReviewsFile = { format: 1, tasks: {} };

/** A task whose row stays: it exists and was not dropped. A dropped, superseded-away or gone task keeps no row. */
const keepsRow = (task: Task | undefined): boolean => task !== undefined && task.dropped === null;

/**
 * `state/board/reviews.json` (see {@link ReviewsFile}). Damage reads as `unreadable`: a ferret's move is refused with its own words and
 * is never taken for a pass. When Loops is off nothing is asked (`off`: there are no rounds, so nothing is held back).
 */
export class KernelReviewMarks implements ReviewMarks {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, ReviewsFile>,
    private readonly loopsOn: () => boolean,
    private readonly taskOf: (id: TaskId) => Promise<Task | undefined>,
    private readonly diagnostics: { readonly warn: (message: string) => void },
    /** Why no review can run for a task here (one runtime, no git, an empty part): absent or `undefined` = rounds are possible. */
    private readonly whyNoRounds?: WhyNoRounds,
  ) {}

  async standing(task: TaskId, stands?: number): Promise<ReviewStanding> {
    if (!this.loopsOn()) return { kind: 'off' };
    const read = await this.state.read(this.file);
    if (!read.ok) {
      this.diagnostics.warn(
        "the board review marks cannot be read; a ferret's move to built is refused until they can",
      );
      return { kind: 'unreadable' };
    }
    return await this.judge(task, read.value?.tasks[task], stands);
  }

  /**
   * The file read ONCE, then asked as many times as there are tasks: a page of built tasks costs one read, not one each, and an unreadable
   * file warns once. Same answers as `standing`.
   */
  async snapshot(): Promise<Pick<ReviewMarks, 'standing'>> {
    if (!this.loopsOn()) return { standing: async () => ({ kind: 'off' }) };
    const read = await this.state.read(this.file);
    if (!read.ok) {
      this.diagnostics.warn("the board review marks cannot be read; a task's review is not said until they can");
      return { standing: async () => ({ kind: 'unreadable' }) };
    }
    const rows = read.value?.tasks ?? {};
    return { standing: async (task, stands) => await this.judge(task, rows[task], stands) };
  }

  private async judge(task: TaskId, row: ReviewMark | undefined, stands?: number): Promise<ReviewStanding> {
    // Asked whenever no round passed the spec version that STANDS (a pass for an older version is no pass).
    if (row !== undefined && (stands === undefined || row.specVersion === stands))
      return { kind: 'passed', specVersion: row.specVersion };
    const noRounds = await this.whyNoRounds?.(task).catch(() => undefined);
    return noRounds === undefined ? { kind: 'none' } : { kind: 'none', noRounds };
  }

  async mark(task: TaskId, mark: ReviewMark): Promise<void> {
    // Rows of tasks that are dropped or gone are looked up first: the update itself runs on the file's own chain and stays quick.
    const current = await this.state.read(this.file);
    const rows = current.ok ? Object.keys(current.value?.tasks ?? {}) : [];
    const gone = new Set<string>();
    for (const id of rows) if (id !== task && !keepsRow(await this.taskOf(id as TaskId))) gone.add(id);
    const updated = await this.state.update(this.file, (held = EMPTY) => {
      const kept = Object.fromEntries(Object.entries(held.tasks).filter(([id]) => !gone.has(id)));
      const had = kept[task];
      const next = had === undefined || had.specVersion < mark.specVersion ? mark : had;
      return { format: 1 as const, tasks: { ...kept, [task]: next } };
    });
    if (!updated.ok) {
      this.diagnostics.warn(`the board review mark of ${task} cannot be written: the pass is not kept`);
      throw new Error('the board review marks cannot be written');
    }
  }
}
