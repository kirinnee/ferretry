import { definePort } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { BoardProjectId, TaskId } from './refs.ts';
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
import type { RoundMoved, RoundPass, RoundTrip } from './work-round.ts';
import type { LeadTold, LooksTaken, StandsWhy } from './why-stands.ts';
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
  /** The open tasks that stand for a reason, in the same snapshot, by id (`why-stands.ts`). Absent: a board that says none. */
  readonly stands?: ReadonlyMap<string, StandsWhy>;
}

/** The most tasks one {@link BoardApi.family} or {@link BoardApi.tasksOf} answers. */
export const TASK_FAMILY_LIMIT = 200;

/** Tasks as the store holds them; `cut`: there are more than were read; `unread`: that many cannot be read, as when their history was deleted. */
export interface TasksRead {
  readonly tasks: readonly Task[];
  readonly cut: boolean;
  readonly unread?: number;
}

/** One task and what hangs below it. */
export interface TaskFamily {
  readonly task: Task;
  readonly below: readonly Task[];
  readonly cut: boolean;
  readonly unread?: number;
}

/** A notice about a pull request that its ferret had the time to take and did not. */
export interface PullNoticeDue {
  readonly n: number;
  /** The ferret that was told last. */
  readonly ferret: FerretId;
  /** The step the Board would take now. */
  readonly next: 'again' | 'lead' | 'owner';
}

/** A notice nobody took: only the owner is left. */
export interface PullNoticeLeft {
  readonly n: number;
  /** The pull request and who does not answer, as a title. */
  readonly title: string;
  /** The pull request alone, for the title of a list. */
  readonly name: string;
  readonly line: string;
  readonly since: string;
}

/**
 * The way up of the notices nobody takes, for the Warden (docs/board.md "A pull request waits for nobody"). The Board keeps the clock, sends every message and
 * holds the limits; the Warden, which knows why a ferret is silent, says which step comes. Asking is its sign of life: while it does not ask, the Board goes on alone.
 */
export interface PullNoticesWay {
  due(): Promise<readonly PullNoticeDue[]>;
  go(steps: readonly Pick<PullNoticeDue, 'n' | 'next'>[]): Promise<void>;
  /** What is left for the owner now. */
  left(): Promise<readonly PullNoticeLeft[]>;
}

/**
 * What another part of the program can have to say about a ferret's work (docs/board.md "The program raises nothing by itself"):
 *
 *   - `loop-result`: the result of a round waits for a lead that does not run;
 *   - `loop-stuck`: a loop has not moved for a long time.
 */
export type WorkWordKind = 'loop-result' | 'loop-stuck';

/** One thing to say about one task. It raises nothing: its ferret hears it once, else the one above it, else it stands on the task. */
export interface WorkWord {
  readonly task: TaskId;
  /** Names the occasion among those of its kind: the same key twice is one thing said. */
  readonly key: string;
  /** When the occasion began, as an instant. */
  readonly since: string;
  /** Whose work it is about. */
  readonly ferret: string;
  /** What is wrong, as the task's story says it after "told Nova: ". */
  readonly what: string;
  /** What that ferret reads, and what any other one reads, which is told whose work it is. */
  readonly line: string;
  readonly leadLine: string;
  /** What the owner reads on the task when no ferret did it. */
  readonly toRead: string;
  /** No ferret is started for it. */
  readonly startsNobody?: true;
  /** No ferret can do anything about it: it goes to the task at once. */
  readonly forNobody?: true;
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
   * What the lead of a task was told, named whole by each teller before it looks at the board: while that word holds and nothing changed,
   * the task stands for a reason and is neither stale nor orphaned. Kept in memory. Daemon-only; additive.
   */
  leadsTold?(teller: string, all: readonly LeadTold[], looks?: LooksTaken): void;
  /**
   * When the board's sweep last reminded each open task's ferret (task id to instant): the sweep's own mark, which a reminder that
   * woke the ferret leaves untouched on the card. A task the sweep never reminded, or that closed, is not in it. A daemon-side read
   * for the Warden's stuck-work list, no route.
   */
  remindedAt(): Promise<Readonly<Record<string, string>>>;
  /** Daemon-only, for the Warden; additive. */
  readonly pullNotices?: PullNoticesWay;
  /**
   * Says everything of one kind that is true NOW, asked again on the caller's clock: what is named goes one step on, and what stood on a task and is named no
   * more ends there, but for one the caller knows nothing about now (`unread`). Daemon-only; additive.
   */
  readonly say?: (kind: WorkWordKind, words: readonly WorkWord[], unread?: (task: string) => boolean) => Promise<void>;
  /** Daemon-only wait-list read: every open card/target pair, without pagination that could falsely close a wait. */
  cardWaits(): Promise<readonly CardWait[]>;
  /**
   * The task a ferret works on (its focus), or `undefined` when it has none, the task is
   * not on this machine, or it is gone. A daemon-side read of the ferret's own task, answered whatever the task's
   * visibility (as the Warden's resume brief did); it is no route and no caller reads another person's board
   * through it.
   */
  focusOf(ferret: FerretId): Promise<FocusTask | undefined>;
  /**
   * A task and everything under it that is still on the board, as stored, each with the structural events of its history (its newest
   * sixty: `history` opens with `created` when none was left out). Bounded ({@link TASK_FAMILY_LIMIT}); `cut` says that more exist. A
   * daemon-side read for a plugin that adds up what a task took, no route: the caller has already checked who asks. `gone`: what was
   * dropped or archived below it too, for work that is over was still work. Additive.
   */
  family?(id: TaskId, options?: { readonly gone?: boolean }): Promise<TaskFamily | undefined>;
  /**
   * The tasks these ferrets own or hold, as stored, with the same events; bounded and `cut` as in {@link family}. `gone`: the archived
   * ones too that were on the board at some moment between the two (epoch ms). Additive.
   */
  tasksOf?(
    ferrets: readonly FerretId[],
    options?: { readonly gone?: { readonly from: number; readonly to: number } },
  ): Promise<TasksRead>;
  /**
   * The public tasks of a project that were finished since `from` (epoch ms), not dropped and no part of another, the ones archived meanwhile too, the newest
   * end first; bounded and `cut` as in {@link family}. Additive.
   */
  doneSince?(project: BoardProjectId, from: number): Promise<TasksRead>;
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
    /** The owner's own "no loop" for this task, as an older build kept it: their words (empty when none were kept), `undefined` when they said none. */
    ownerSaidNoLoop(task: TaskId): Promise<string | undefined>;
  };
}
export const BoardPort = definePort<BoardApi>('board');
