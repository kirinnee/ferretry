/**
 * The board's source of truth: `board.sqlite`, on a worker thread (`kernel/worker-db`, PLAN §2.2 and §3).
 *
 * - **Nothing is held in memory.** Boot reads no card; every read is one indexed query, or a scan in pages that are
 *   dropped as it goes. A card is its row (the task without its history), its history rows and its link rows.
 * - **A card's history is never read whole.** Every task read carries a WINDOW of the history: the structural events
 *   (`bulk = 0`: moves, links, dependencies, claims…, newest {@link Window.structural}) and the newest
 *   {@link Window.tail} events of any kind. The pile of notes behind it is the card's child page ({@link cardEvents}).
 *   Each events read is one `page` (256 KiB): over it the read is split by card, then the window halves; a card that
 *   still does not fit is quarantined for that read instead of failing the board.
 * - **One task write = ONE mutation**: the card row guarded on `version` (`expectChanges: 1`), one row per NEW history
 *   entry (a move is one), the link rows only when they changed, a `changes` mark, and the request row — committed together or not at all. A write that lost a race is `version-conflict`.
 * - **Exactly once** (PLAN §4): a write that carries a {@link WriteStamp} whose caller, id and digest were already
 *   answered returns BEFORE `decide` runs, so a retry repeats no hook and no side effect. Another digest under the
 *   same id is refused. A create's stamp covers the id allocation too: the probe comes first, then the counter and the
 *   insert are one mutation. A write with no stamp is the daemon's own: its request id is deterministic (the card and
 *   the version it moves from), never random. The stored answer is small: the card id and the version it reached.
 * - **Writes are serialized per task** (the keyed serial), so two writes to one task never interleave and writes to
 *   different tasks never wait on each other.
 * - **A card that no longer parses is quarantined**, never fatal: left where it is, excluded from reads, reported in
 *   each scan's `quarantined`, and refused by {@link write}, since overwriting it would replace the evidence.
 * - **Ids are never reused**: the counter lives in the same file and moves in a guarded mutation.
 */
import {
  type BoardProjectId,
  type BoardQuarantinedTask,
  CardEventSchema,
  type CardStage,
  CardSchema,
  factsFromHistory,
  type Task,
  type TaskEvent,
  type TaskId,
  type TaskKind,
  TASK_KIND_PREFIX,
} from '../../../contract/index.ts';
import type { DbFailure, DbResult } from '@ferretry/kernel/worker-db';
import { BOARD_UNSURE_MESSAGE } from '../../../contract/unsure.ts';
import { readClosedCount } from './closed-count.ts';
import type { BoardDb } from './lazy-db.ts';
import {
  type BoardChanges,
  type BoardCreated,
  type BoardDiagnostics,
  type BoardEventsPage,
  type BoardScope,
  type BoardSnapshot,
  type WorkAtOptions,
  type BoardStore,
  BoardUnavailableError,
  type BoardWrite,
  BoardError,
  type ClosedCountScope,
  type LanePageCursor,
  type Between,
  type DonePageCursor,
  type LaneRef,
  type TaskPage,
  type WriteGuard,
  type WriteOptions,
  type WriteStamp,
} from '../../lib/board/index.ts';
import type { SerialRun } from '../../lib/projects/serial.ts';
import {
  CARD_COLUMNS,
  type CardRow,
  cardParams,
  cardRow,
  type FactLink,
  joinTask,
  linkRows,
  type Locality,
} from './card-rows.ts';
import { COLUMN_LIST, INSERT_TASK_SQL } from './board-db-sql.ts';
import { gatherRows } from './gather-rows.ts';
import { requireRowBudget } from './row-budget.ts';
import { SPEC_COLUMNS, type SpecText, specStatements, withSpecText } from './work-rows.ts';
import { type Window, windowSql } from './card-window.ts';
import { TopicWake } from './topic-wake.ts';
import { workHeldBy } from './work-held.ts';
import { workAtSql } from './work-at.ts';
import { readWorkAt } from '../../lib/work/work-at.ts';
import { WorkTree } from './work-tree.ts';
import { MAX_COUNTER, type TaskWriteHost, writeTask } from './task-write.ts';
import { writeTogether } from './task-write-together.ts';
import type { TogetherStore, TogetherWrite } from '../../lib/board/merge/ports.ts';
import { counterStatement, eventStatement, linkStatements, self, staleError, stampOf } from './write-parts.ts';

/** A stored card that does not parse: refused a write, and said so on a read (never served, never replaced). */
class CardQuarantinedError extends BoardUnavailableError {}

/** Cards one scan call reads; a call that answers `too-large` is retried with half. */
const SCAN_PAGE = 25;
/** Ids one `IN (…)` read names (and cards whose events one read joins); halved on `too-large`. */
const IN_CHUNK = 25;
/** Cards a neighbourhood gathers at most: a card with more live descendants than this is not drawn whole. */
const MAX_NEIGHBOURS = 5_000;
/** Events one child page holds at most (it is also capped by bytes: a page that is too large is halved). */
const MAX_EVENTS_PAGE = 100;
/** The newest events of any kind a task read carries beside its structural ones, by default. */
const DEFAULT_TAIL = 5;

/** A scan of the open set: the structural events the derivations walk and the newest few. */
const OPEN_WINDOW: Window = { structural: 60, tail: DEFAULT_TAIL };
/** A scan of every card (closed ones included): the same structural events, and only the newest one besides. */
const ALL_WINDOW: Window = { structural: 60, tail: 1 };

export type { Window };

interface StoredCard extends CardRow {
  readonly version: number;
}

