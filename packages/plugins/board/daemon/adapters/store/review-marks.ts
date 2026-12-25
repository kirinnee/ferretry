import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { ReviewMark, ReviewsFile } from '../../../contract/reviews-file.ts';
import type { ReviewMarks } from '../../lib/work/review-marks.ts';
import type { ReviewStanding, WhyNoRounds } from '../../lib/work/review-gate.ts';
import type { LoopDecisions } from '../../lib/work/loop-decisions.ts';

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
    /** The decisions "loop or no loop" (`loops.json`): a task decided `no` is held back by nothing. Absent: every make task asks for a review. */
    private readonly decisions?: Pick<LoopDecisions, 'of'>,
  ) {}

  async standing(task: TaskId, stands?: number): Promise<ReviewStanding> {
    if (!this.loopsOn()) return { kind: 'off' };
    // An unreadable or absent decision is no "no loop": a review is asked for as before.
    const decided = await this.decisions?.of(task);
    if (decided !== undefined && decided !== 'unreadable' && decided.loop === 'no') return { kind: 'no-loop' };
    const read = await this.state.read(this.file);
    if (!read.ok) {
      this.diagnostics.warn(
        "the board review marks cannot be read; a ferret's move to built is refused until they can",
      );
      return { kind: 'unreadable' };
    }
    const row = read.value?.tasks[task];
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
