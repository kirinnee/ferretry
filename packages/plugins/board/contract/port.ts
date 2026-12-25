import { definePort } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { TaskId } from './refs.ts';
import type {
  BoardMergeGateResponse,
  BoardQuery,
  BoardSwitch,
  Task,
  TaskActionRequest,
  TaskCreateRequest,
  TaskView,
  Progress,
} from './wire.ts';
import type { LoopResult, LoopResultHanded } from './work-result.ts';
import type { RoundMoved, RoundPass, RoundTrip } from './work-round.ts';
import type { WindowEnd, WindowEnded } from './work-window.ts';

export interface BoardRefusal {
  readonly code: 'invalid' | 'not-found' | 'forbidden' | 'board-off' | 'owner-only' | 'refused';
  readonly message: string;
}

/** One page of tasks and where the next one starts: `nextCursor` is `null` on the last page. */
export interface TaskPage {
  readonly cards: readonly TaskView[];
  readonly nextCursor: string | null;
}

/** Every open orphaned task, read from ONE snapshot of the board. */
export interface OrphanedTasks {
  readonly cards: readonly TaskView[];
}

/** A ferret's focus task, as `GET /v1/board/cards/:id` answers. */
export interface FocusTask {
  readonly card: TaskView;
}

/** One open dependency and its target, derived together from the board's sweep snapshot. */
export interface CardWait {
  readonly card: TaskView;
  readonly target: TaskView;
}

/**
 * What the app and other plugins read and write through Board. There is NO `answer` here and no way for a task to ask
 * (#1552): a task is read-only status; the agenda asks, and answering an ask moves its linked tasks.
 */
export interface BoardApi {
  card(id: TaskId): Promise<TaskView | undefined>;
  cards(query: BoardQuery): Promise<readonly TaskView[]>;
  /**
   * The same read as {@link tasks} with the cursor of the next page, so a caller can read past one page (up to
   * `MAX_BOARD_PAGE` tasks): pass `nextCursor` back as the query's `cursor` until it is `null`.
   */
  cardsPage(query: BoardQuery): Promise<TaskPage>;
  /**
   * Every open task Board calls orphaned (no ferret on it is alive), in board order:
   * ONE read of the store and ONE derivation of activity, so a task that is picked up or becomes orphaned while the
   * caller works cannot make it skip or repeat another (paging with `cardsPage` can). Not limited to a page.
   */
  orphanedCards(): Promise<OrphanedTasks>;
  /**
   * When the board's sweep last reminded each open task's ferret (task id to instant): the sweep's own mark, which a reminder that
   * woke the ferret leaves untouched on the card. A task the sweep never reminded, or that closed, is not in it. A daemon-side read
   * for the Warden's stuck-work list, no route.
   */
  remindedAt(): Promise<Readonly<Record<string, string>>>;
  /** Daemon-only wait-list read: every open card/target pair, without pagination that could falsely close a wait. */
  cardWaits(): Promise<readonly CardWait[]>;
  /**
   * The task a ferret works on (its focus), or `undefined` when it has none, the task is
   * not on this machine, or it is gone. A daemon-side read of the ferret's own task, answered whatever the task's
   * visibility (as the Warden's resume brief did); it is no route and no caller reads another person's board
   * through it.
   */
  focusOf(ferret: FerretId): Promise<FocusTask | undefined>;
  create(by: FerretId | 'owner', request: TaskCreateRequest): Promise<Result<Task, BoardRefusal>>;
  act(by: FerretId | 'owner', id: TaskId, request: TaskActionRequest): Promise<Result<Task, BoardRefusal>>;
  /** `fy task progress`: replaces the parts named, keeps the rest. */
  progress(by: FerretId, id: TaskId, parts: Partial<Progress>): Promise<Result<Task, BoardRefusal>>;
  /** The tasks a ferret holds, for its sitrep line (one line per task, from its progress). */
  heldBy(ferret: FerretId): Promise<readonly TaskView[]>;
  switchOf(project: string): Promise<BoardSwitch>;
  /**
   * The board a ferret works on, as the daemon knows it (its stamped board, else resolved from its folder and lineage;
   * `unfiled` when it has none): a project's id, never a path. Accounts orders a sign-in task by it (I184). Additive.
   */
  projectOf?(ferret: FerretId): Promise<string>;
  /**
   * Whether a PR may merge as far as the board's queue goes (the same read as `GET /v1/board/merge-gate`). Merge paths
   * read its `repoWaits` (the project's repo order) before a merge goes out. Throws when the board cannot be read:
   * a caller that gates a merge treats that as "not now". Additive.
   */
  mergeGate?(pr: string): Promise<BoardMergeGateResponse>;
  /**
   * Work (E14): what a watch window's end does to tasks. The loops plugin tells the board HOW a window ended (its counter's facts);
   * the board decides: the watch task is done, and a quiet, covered window proves its parent make task when that task's approved
   * spec names the watch in its `Proven check`. Idempotent by the tasks' own stages. A refusal is a permanent answer (the lead
   * moves the task by hand); a throw means the board is not available, and the caller asks again. Optional and additive, like
   * `projectOf`: a board without it leaves the lead to move the tasks.
   */
  readonly work?: {
    windowEnded(watch: TaskId, end: WindowEnd): Promise<Result<WindowEnded, BoardRefusal>>;
    /**
     * Work (the round outcome): the judge passed a make task. The board moves it work → built by its own stage rules (waits, deadline),
     * and refuses a pass judged against a spec version that is not the one the task holds. Idempotent by the task's stage. A refusal is a
     * permanent answer in a sentence (the lead moves the task by hand); a throw means the board is not available, and the caller asks again.
     */
    roundPassed(task: TaskId, pass: RoundPass): Promise<Result<RoundMoved, BoardRefusal>>;
    /**
     * Work (the round outcome): the breaker tripped. The board stalls the task with an OWNER HOLD that only the owner's disposition
     * clears (a free slot or a new round start does not). Same answer and throw rules as {@link roundPassed}.
     */
    roundTripped(task: TaskId, trip: RoundTrip): Promise<Result<RoundMoved, BoardRefusal>>;
    /**
     * Work (the round runs): the tasks that have a round run NOW, the whole set at once (Loops reads it from its own runs and says it every
     * 15 seconds and at boot). A task at `work` with a run stands under Doing and counts as held; one whose run ended goes back. A caller
     * that cannot read its runs says nothing: an empty set would put every task back. A throw means the board is not available.
     */
    roundsRunning(tasks: readonly TaskId[]): Promise<void>;
    /**
     * Work (the loop's result): the loop passed a task and hands in what the owner is to read. The board raises its one result item AT
     * ONCE, before the task is built, under the time of the pass: told twice, it is one item, and the item the built task would get is
     * not raised again. Same answer and throw rules as {@link roundPassed}. Optional like the rest of `work`.
     */
    loopResult?(task: TaskId, result: LoopResult): Promise<Result<LoopResultHanded, BoardRefusal>>;
    /**
     * Loop or no loop (`state/board/loops.json`, decided at triage): `'yes'` or `'no'`, `undefined` when none was decided or the file cannot be read
     * (then a review is asked for as before). The loops plugin reads it before it starts a run: a `'no'` is the owner's or the ferret's word that no loop
     * builds this task, so none starts. An active run of today's loop is not ended by it: whoever says no is told to end it (`fy round stop`); the rebuild loop ends its own.
     */
    loopOf(task: TaskId): Promise<'yes' | 'no' | undefined>;
  };
}
export const BoardPort = definePort<BoardApi>('board');