const SELECT_CARD = `SELECT ${COLUMN_LIST}, version FROM tasks`;
const UPDATE_COLUMNS = CARD_COLUMNS.filter(column => column !== 'id')
  .map(column => `${column} = ?`)
  .join(', ');
const OPEN_WHERE = "archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed')";

/** A lane page's statement: the lane index in order, then the keyset step past the last row of the page before. */
export const lanePageSql = (keyed: boolean, limit: number, visibility: 'public' | 'private' = 'public'): string =>
  `${SELECT_CARD} WHERE project = ? AND category = ? AND lane = ? AND visibility = '${visibility}' AND archived_at IS NULL${
    keyed
      ? ' AND (ord_key > ? OR (ord_key = ? AND updated_at < ?) OR (ord_key = ? AND updated_at = ? AND idk > ?))'
      : ''
  } ORDER BY ord_key, updated_at DESC, idk LIMIT ${limit}`;

/**
 * A project's finished tasks by when they ended: the live ones from `tasks_archive` (closed by `closed_at`), the archived ones from
 * `tasks_archived` (what ended since an instant was archived after it). The one sort is over those ids.
 */
export const donePageSql = (keyed: boolean, limit: number): string => {
  const mine = `project = ? AND lane = 'done' AND visibility = 'public' AND dropped = 0 AND parent IS NULL${
    keyed ? ' AND (closed_at < ? OR (closed_at = ? AND id > ?))' : ''
  }`;
  return `${SELECT_CARD} WHERE id IN (SELECT id FROM tasks INDEXED BY tasks_archive WHERE archived_at IS NULL AND category = 'closed' AND closed_at >= ? AND ${mine} UNION ALL SELECT id FROM tasks INDEXED BY tasks_archived WHERE archived_at IS NOT NULL AND archived_at >= ? AND closed_at >= ? AND ${mine}) ORDER BY closed_at DESC, id LIMIT ${limit}`;
};

/** A parent's live children by id: `tasks_parent` (parent, id) in order, then the keyset step past the last id. `gone`: all of them. */
export const childPageSql = (keyed: boolean, limit: number, gone = false): string =>
  `${SELECT_CARD} WHERE parent = ?${gone ? '' : ' AND dropped = 0 AND archived_at IS NULL'}${keyed ? ' AND id > ?' : ''} ORDER BY id LIMIT ${limit}`;

/**
 * The cards these ferrets own or hold, by id: the ids from `tasks_owner` and `tasks_assignee` (each a range per ferret),
 * united and ordered, then the rows by primary key. `count` ferrets, so the statement names that many marks twice. `gone` adds the
 * archived ones: no index has them by ferret, so they are the ones archived since an instant (`tasks_archived`; what was archived before
 * it had ended before it), of these ferrets and made before a second instant.
 */
export const ferretPageSql = (count: number, keyed: boolean, limit: number, gone = false): string => {
  const list = Array.from({ length: count }, () => '?').join(', ');
  const step = keyed ? ' AND id > ?' : '';
  const archived = gone
    ? ` UNION SELECT id FROM tasks INDEXED BY tasks_archived WHERE archived_at IS NOT NULL AND archived_at >= ? AND created_at < ? AND (owner IN (${list}) OR assignee IN (${list}))${step}`
    : '';
  return `${SELECT_CARD} WHERE id IN (SELECT id FROM tasks WHERE owner IN (${list}) AND archived_at IS NULL${step} UNION SELECT id FROM tasks WHERE assignee IN (${list}) AND archived_at IS NULL${step}${archived}) ORDER BY id LIMIT ${limit}`;
};

/** A lane's count: the project's range of `tasks_lane` (public, unarchived); dropped cards are not in a lane's number. */
export const LANE_COUNTS_SQL =
  "SELECT lane, count(*) AS n FROM tasks WHERE project = ? AND visibility = 'public' AND archived_at IS NULL AND dropped = 0 GROUP BY lane LIMIT 500";

/** The window a page's cards carry: the structural events and the newest `tail` (default 5). */
const windowOf = (tail: number | undefined): Window => ({ structural: 60, tail: tail ?? DEFAULT_TAIL });

/**
 * A whole-board scan's statement: paged on an index (`tasks_open` for the open set, `tasks_idk` for the rest). `'all'` is
 * every UNARCHIVED card, closed ones included: an archived row is never read by a scan.
 */
export const scanSql = (scope: BoardScope, limit: number): string =>
  // Named, because both partial indexes can serve either scan and the planner must not walk the wider one for the open set.
  `${SELECT_CARD} INDEXED BY ${scope === 'open' ? 'tasks_open' : 'tasks_idk'} WHERE ${scope === 'open' ? OPEN_WHERE : 'archived_at IS NULL'} AND idk > ? ORDER BY idk LIMIT ${limit}`;

const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

/** The cards by id, as `many()` reads them: a primary-key lookup per id. */
export const cardsByIdSql = (count: number): string => `${SELECT_CARD} WHERE id IN (${marks(count)})`;

/** Which of `count` cards are archived: a primary-key lookup per id. */
export const archivedAmongSql = (count: number): string =>
  `SELECT id FROM tasks WHERE id IN (${marks(count)}) AND archived_at IS NOT NULL`;

