import type { Task, TaskId } from '../../../../contract/index.ts';
import type { WriteStamp } from '../ports.ts';
import type { MergeRecord } from './record.ts';

/** A merge that stands, as the ways between numbers read it. */
export interface MergeWay {
  readonly old: TaskId;
  readonly into: TaskId;
}

/** A branch of a merged task that the task it went into does not hold itself. */
export interface MergedBranch extends MergeWay {
  readonly branch: string;
}

/** The merges that stand, kept beside the tasks in the board's own database. One that its task ended by another way back is never answered. */
export interface MergeRecords {
  /** The merge that took this task, whether or not it still stands. */
  of(old: TaskId): Promise<{ readonly record: MergeRecord; readonly stands: boolean } | undefined>;
  /** What went straight into this task and still is there, the earliest first. */
  into(id: TaskId): Promise<readonly MergeRecord[]>;
  /** Every way that stands: what `endOf` walks. */
  ways(): Promise<readonly MergeWay[]>;
  branches(): Promise<readonly MergedBranch[]>;
  /** Those that were made, or taken back, since this instant: what a start looks after once more. */
  recent(since: string): Promise<readonly { readonly record: MergeRecord; readonly stands: boolean }[]>;
}

/** What one act on several tasks stores. */
export interface TogetherWrite<T> {
  readonly tasks: readonly Task[];
  /** The records of the merges this write makes. */
  readonly made?: readonly MergeRecord[];
  /** The record of the merge this write takes back, and when. */
  readonly undone?: { readonly record: MergeRecord; readonly at: string };
  readonly result: T;
  /** What a repeat of the request is answered with. */
  readonly answer: unknown;
}

/** The one write of several tasks: all of them, the records and the request row together, or nothing. */
export interface TogetherStore {
  /**
   * `ids` are held while it is decided, so no other write of them comes between; `decide` gets them as they are stored now. A task that is
   * written and was not held is refused as changed, and so is one that changed in any other way.
   */
  writeTogether<T>(
    ids: readonly TaskId[],
    decide: (held: ReadonlyMap<TaskId, Task>) => Promise<TogetherWrite<T>>,
    stamp?: WriteStamp,
  ): Promise<T>;
}
