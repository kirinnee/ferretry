/**
 * What the board needs from the rest of the daemon, as ports. `BoardService` is constructed with one of each; the
 * adapters (`daemon/adapters/`) implement them over the kernel ports and the contracts of the subsystems Board needs:
 *
 * - Ferrets (`FerretsApi`): lineage (`FerretParents`), a ferret's liveness (`FerretLivenessSource`), the task a ferret
 *   is on (`FerretFocus`), the board a ferret works on (`ProjectBoards.projectOf`), telling a ferret (`BoardNudgeSender`).
 * - Asks (`AsksApiV2`): the open asks that name a
 *   task (`TaskAskLinkSource`), a yes/no the owner answered (`BoardOptIn.answered`), the threads a task may carry out
 *   (`BoardThreads`).
 * - Projects (`ProjectsApi`, optional `uses`): a project's name and folder; absent, only the Unfiled board exists.
 * - Board's own state (`kernel.state`, and the cards in `board.sqlite` on a worker): the tasks (`BoardStore`), the sweep memory and each board's switch.
 */
import type {
  Asleep,
  AskRef,
  BoardChangedEvent,
  BoardProjectId,
  BoardQuarantinedTask,
  BoardSkip,
  CardStage,
  FerretTold,
  LeadTold,
  StandsWhy,
  Task,
  TaskActivity,
  TaskEvent,
  TaskId,
  TaskKind,
  TaskRef,
  LaneCategory,
} from '../../../contract/index.ts';
import type { BoardIndex } from './graph.ts';

// ---------------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------------

/**
 * Every task a scan could read, and the ones it could not. A task's `history` here is a WINDOW (its structural events
 * and its newest few, never the pile of notes): the full history is the card's child page ({@link BoardStore.cardEvents}).
 */
export interface BoardSnapshot {
  readonly cards: readonly Task[];
  /** Cards that did not parse or whose history could not be read: excluded from every read, never overwritten, always reported. */
  readonly quarantined: readonly BoardQuarantinedTask[];
}

/** A read surface keeps healthy Work rows and reports quarantines; only a dispatcher requires the whole set. */
export interface WorkAtOptions {
  readonly requireWhole?: boolean;
  readonly onQuarantined?: (ids: readonly TaskId[]) => void;
}

/** What one task write decided: the task to store (`null` stores nothing),and what to hand back. */
export interface BoardWrite<T> {
  readonly task: Task | null;
  readonly result: T;
  /**
   * New tasks stored in the SAME mutation as `task`, one for each id the write reserved (`WriteOptions.creates`): they
   * commit with it or not at all, so a refused write leaves none of them behind.
   */
  readonly created?: readonly Task[];
  /** What a replay of this request answers (small JSON, stored with the request row): the route a triage gave, say. */
  readonly answer?: unknown;
}

/**
 * Whether a write refuses a task on an ARCHIVED board (read-only). `refuse`: a person, a ferret or a daemon reaction to one writes
 * it, so an archived board is left alone. `maintain`: the daemon keeps the board consistent (the clash settler, a relocation, a
 * return to the lead), and an archived project's task is still written so that another project's write never answers about it.
 */
type ArchivedWrite = 'refuse' | 'maintain';

/** What a task write may also do: reserve ids for tasks the same write creates, and say how an archived board is treated. */
export interface WriteOptions {
  /** How a task of an archived board is treated; absent, `refuse`. The store does not read it: the service judges it inside the write. */
  readonly archived?: ArchivedWrite;
  /** This write itself says whether the task of a first message is in sight (`held-ready.ts`); every other one shows it. */
  readonly keepsSight?: true;
  /** The kinds of the tasks this write creates, in order: their ids are handed to `decide` and the counters move with the write. */
  readonly creates?: readonly TaskKind[];
}

/**
 * Which cards a scan reads: every card (a light window of each card's history), or only the open ones (not closed,
 * dropped or archived; the full window).
 */