/** What the store needs besides the database. */
export interface SqliteTaskStoreOptions {
  readonly db: BoardDb;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  /** This daemon's id: a ref to another machine's card is not a row this store can look up. */
  readonly machineId: () => string | undefined;
  /** The time a restarted archive is stamped with (the kernel clock). */
  readonly now: () => string;
  /** A write changed what makes a card run on a topic: that topic's ask id, before and after (`topic-wake.ts`); called AFTER the write committed. */
  readonly attached?: (topicAskId: string) => Promise<void>;
  /** Which tasks have a round run now: a task at work with one is written under Doing (`round-runs.ts`). Absent: none is known. */
  readonly rounds?: { has(id: TaskId): boolean; settling?(): boolean };
}

interface Loaded {
  readonly task: Task;
  readonly version: number;
  readonly closedAt: string | null;
}

export class SqliteTaskStore implements BoardStore, TogetherStore {
  /** The tree rules of a write: depth, and the tasks below a moved topic or parent (`work-tree.ts`). */
  private readonly tree: WorkTree;
  /** Which topics a write may have put to work (`topic-wake.ts`). */
  private readonly topicWake: TopicWake;

  constructor(private readonly options: SqliteTaskStoreOptions) {
    this.tree = new WorkTree(
      options.db,
      task => (task.parent !== null && this.local(task.parent.machineId) ? task.parent.id : undefined),
      options.now,
    );
    this.topicWake = new TopicWake({
      attached: options.attached,
      diagnostics: options.diagnostics,
      machineId: options.machineId,
      tree: this.tree,
      many: async ids => await this.many(ids),
      get: async id => await this.get(id),
    });
    this.writing = {
      db: options.db,
      serial: options.serial,
      local: this.local,
      tree: this.tree,
      load: id => this.load(id, DEFAULT_TAIL),
      nextOf: prefix => this.nextOf(prefix),
      cardStatements: (task, loaded) => this.cardStatements(task, loaded),
      unwrap: result => this.saved(result),
      wrote: async (task, before) => await this.topicWake.written(task, before),
    };
  }

  private get db(): BoardDb {
    return this.options.db;
  }

  private readonly local: Locality = machineId => machineId === undefined || machineId === this.options.machineId();

  /** What a task write takes of this store (`task-write.ts`). */
  private readonly writing: TaskWriteHost;

  async allocateId(kind: TaskKind): Promise<TaskId> {
    const prefix = TASK_KIND_PREFIX[kind];
    return await this.options.serial.run('board:counters', async () => {
      const next = await this.nextOf(prefix);
      this.saved(
        await this.db.mutate({
          request: self(`counter:${prefix}:${next}`),
          statements: [counterStatement(prefix, next)],
        }),
      );
      return `${prefix}${next}` as TaskId;
    });
  }

  async create<T>(
    kind: TaskKind,
    make: (id: TaskId) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
  ): Promise<BoardCreated<T>> {
    const prefix = TASK_KIND_PREFIX[kind];
    return await this.options.serial.run('board:counters', async () => {
      if (stamp !== undefined) {
        const seen = await this.replayOf(stamp);
        if (seen !== undefined) return { id: seen.id as TaskId, replayed: true, result: undefined };
      }
      const next = await this.nextOf(prefix);
      const id = `${prefix}${next}` as TaskId;
      const decision = await make(id);
      if (decision.task === null) throw new BoardUnavailableError(`a create of ${id} stored nothing`);
      if (decision.task.id !== id)
        throw new BoardUnavailableError(`a create of ${id} tried to store ${decision.task.id}`);
      // The card's facts are folded from its history here, in the same transaction that stores the history.
      const parsed = CardSchema.parse(decision.task);
      const task: Task = { ...parsed, facts: factsFromHistory(parsed.history) };
      const request = stamp === undefined ? self(`create:${id}`) : stampOf(stamp, { id, version: 1 });
      const own = [
        counterStatement(prefix, next),
        ...this.cardStatements(task, undefined),
        ...specStatements(task, undefined),
      ];
      const tree = this.tree.statements(task, undefined, own.length);
      const sent = await this.db.mutate({
        request,
        statements: [
          ...own,
          ...tree.statements,
          ...task.history.map(eventStatement(id)),
          ...linkStatements(id, linkRows(task, this.local)).slice(1),
        ],
        changes: [{ entity: 'card', id, tombstone: false }],
      });
      await this.tree.refuse(sent, task, tree.depthAt);
      if (this.saved(sent).replayed) throw staleError();
      await this.topicWake.written(task, undefined);
      return { id, replayed: false, result: decision.result };
    });
  }

  async get(id: TaskId, options: { readonly tail?: number } = {}): Promise<Task | undefined> {
    const loaded = await this.load(id, options.tail ?? DEFAULT_TAIL);
    return loaded?.task;
  }

  async many(ids: readonly TaskId[]): Promise<readonly Task[]> {
    const found: Task[] = [];
    const wanted = [...new Set(ids)];
    for (let at = 0; at < wanted.length; at += IN_CHUNK) {
      const { tasks } = await this.joinRows(await this.rowsOf(wanted.slice(at, at + IN_CHUNK)), OPEN_WINDOW);
      found.push(...tasks);
    }
    return found;
  }

  /** The tasks that failed while a pull request of theirs is still open: their lane is closed, so no read of the open ones has them. */
  async failedWithPulls(): Promise<readonly Task[]> {
    const rows = this.unwrap(
      await this.db.read<{ card_id: string }>(
        `SELECT DISTINCT l.card_id FROM card_links l JOIN tasks t ON t.id = l.card_id WHERE l.kind = 'pr' AND l.state IN ('open', 'unknown') AND t.stage = 'failed' AND t.dropped = 0 AND t.archived_at IS NULL LIMIT ${MAX_NEIGHBOURS}`,
        [],
      ),
    );
    return await this.many(rows.map(row => row.card_id as TaskId));
  }

  async neighbourhood(id: TaskId, options: { readonly tail?: number } = {}): Promise<readonly Task[]> {
    const card = await this.get(id, options).catch((error: unknown) => {
      if (error instanceof CardQuarantinedError)
        throw new BoardError('not-found', `task &${id} is quarantined: its task is damaged and kept as evidence`);
      throw error;
    });
    if (card === undefined) return [];
    const seen = new Map<TaskId, Task>([[id, card]]);
    await this.tree.walkUp(card, seen, ids => this.many(ids));
    // Live descendants, level by level; a loop in `parent` is walked once.
    let level: readonly TaskId[] = [id];
    while (level.length > 0 && seen.size < MAX_NEIGHBOURS) {
      const next: TaskId[] = [];
      for (let at = 0; at < level.length; at += 100) {
        const chunk = level.slice(at, at + 100);
        const rows = this.unwrap(
          await this.db.read<{ id: string }>(
            `SELECT id FROM tasks WHERE parent IN (${marks(chunk.length)}) AND dropped = 0 LIMIT ${MAX_NEIGHBOURS}`,
            chunk,
          ),
        );
        const fresh = rows.map(row => row.id as TaskId).filter(child => !seen.has(child));
        for (const task of await this.many(fresh)) {
          seen.set(task.id, task);
          next.push(task.id);
        }
      }
      level = next;
    }
    // The tasks that came out of a Discovery: its view says how many are open.
    for (const task of await this.many((card.work.next ?? []).filter(each => !seen.has(each)))) seen.set(task.id, task);
    // One hop of dependencies (what it waits on) and dependents (what waits on it).
    const dependencies = card.dependsOn
      .filter(dependency => this.local(dependency.task.machineId))
      .map(each => each.task.id);
    const dependents = this.unwrap(
      await this.db.read<{ card_id: string }>(
        `SELECT card_id FROM card_links WHERE kind = 'depends' AND ref = ? LIMIT ${MAX_NEIGHBOURS}`,
        [id],
      ),
    ).map(row => row.card_id as TaskId);
    for (const task of await this.many([...dependencies, ...dependents].filter(each => !seen.has(each))))
      seen.set(task.id, task);
    return [...seen.values()];
  }

  async childrenOf(ids: readonly TaskId[]): Promise<readonly Task[]> {
    const found: Task[] = [];
    for (let at = 0; at < ids.length; at += 100) {
      const chunk = ids.slice(at, at + 100);
      let after = '';
      for (;;) {
        const { rows, size } = await this.rowsPage(
          `${SELECT_CARD} WHERE parent IN (${marks(chunk.length)}) AND dropped = 0 AND idk > ? ORDER BY idk LIMIT`,
          [...chunk, after],
        );
        if (rows.length === 0) break;
        found.push(...(await this.joinRows(rows, ALL_WINDOW)).tasks);
        after = rows[rows.length - 1]?.idk ?? after;
        if (rows.length < size) break;
      }
    }
    return found;
  }

  async answered(stamp: WriteStamp): Promise<TaskId | undefined> {
    const seen = await this.replayOf(stamp);
    return seen === undefined || seen.id === '' ? undefined : (seen.id as TaskId);
  }

  async replayed(stamp: WriteStamp): Promise<{ readonly answer: unknown } | undefined> {
    const seen = await this.replayOf(stamp);
    return seen === undefined ? undefined : { answer: seen.answer };
  }

  async read(scope: BoardScope = 'all'): Promise<BoardSnapshot> {
    const window = scope === 'open' ? OPEN_WINDOW : ALL_WINDOW;
    const cards: Task[] = [];
    const quarantined: BoardQuarantinedTask[] = [];
    let after = '';
    let page = SCAN_PAGE;
    for (;;) {
      const rows = await this.db.read<StoredCard>(scanSql(scope, page), [after]);
      if (!rows.ok) {
        if (rows.error.kind === 'too-large' && page > 1) {
          page = Math.max(1, Math.floor(page / 2));
          continue;
        }
        this.unwrap(rows);
      }
      const batch = rows.ok ? rows.value : [];
      if (batch.length === 0) break;
      const joined = await this.joinRows(batch, window);
      cards.push(...joined.tasks);
      quarantined.push(...joined.unreadable);
      after = batch[batch.length - 1]?.idk ?? after;
      if (batch.length < page) break;
    }
    return { cards, quarantined };
  }