export type BoardScope = 'all' | 'open';

/**
 * What a write that rests on a picture of the whole board carries (Work wiring E5), tested by the commit itself:
 * - `revision`: the board's ONE change counter as the decision read it. The commit holds only while the board is still at it
 *   (any other commit in between makes it a `version-conflict` and nothing is written): one predicate inside the worker's
 *   transaction, whatever the decision read.
 * - `committed`: told the counter the commit left the board at, so a caller's NEXT guarded write can stand on it.
 */
export interface WriteGuard {
  readonly revision?: number;
  readonly committed?: (revision: number) => void;
}

/**
 * A write's request: who asked, the id they sent and a digest of what they asked. The same caller, id and digest
 * answers the first write's stored answer and writes nothing (`decide` is not run again); the same id with another
 * digest is refused. The stored answer is small — the card id and the version it reached — never the card.
 */
export interface WriteStamp {
  readonly caller: string;
  readonly requestId: string;
  readonly digest: string;
  /** Called instead of `decide` when the stored answer is returned, so the caller can skip what follows a write. */
  readonly onReplay?: () => void;
}

/** What a create answered: the id it made, and the result of making it (absent on a replay, which made nothing). */
export interface BoardCreated<T> {
  readonly id: TaskId;
  readonly replayed: boolean;
  readonly result: T | undefined;
}

/** One page of a card's history, newest first; `before` is the cursor of the page after it (`null` on the last). */
export interface BoardEventsPage {
  readonly events: readonly TaskEvent[];
  readonly before: number | null;
}

/** Where the next lane page starts: the last row's sort key. Opaque to callers. */
export interface LanePageCursor {
  readonly ordKey: number;
  readonly updatedAt: string;
  readonly idk: string;
}

/** One lane column of one project: the lane index's key (`category` leads it). */
export interface LaneRef {
  readonly project: BoardProjectId;
  readonly category: LaneCategory;
  readonly lane: string;
  /** Which of the lane's tasks: the public ones (default) or the private ones a person asked to see. */
  readonly visibility?: 'public' | 'private';
}

/** A page of tasks and where the next one starts (`null` on the last page). */
export interface TaskPage<Cursor> {
  readonly cards: readonly Task[];
  /** How many tasks of this page stand there and cannot be read (damaged, or the history was deleted); absent when all could. */
  readonly unread?: number;
  readonly next: Cursor | null;
}

/** What the change feed says: the cards written after `since`, newest write per card, and whether the cursor is too old. */
export interface BoardChanges {
  readonly changed: readonly TaskId[];
  /** Cards that left the board (archived): the client drops them. */
  readonly gone: readonly TaskId[];
  readonly reset: boolean;
  /** The counter now. */
  readonly version: number;
  /** More changes than `limit` were waiting: the caller treats it as a reset. */
  readonly more: boolean;
}

/** What `closedCount` counts: closed cards (not dropped, not archived) the board query scopes. */
export interface ClosedCountScope {
  readonly project?: BoardProjectId;
  readonly ferret?: string;
  readonly kind?: TaskKind;
  readonly visibility?: 'public' | 'private';
}

/** Where the next page of finished tasks starts: when the last one of this page ended, and its id. */
export interface DonePageCursor {
  readonly closedAt: string;
  readonly id: TaskId;
}

/** Two instants as the store writes them (ISO, UTC). */
export interface Between {
  readonly from: string;
  readonly to: string;
}

/**
 * The cards, in `board.sqlite` on a worker. Nothing is held in memory: every read is one indexed query (or a paged
 * scan whose pages are dropped as it goes), and boot reads no card.
 *
 * - **A card's history is never read whole.** A task read carries a window: its structural events (moves, links,
 *   dependencies, claims…) and its newest few, capped by bytes; the notes and clarifications behind them are the child
 *   page ({@link cardEvents}), 256 KiB at most per page. A card that cannot be read within the caps is quarantined for
 *   that read, never thrown for the whole board.
 * - {@link get} / {@link many}: point reads. {@link neighbourhood}: a card with the ancestors, live descendants,
 *   dependencies and dependents its view derives from.
 * - {@link read}: a scan paged on an index (the whole-board derivations; `'open'` where only open cards matter).
 * - {@link create} / {@link write}: ONE mutation per task write: the guarded card row, the new history rows, the
 *   change mark and the request row. A stale version is `version-conflict` and nothing is written.
 */