  async write<T>(
    id: TaskId,
    decide: (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
    options: WriteOptions = {},
    guard: WriteGuard = {},
  ): Promise<T> {
    return await this.options.serial.run(`board:card:${id}`, async () => {
      if (stamp !== undefined && (await this.replayOf(stamp)) !== undefined) {
        stamp.onReplay?.();
        return undefined as T;
      }
      return await writeTask(this.writing, id, decide, stamp, options, guard);
    });
  }

  /** Several tasks in one write (`task-write-together.ts`): a merge, and its undo. */
  async writeTogether<T>(
    ids: readonly TaskId[],
    decide: (held: ReadonlyMap<TaskId, Task>) => Promise<TogetherWrite<T>>,
    stamp?: WriteStamp,
  ): Promise<T> {
    return await writeTogether(
      this.writing,
      ids,
      decide,
      stamp,
      async asked => (await this.replayOf(asked)) !== undefined,
    );
  }

  /** A watch that starts on a stored card keeps its topic too, whatever lane the card is in. */
  async wakeTopicOf(id: TaskId): Promise<void> {
    await this.topicWake.ofCard(id);
  }

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  // reads beyond the scans: the primitives the lane pages, the child pages and the header counts are built on
  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One page of a lane's public, unarchived cards in board order (manual `order` first, unordered last, then the most
   * recently changed, then the id), from the lane index. `after` is the opaque cursor of the page before. Each card
   * carries its structural events and the newest `tail` (default 5): the rest is the child page.
   */
  async lanePage(
    lane: LaneRef,
    page: { readonly limit: number; readonly after?: LanePageCursor; readonly tail?: number },
  ): Promise<TaskPage<LanePageCursor>> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const after = page.after;
    // The rows come in as many statements as the worker's read cap needs (halving on `too-large`), in the same order.
    const rows = this.unwrap(
      await gatherRows<StoredCard & { ord_key: number }, LanePageCursor>({
        wanted: limit + 1,
        start: after,
        read: async (from, count) =>
          await this.db.read<StoredCard & { ord_key: number }>(
            lanePageSql(from !== undefined, count, lane.visibility),
            [
              lane.project,
              lane.category,
              lane.lane,
              ...(from === undefined
                ? []
                : [from.ordKey, from.ordKey, from.updatedAt, from.ordKey, from.updatedAt, from.idk]),
            ],
          ),
        cursorOf: row => ({ ordKey: row.ord_key, updatedAt: row.updated_at, idk: row.idk }),
      }),
    );
    const shown = rows.slice(0, limit);
    const { tasks } = await this.joinRows(shown, windowOf(page.tail));
    const last = shown.at(-1);
    return {
      cards: tasks,
      next:
        rows.length > limit && last !== undefined
          ? { ordKey: last.ord_key, updatedAt: last.updated_at, idk: last.idk }
          : null,
    };
  }

  /** A project's finished public tasks, the archived ones too, the newest end first (see `donePageSql`). */
  async donePage(
    project: BoardProjectId,
    page: { readonly since: string; readonly limit: number; readonly after?: DonePageCursor; readonly tail?: number },
  ): Promise<TaskPage<DonePageCursor>> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const { since } = page;
    const cursorOf = (row: StoredCard): DonePageCursor => ({ closedAt: row.closed_at ?? since, id: row.id as TaskId });
    const rows = this.unwrap(
      await gatherRows<StoredCard, DonePageCursor>({
        wanted: limit + 1,
        start: page.after,
        read: async (from, count) => {
          const mine = [project, ...(from === undefined ? [] : [from.closedAt, from.closedAt, from.id])];
          return await this.db.read<StoredCard>(donePageSql(from !== undefined, count), [
            since,
            ...mine,
            since,
            since,
            ...mine,
          ]);
        },
        cursorOf,
      }),
    );
    const shown = rows.slice(0, limit);
    const { tasks, unreadable } = await this.joinRows(shown, windowOf(page.tail));
    const last = shown.at(-1);
    return {
      cards: tasks,
      next: rows.length > limit && last !== undefined ? cursorOf(last) : null,
      ...unreadOf(unreadable),
    };
  }

  /** A parent's live children by id (`tasks_parent`), any visibility: the Steps child page and a task's embed. */
  async childPage(
    parent: TaskId,
    page: { readonly limit: number; readonly after?: TaskId; readonly tail?: number; readonly gone?: boolean },
  ): Promise<TaskPage<TaskId>> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const rows = this.unwrap(
      await gatherRows<StoredCard, TaskId>({
        wanted: limit + 1,
        start: page.after,
        read: async (from, count) =>
          await this.db.read<StoredCard>(childPageSql(from !== undefined, count, page.gone), [
            parent,
            ...(from === undefined ? [] : [from]),
          ]),
        cursorOf: row => row.id as TaskId,
      }),
    );
    return await this.idPage(rows, limit, page.tail);
  }

  /**
   * The cards these ferrets own or are assigned, by id, any visibility. The two indexes (`tasks_owner`, `tasks_assignee`)
   * each give the ids; the union is bounded by what those ferrets hold (a few dozen live cards), so its one small
   * temporary sort is the named exception of the EXPLAIN test.
   */
  async ferretPage(
    ferrets: readonly string[],
    page: { readonly limit: number; readonly after?: TaskId; readonly tail?: number; readonly gone?: Between },
  ): Promise<TaskPage<TaskId>> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const names = [...new Set(ferrets)].slice(0, 32);
    const { gone } = page;
    const rows = this.unwrap(
      await gatherRows<StoredCard, TaskId>({
        wanted: limit + 1,
        start: page.after,
        read: async (from, count) =>
          await this.db.read<StoredCard>(ferretPageSql(names.length, from !== undefined, count, gone !== undefined), [
            ...names,
            ...(from === undefined ? [] : [from]),
            ...names,
            ...(from === undefined ? [] : [from]),
            ...(gone === undefined
              ? []
              : [gone.from, gone.to, ...names, ...names, ...(from === undefined ? [] : [from])]),
          ]),
        cursorOf: row => row.id as TaskId,
      }),
    );
    return await this.idPage(rows, limit, page.tail);
  }

  /** The Work tasks standing at these stages (see `work-at.ts`). */
  async workAt(stages: readonly CardStage[], options?: WorkAtOptions): Promise<readonly Task[]> {
    if (stages.length === 0) return [];
    return await readWorkAt(
      {
        rows: async (after, limit) => {
          const read = await this.db.read<StoredCard>(workAtSql(stages.length, limit), [...stages, after]);
          return !read.ok && read.error.kind === 'too-large' ? 'too-large' : this.unwrap(read);
        },
        join: async rows => await this.joinRows(rows, OPEN_WINDOW),
      },
      options,
    );
  }

  /** Every Work task that holds an OPEN dispatcher intent or a record of a launched helper, dropped and archived ones included (the reconciler's read). */
  async openIntents(): Promise<readonly Task[]> {
    return await readWorkAt(
      {
        rows: async (after, limit) => {
          const read = await this.db.read<StoredCard>(
            `${SELECT_CARD} INDEXED BY tasks_intent WHERE intent = 1 AND idk > ? ORDER BY idk LIMIT ${limit}`,
            [after],
          );
          return !read.ok && read.error.kind === 'too-large' ? 'too-large' : this.unwrap(read);
        },
        join: async rows => await this.joinRows(rows, OPEN_WINDOW),
      },
      // An intent on a row that cannot be read whole is never skipped: it may owe an effect, so the whole read refuses.
      { requireWhole: true },
    );
  }

  /** One Work task per live ferret per project it holds Work in, whatever became of it (see `work-held.ts`). */
  async workHeldBy(ferrets: readonly string[]): Promise<readonly Task[]> {
    return await workHeldBy(ferrets, {
      rows: async (sql, params) => {
        const read = await this.db.read<StoredCard>(sql, params);
        return !read.ok && read.error.kind === 'too-large' ? 'too-large' : this.unwrap(read);
      },
      join: async rows => await this.joinRows(rows, OPEN_WINDOW),
      revision: async () => await this.version(),
    });
  }

  private async idPage(
    rows: readonly StoredCard[],
    limit: number,
    tail: number | undefined,
  ): Promise<TaskPage<TaskId>> {
    const shown = rows.slice(0, limit);
    const { tasks, unreadable } = await this.joinRows(shown, windowOf(tail));
    const last = shown.at(-1);
    return {
      cards: tasks,
      next: rows.length > limit && last !== undefined ? (last.id as TaskId) : null,
      ...unreadOf(unreadable),
    };
  }

  /** Each lane's count for a project: one range of `tasks_lane` (public, unarchived), dropped cards left out. */
  async laneCounts(project: BoardProjectId): Promise<Readonly<Record<string, number>>> {
    const rows = this.unwrap(await this.db.page<{ lane: string; n: number }>(LANE_COUNTS_SQL, [project]));
    return Object.fromEntries(rows.map(row => [row.lane, row.n]));
  }

  async version(): Promise<number> {
    // A cursor no change can be newer than: the answer holds no rows, only the counter.
    return this.unwrap(await this.db.changesSince(Number.MAX_SAFE_INTEGER, 1)).version;
  }

  async changesSince(since: number, limit: number): Promise<BoardChanges> {
    const answer = this.unwrap(await this.db.changesSince(since, limit + 1));
    const newest = new Map<string, boolean>();
    for (const row of answer.rows.slice(0, limit)) if (row.entity === 'card') newest.set(row.id, row.tombstone);
    const ids = [...newest.keys()] as TaskId[];
    // A write to a card that stays archived is a change mark but not a live card: it is `gone`, never served as live.
    const archived = await this.archivedAmong(ids.filter(id => newest.get(id) !== true));
    return {
      changed: ids.filter(id => newest.get(id) !== true && !archived.has(id)),
      gone: ids.filter(id => newest.get(id) === true || archived.has(id)),
      reset: answer.reset,
      version: answer.version,
      more: answer.rows.length > limit,
    };
  }

  /** Which of these cards are archived: one primary-key read per chunk. */
  private async archivedAmong(ids: readonly TaskId[]): Promise<ReadonlySet<TaskId>> {
    const found = new Set<TaskId>();
    for (let at = 0; at < ids.length; at += IN_CHUNK) {
      const chunk = ids.slice(at, at + IN_CHUNK);
      const rows = this.unwrap(await this.db.read<{ id: string }>(archivedAmongSql(chunk.length), chunk));
      for (const row of rows) found.add(row.id as TaskId);
    }
    return found;
  }

  /** A card's history, newest first: the `limit` events before `before` (a `seq`), or its last `limit`. 256 KiB a page at most. */
  async cardEvents(id: TaskId, page: { readonly before?: number; readonly limit: number }): Promise<BoardEventsPage> {
    let limit = Math.max(1, Math.min(page.limit, MAX_EVENTS_PAGE));
    for (;;) {
      const rows = await this.db.page<{ seq: number; data: string }>(
        `SELECT seq, data FROM card_events WHERE card_id = ?${page.before === undefined ? '' : ' AND seq < ?'} ORDER BY seq DESC LIMIT ${limit + 1}`,
        page.before === undefined ? [id] : [id, page.before],
      );
      if (!rows.ok && rows.error.kind === 'too-large' && limit > 1) {
        limit = Math.max(1, Math.floor(limit / 2));
        continue;
      }
      const found = this.unwrap(rows);
      const shown = found.slice(0, limit);
      const events: TaskEvent[] = [];
      for (const row of shown) {
        const event = parseEvent(row.data);
        if (event === undefined) throw new BoardUnavailableError(`event ${row.seq} of ${id} does not parse`);
        events.push(event);
      }
      const last = shown.at(-1);
      return { events, before: found.length > limit && last !== undefined ? last.seq : null };
    }
  }

  /** How many closed cards the scope holds (not dropped, not archived): one indexed count, nothing read. */
  closedCount = async (scope: ClosedCountScope) => this.unwrap(await readClosedCount(this.db, scope));

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The next number of a counter (1 for a counter never used). */
  private async nextOf(prefix: string): Promise<number> {
    const row = this.unwrap(
      await this.db.read<{ next: number }>('SELECT next FROM counters WHERE prefix = ? LIMIT 1', [prefix]),
    )[0];
    const next = row?.next ?? 1;
    if (next < 1 || next > MAX_COUNTER) throw new BoardUnavailableError(`the ${prefix} id counter is exhausted`);
    return next;
  }

  /** The answer stored for this stamp, or `undefined` when it was never answered; another digest under its id is refused. */
  private async replayOf(stamp: WriteStamp): Promise<{ readonly id: string; readonly answer: unknown } | undefined> {
    const seen = this.unwrap(
      await this.db.read<{ digest: string; result: string }>(
        'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
        [stamp.caller, stamp.requestId],
      ),
    )[0];
    if (seen === undefined) return undefined;
    if (seen.digest !== stamp.digest)
      throw new BoardError('invalid', `request ${stamp.requestId} was already used for another request`);
    const answered = JSON.parse(seen.result) as { id?: unknown; answer?: unknown } | null;
    return { id: typeof answered?.id === 'string' ? answered.id : '', answer: answered?.answer ?? undefined };
  }

  /** The statements that store a card's row: an insert for a new one, else the update guarded on the version it was read at. */
  private cardStatements(task: Task, loaded: Loaded | undefined) {
    const row = cardRow(task, this.local, loaded?.closedAt ?? null, this.options.rounds?.has(task.id) === true);
    requireRowBudget(task, row);
    return [
      loaded === undefined
        ? {
            sql: INSERT_TASK_SQL,
            params: cardParams(row),
            expectChanges: 1,
          }
        : {
            // A write that leaves the card OPEN brings it back from the archive (H1, as a session's archive does); a write
            // to a card that stays closed and archived restarts the purge clock (N1): it stays archived, from now.
            sql: `UPDATE tasks SET ${UPDATE_COLUMNS}${
              row.closed_at === null
                ? ', archived_at = NULL'
                : ', archived_at = CASE WHEN archived_at IS NULL THEN NULL ELSE ? END'
            }, version = version + 1 WHERE id = ? AND version = ?`,
            params: [
              ...cardParams(row).slice(1),
              ...(row.closed_at === null ? [] : [this.options.now()]),
              task.id,
              loaded.version,
            ],
            expectChanges: 1,
          },
    ];
  }

  /** The card with a window of its history (its structural events and its newest `tail`), or `undefined`; a card that does not parse is refused loudly. */
  private async load(id: TaskId, tail: number): Promise<Loaded | undefined> {
    // One statement: the row and the spec text beside it are the same snapshot, whatever commits between two reads.
    const row = this.unwrap(
      await this.db.read<StoredCard & SpecText>(
        `SELECT ${COLUMN_LIST}, version, ${SPEC_COLUMNS} FROM tasks WHERE id = ? LIMIT 1`,
        [id],
      ),
    )[0];
    return row === undefined ? undefined : await this.loadedOf(row, tail);
  }

  private async loadedOf(row: StoredCard & SpecText, tail: number): Promise<Loaded> {
    const joined = await this.joinRows([row], { structural: OPEN_WINDOW.structural, tail });
    // A point read carries the spec's text (a page never does); a summary and text that are not one spec quarantine the task.
    const read = joined.tasks[0];
    const task = read === undefined ? undefined : withSpecText(read, row);
    if (task === undefined)
      throw new CardQuarantinedError(
        `task ${row.id} is quarantined (${joined.unreadable[0]?.reason ?? 'its spec text does not match its summary'}); refusing to overwrite the damaged task`,
      );
    return { task, version: row.version, closedAt: row.closed_at };
  }

  /** A page of rows (the statement ends in `LIMIT`; the page size is appended); a read that answers `too-large` is halved, and the size finally used comes back: only a page shorter than THAT is the last. */
  private async rowsPage(
    sqlWithoutLimit: string,
    params: readonly unknown[],
  ): Promise<{ readonly rows: readonly StoredCard[]; readonly size: number }> {
    let size = SCAN_PAGE;
    for (;;) {
      const rows = await this.db.read<StoredCard>(`${sqlWithoutLimit} ${size}`, params);
      if (!rows.ok && rows.error.kind === 'too-large' && size > 1) {
        size = Math.max(1, Math.floor(size / 2));
        continue;
      }
      return { rows: this.unwrap(rows), size };
    }
  }

  /** These cards' rows, `IN_CHUNK` at a time; a read that answers `too-large` is split. */
  private async rowsOf(ids: readonly string[]): Promise<readonly StoredCard[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.read<StoredCard>(cardsByIdSql(ids.length), ids);
    if (!rows.ok && rows.error.kind === 'too-large' && ids.length > 1) {
      const half = Math.ceil(ids.length / 2);
      return [...(await this.rowsOf(ids.slice(0, half))), ...(await this.rowsOf(ids.slice(half)))];
    }
    return this.unwrap(rows);
  }

  /**
   * The window of each of these cards' history, as the stored event JSON in `seq` order. A card whose events do not fit
   * one page is read with a smaller window; one that still does not fit is `undefined` (unreadable for this read).
   */
  private async eventsOf(ids: readonly string[], window: Window): Promise<Map<string, readonly string[] | undefined>> {
    const found = new Map<string, readonly string[] | undefined>();
    if (ids.length === 0) return found;
    const params = ids.flatMap(id => [...(window.structural > 0 ? [id] : []), ...(window.tail > 0 ? [id] : [])]);
    const rows = await this.db.page<{ card_id: string; seq: number; data: string }>(
      windowSql(ids.length, window),
      params,
    );
    if (!rows.ok && rows.error.kind === 'too-large') {
      if (ids.length > 1) {
        const half = Math.ceil(ids.length / 2);
        for (const part of [ids.slice(0, half), ids.slice(half)])
          for (const [id, events] of await this.eventsOf(part, window)) found.set(id, events);
        return found;
      }
      if (window.structural > 1 || window.tail > 1)
        return await this.eventsOf(ids, {
          structural: Math.floor(window.structural / 2),
          tail: Math.max(1, Math.floor(window.tail / 2)),
        });
      found.set(ids[0] ?? '', undefined);
      return found;
    }
    const byCard = new Map<string, Map<number, string>>(ids.map(id => [id, new Map()]));
    for (const row of this.unwrap(rows)) byCard.get(row.card_id)?.set(row.seq, row.data);
    for (const [id, events] of byCard)
      found.set(
        id,
        [...events.entries()].sort(([left], [right]) => left - right).map(([, data]) => data),
      );
    return found;
  }

  /**
   * The link rows that hold card facts (file claims with their time, released waits, claim-time dependencies, the moments) of these
   * cards: one indexed read on the primary key, split when a page is too large.
   */
  private async factLinksOf(ids: readonly string[]): Promise<readonly (FactLink & { readonly card_id: string })[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.read<FactLink & { card_id: string }>(
      `SELECT card_id, kind, ref, state, state_at FROM card_links WHERE card_id IN (${marks(ids.length)}) AND (kind IN ('file', 'undepended', 'asked-at', 'topic-at', 'leave-at', 'merge-at', 'closed-at') OR (kind = 'depends' AND state IS NOT NULL))`,
      ids,
    );
    if (!rows.ok && rows.error.kind === 'too-large' && ids.length > 1) {
      const half = Math.ceil(ids.length / 2);
      return [...(await this.factLinksOf(ids.slice(0, half))), ...(await this.factLinksOf(ids.slice(half)))];
    }
    return this.unwrap(rows);
  }

  /** Reads the history window of these rows and joins each into its task; one that does not parse is reported, not thrown. */
  private async joinRows(
    rows: readonly StoredCard[],
    window: Window,
  ): Promise<{ readonly tasks: readonly Task[]; readonly unreadable: readonly BoardQuarantinedTask[] }> {
    if (rows.length === 0) return { tasks: [], unreadable: [] };
    const events = new Map<string, readonly string[] | undefined>();
    for (let at = 0; at < rows.length; at += IN_CHUNK)
      for (const [id, found] of await this.eventsOf(
        rows.slice(at, at + IN_CHUNK).map(row => row.id),
        window,
      ))
        events.set(id, found);
    const links = new Map<string, FactLink[]>();
    for (let at = 0; at < rows.length; at += IN_CHUNK)
      for (const link of await this.factLinksOf(rows.slice(at, at + IN_CHUNK).map(row => row.id)))
        links.set(link.card_id, [...(links.get(link.card_id) ?? []), link]);
    const tasks: Task[] = [];
    const unreadable: BoardQuarantinedTask[] = [];
    for (const row of rows) {
      const read = events.get(row.id);
      const joined =
        read === undefined
          ? ({ ok: false, reason: 'its history is too large to read' } as const)
          : joinTask(row.id, row.body, read, links.get(row.id) ?? []);
      if (joined.ok) tasks.push(joined.task);
      else {
        unreadable.push({ id: row.id as TaskId, reason: joined.reason });
        this.options.diagnostics.warn(`board task ${row.id} is quarantined: ${joined.reason}`);
      }
    }
    return { tasks, unreadable };
  }

  /** A typed failure becomes the board's own refusal: a lost race says so; anything else is a sentence naming what failed. */
  private unwrap<V>(result: DbResult<V>): V {
    if (result.ok) return result.value;
    throw refusalOf(result.error);
  }

  private saved<V>(result: DbResult<V>): V {
    if (result.ok) return result.value;
    throw writeRefusalOf(result.error);
  }
}

const unreadOf = (unreadable: readonly unknown[]): { readonly unread?: number } =>
  unreadable.length === 0 ? {} : { unread: unreadable.length };

const parseEvent = (data: string): TaskEvent | undefined => {
  try {
    const parsed = CardEventSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** What a WRITE is refused with: as a read, but for the one that got no answer, which nobody can call unsaved. */
export const writeRefusalOf = (failure: DbFailure): Error =>
  failure.kind === 'timeout'
    ? new BoardUnavailableError('the board database did not answer a write in time', BOARD_UNSURE_MESSAGE)
    : refusalOf(failure);

export function refusalOf(failure: DbFailure): Error {
  switch (failure.kind) {
    case 'stale':
      return staleError();
    case 'conflict':
      return new BoardError('invalid', `request ${failure.requestId} was already used for another request`);
    case 'caller-full':
      return new BoardUnavailableError(`${failure.caller} already holds as many request ids as one caller may`);
    case 'busy':
      return new BoardUnavailableError('the board database is busy');
    case 'timeout':
      return new BoardUnavailableError('the board database did not answer in time');
    case 'too-large':
      return new BoardUnavailableError(`a board read or write was ${failure.bytes} bytes, over the ${failure.cap} cap`);
    case 'damaged':
      return BoardUnavailableError.fromDamage(failure.damage);
    case 'lease-lost':
      return new BoardUnavailableError(`the lease on effect ${failure.effectId} is no longer held`);
    case 'upgrading':
      return new BoardUnavailableError(
        `the board's saved data is being upgraded${failure.percent === undefined ? '' : ` (${failure.percent}%)`}`,
      );
    case 'failed':
      return new BoardUnavailableError(failure.message);
  }
}