/** Who dropped a task, as far as the board kept it: the owner, the daemon, or a ferret by its id. */
export type DroppedBy = { readonly kind: 'owner' | 'daemon' } | { readonly kind: 'ferret'; readonly ferret: string };

export interface BoardStore {
  read(scope?: BoardScope): Promise<BoardSnapshot>;
  /** One card; `tail` is how many of its newest events to read besides its structural ones (default 5). */
  get(id: TaskId, options?: { readonly tail?: number }): Promise<Task | undefined>;
  many(ids: readonly TaskId[]): Promise<readonly Task[]>;
  /** The live (not dropped) children of these cards, closed ones included: what a parent's roll-up counts. */
  childrenOf(ids: readonly TaskId[]): Promise<readonly Task[]>;
  /** The id a stamp already answered a create or a write with; `undefined` when it never did (nothing is written). */
  answered(stamp: WriteStamp): Promise<TaskId | undefined>;
  /** What the write under this stamp stored as its answer (`BoardWrite.answer`); `undefined` when the stamp never answered. */
  replayed(stamp: WriteStamp): Promise<{ readonly answer: unknown } | undefined>;
  /** The card (with its newest `tail` events, default 5) and the cards its view derives from. */
  neighbourhood(id: TaskId, options?: { readonly tail?: number }): Promise<readonly Task[]>;
  /** A card's history, newest first, `before` a `seq` when given: the child page behind a view's window. */
  cardEvents(id: TaskId, page: { readonly before?: number; readonly limit: number }): Promise<BoardEventsPage>;
  /** How many closed cards the scope holds: the header's "closed hidden", without reading them. */
  closedCount(scope: ClosedCountScope): Promise<number>;
  /**
   * One page of a lane's public, unarchived cards in board order, from the lane index; each card carries the window of
   * `tail` newest events (default 5). `after` is the cursor of the page before.
   */
  lanePage(
    lane: LaneRef,
    page: { readonly limit: number; readonly after?: LanePageCursor; readonly tail?: number },
  ): Promise<TaskPage<LanePageCursor>>;
  /**
   * One page of a project's public tasks that were finished since an instant and not dropped, ARCHIVED ones too, the newest end first.
   * `after` is the cursor of the page before.
   */
  donePage(
    project: BoardProjectId,
    page: { readonly since: string; readonly limit: number; readonly after?: DonePageCursor; readonly tail?: number },
  ): Promise<TaskPage<DonePageCursor>>;
  /**
   * A parent's live children (any visibility) by id, from the parent index; `after` is the last id of the page before. `gone`: the dropped
   * and the archived ones too.
   */
  childPage(
    parent: TaskId,
    page: { readonly limit: number; readonly after?: TaskId; readonly tail?: number; readonly gone?: boolean },
  ): Promise<TaskPage<TaskId>>;
  /**
   * The cards these ferrets own or hold (any visibility) by id; `after` is the last id of the page before. `gone`: the archived ones that
   * were on the board at some moment between the two instants too.
   */
  ferretPage(
    ferrets: readonly string[],
    page: { readonly limit: number; readonly after?: TaskId; readonly tail?: number; readonly gone?: Between },
  ): Promise<TaskPage<TaskId>>;
  /**
   * One Work task per named ferret that is ASSIGNED any, closed, dropped or archived ones included (the roster read: a ferret holds
   * its slot until it stops, whatever became of its task). Assignee-only, one probe per ferret, and never a partial answer.
   */
  workHeldBy(ferrets: readonly string[]): Promise<readonly Task[]>;
  /**
   * The Work tasks (not dropped, not archived) whose stage is one of these, closed lane included: the units read's one set. Never
   * a silent partial answer: read surfaces may collect quarantines, while dispatch explicitly requires the whole set.
   */
  workAt(stages: readonly CardStage[], options?: WorkAtOptions): Promise<readonly Task[]>;
  /**
   * Every Work task that holds an OPEN dispatcher intent (`work.intent` with no outcome) or a record of a helper the scheduler launched (`work.helpers`), dropped and archived ones included: the
   * reconciler's one read. Never a partial answer.
   */
  openIntents(): Promise<readonly Task[]>;
  /** Who dropped the task, as it stands dropped now (kept for good beside the drop; the story is a window). `undefined`: not dropped, or nobody wrote it down (an older drop). */
  droppedBy(id: TaskId): Promise<DroppedBy | undefined>;
  /** How many public, unarchived, not dropped cards each lane of the project holds, by lane id. */
  laneCounts(project: BoardProjectId): Promise<Readonly<Record<string, number>>>;
  /** The change counter now: a Find reads it before its rows, so a delta from it cannot miss a write. */
  version(): Promise<number>;
  /** The cards written (or archived) after `since`; at most `limit` of them, `more` when there were others. */
  changesSince(since: number, limit: number): Promise<BoardChanges>;
  /** The next id for a kind from the machine-wide counter. Never reused. */
  allocateId(kind: TaskKind): Promise<TaskId>;
  /**
   * A new card: the replay probe first, then the counter, `make(id)` and the insert in ONE mutation, so a retried
   * create (the same stamp) answers the first one's id and makes no second card and burns no second id.
   */
  create<T>(kind: TaskKind, make: (id: TaskId) => Promise<BoardWrite<T>>, stamp?: WriteStamp): Promise<BoardCreated<T>>;
  /**
   * One task's read-decide-write, inside that task's serial section. `current` is undefined for a new id. A write that
   * creates tasks (`options.creates`) is told their ids and stores them in the same mutation.
   *
   * `guard` carries what the decision read BESIDES its own task, as evidence the commit tests: see {@link WriteGuard}. A
   * guard that no longer holds makes the write `version-conflict` and nothing is written.
   */
  write<T>(
    id: TaskId,
    decide: (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
    options?: WriteOptions,
    guard?: WriteGuard,
  ): Promise<T>;
}

// ---------------------------------------------------------------------------------------------------
// Projects (U3)
// ---------------------------------------------------------------------------------------------------

/** Which board a session works on, and the order a project's repos merge in. U3 implements it. */
export interface ProjectBoards {
  /** The board a session works on: its `config.projectId`. `UNFILED_PROJECT_ID` when it has none. */
  projectOf(ferret: string): Promise<BoardProjectId>;
  /** The order a card's pull requests merge in across the project's repos (`owner/name`, first merges first); empty when Projects is off or the board is Unfiled. */
  repoOrder(projectId: BoardProjectId): Promise<readonly string[]>;
}

// ---------------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------------

/** One step of lineage: the session that started this one (`config.parent`). */
export interface FerretParents {
  parentOf(ferret: string): Promise<string | undefined>;
}

/**
 * The name a ferret is recorded by on a task it acts on, as Ferrets knows it at that moment. Total: a ferret
 * Ferrets does not know reads as its id, so a recorded name is never empty.
 */
export interface FerretNames {
  nameOf(ferret: string): Promise<string>;
}

/**
 * The task a session's activity is attributed to (`config.focusCard`, `board-design.md` §3.3). The board
 * writes it; U5 (activity) and U7 (agenda inference) read it.
 */
export interface FerretFocus {
  /**
   * `false` when there is no such session to focus. Taking a task clears the session's {@link skip}. The task's
   * `title` also becomes the name of a session the daemon titled itself, so an unnamed one is called by its work.
   * `anchor` also makes the task the session's delegation anchor ({@link anchorOf}).
   */
  setFocus(ferret: string, task: TaskRef, title?: string, options?: { readonly anchor?: boolean }): Promise<boolean>;
  focusOf(ferret: string): Promise<TaskRef | null>;
  /** Every ferret's focused task from ONE read of the store (a roster of N ferrets reads it once, not N times). */
  focusOfAll(): Promise<ReadonlyMap<string, TaskRef | null>>;
  /**
   * The task the session's own delegations go under (`config.focusAnchor`): set only on purpose (`fy task
   * focus`, creating a task, the task a start gave it), never by a plain touch like `focusCard` is.
   */
  anchorOf(ferret: string): Promise<TaskRef | null>;
  /**
   * Records why the session's work has no task (`fy task skip`, `config.boardSkip`), replacing any earlier one.
   * `false` when there is no such session.
   */
  skip(ferret: string, skip: BoardSkip): Promise<boolean>;
  /** The standing skip, or `null` when there is none (or the session took a task since). */
  skipOf(ferret: string): Promise<BoardSkip | null>;
}

// ---------------------------------------------------------------------------------------------------
// Derived at read time (U5, U7)
// ---------------------------------------------------------------------------------------------------

/** How a task is doing, as the activity deriver judges it. */
export interface TaskActivityFacts {
  readonly lastTouchedAt: string | null;
  readonly touchedBy: string | null;
  readonly activity: TaskActivity;
  /** The one line of the card that says where it is now, in words with no ids: why it stands, else where its loop is. Absent: neither. */
  readonly loopNow?: string;
  /** Why it stands (`why-stands.ts`): somebody is on it, or it waits for something. */
  readonly stands?: StandsWhy;
}

/** What the lead of a task was told last, by whoever told it (`leads-told.ts`). */
export interface LeadToldReader {
  of(task: string): Omit<LeadTold, 'task'> | undefined;
  /** What the lead of a ferret was told last about that ferret. */
  about?(ferret: string): Omit<FerretTold, 'ferret'> | undefined;
  /** The times in which nobody looked. */
  asleep?(): readonly Asleep[];
}

/** What the Board holds of where each task's loop is (`LoopNowBoard`): the words of the card's line, as the activity deriver reads them. */
export interface LoopNowReader {
  line(task: string): string | undefined;
}

/**
 * What the activity deriver judges a board by: every task (a parent's roll-up needs its children) and the agenda's answer (a task whose agenda carries its open ask is never stale).
 */
export interface ActivityInputs {
  readonly cards: readonly Task[];
  readonly index: BoardIndex;
  readonly asks: ReadonlyMap<TaskId, TaskAsks>;
  /** Which tasks have a round run now: a run holds its task, so it is never orphaned or stale while it runs. Absent: none is known. */
  readonly rounds?: { has(id: TaskId): boolean; settling?(): boolean };
}

/** Liveness, from session state (`LivenessActivityDeriver`). */
export interface ActivityDeriver {
  derive(inputs: ActivityInputs): Promise<ReadonlyMap<TaskId, TaskActivityFacts>>;
}

/** The open asks that carry a task. */
export interface TaskAsks {
  /** Every open ask of a ferret that mentions the task and is not a helper's to its lead: what its page lists. */
  readonly open: readonly AskRef[];
  /** Whether a question waits for the owner now (a hint for the badge and the group; a put-off one and a helper's do not count). */
  readonly ownerWaits?: boolean;
}

/** Asks' link to tasks: which open asks name each task. A task only DERIVES from it; the task holds no copy. */
export interface TaskAskLinkSource {
  /** The open asks on `tasks`: one Asks read, whatever the size of the board. */
  asksFor(tasks: readonly Task[], signal?: AbortSignal): Promise<ReadonlyMap<TaskId, TaskAsks>>;
}

// ---------------------------------------------------------------------------------------------------
// Side effects
// ---------------------------------------------------------------------------------------------------

/**
 * Registers the git repository a ferret on the Unfiled board stands in and moves the ferret onto that project's
 * board (U3's `ProjectAdoption`). `null` leaves it Unfiled.
 */
export interface ProjectAdopter {
  adopt(ferret: string): Promise<{ readonly projectId: BoardProjectId } | null>;
}

/** Publishes `board.changed` on the fleet feed, journalled on `ferret`'s event log. */
export interface BoardChangeSink {
  changed(ferret: string, event: BoardChangedEvent): Promise<void>;
}

/** Where the board reports what it could not do after a write had already committed. */
export interface BoardDiagnostics {
  warn(message: string): void;
}

export interface BoardClock {
  /** The instant to stamp on what is about to be written. */
  now(): string;
}

/**
 * An ask the owner answered, as the opt-in rule reads it (`opt-in.ts`): who raised it, what it asked, and how it was
 * answered. The adapter builds it from `AsksApiV2.show` (machine-wide `A12`).
 */
export interface AnsweredAsk {
  readonly raisedBy: 'ferret' | 'daemon' | 'owner';
  /** The ferret that raised it, when `raisedBy` is `ferret`. */
  readonly raisedByFerret?: string;
  /** Its subject (and title, when it has one): the question as asked. */
  readonly subject: string;
  readonly title?: string;
  /** The labels of its options; a yes/no asks exactly Yes and No. */
  readonly options: readonly string[];
  /** The answer, when there is one: who gave it and which option it chose. */
  readonly answer?: { readonly by: 'owner' | 'other'; readonly choice?: string };
}

/**
 * What the opt-in rule reads to decide whether a ferret may make a task (`opt-in.ts`, docs/board.md § A project's board is on
 * unless you turn it off): each board's switch, its name, and the caller's own answered asks.
 */
export interface BoardOptIn {
  /** Whether the project's board is switched on. A switch that cannot be read throws; the rule reads that as off. */
  isOn(projectId: BoardProjectId): Promise<boolean>;
  /** The board's name, as a refusal says it. */
  nameOf(projectId: BoardProjectId): Promise<string>;
  /** Whether the Agenda runs: a refusal names no agenda and no way to ask through it while it does not. Absent: it runs. */
  agendaOn?(): boolean;
  /** The answered ask `id` on `ferret`'s own ledger; `undefined` when there is none. */
  answered(ferret: string, id: string): Promise<AnsweredAsk | undefined>;
}

/** What the owner said to a session, for deciding whether a task's ask is theirs. */
export interface OwnerWords {
  /** Best effort by default. Strict reads reject incomplete/unreadable records instead of guessing nobody spoke. */
  said(ferret: string, options?: { readonly strict?: boolean }): Promise<readonly string[]>;
}

/** An open ask on a ferret's own ledger that a task may be made to carry out. */
export interface AskThread {
  readonly raisedBy: 'ferret' | 'daemon' | 'owner';
  readonly raisedByFerret?: string;
  /** A gate ask or a notice carries no task. */
  readonly gate: boolean;
  readonly notice: boolean;
  /** The task it is already linked to, when it is. */
  readonly card: TaskRef | null;
  /** The thread is a TOPIC: it carries many top-level tasks, so it is never "already linked" (Work wiring E7b). */
  readonly topic?: boolean;
  /** The id of the topic an AGENDA thread belongs to (its own topic, not an old item that names itself); absent when it has none. */
  readonly topicId?: string;
}

/** The asks a task may be made to carry out (`fy task new --thread`): linked to the task, nothing more. */
export interface BoardThreads {
  /** The OPEN ask `id` on `ferret`'s ledger; `undefined` when there is none. A read that fails throws. */
  open(ferret: string, id: string): Promise<AskThread | undefined>;
  /** Links the open ask `id` to `task`, refusing one already linked to another task. */
  link(
    ferret: string,
    id: string,
    task: TaskRef,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
}
