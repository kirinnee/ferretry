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
 *   entry (a move is one), the link rows only when they changed, a `changes` mark, the request row and the effects the
 *   write causes (the outbox) — committed together or not at all. A write that lost a race is `version-conflict`.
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
  type LaneCategory,
  type BoardQuarantinedTask,
  CardEventSchema,
  applyEvents,
  CardSchema,
  factsFromHistory,
  factsOf,
  type Task,
  type TaskEvent,
  type TaskId,
  type TaskKind,
  TASK_KIND_PREFIX,
} from '../../../contract/index.ts';
import { type DbFailure, type DbResult, requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
import type { BoardDb } from './lazy-db.ts';
import {
  type BoardChanges,
  type BoardCreated,
  type BoardDiagnostics,
  type BoardEffect,
  type BoardEventsPage,
  type BoardScope,
  type BoardSnapshot,
  type BoardStore,
  BoardUnavailableError,
  type BoardWrite,
  BoardError,
  type ClosedCountScope,
  type LanePageCursor,
  type LaneRef,
  type LeasedBoardEffect,
  type TaskPage,
  type WriteOptions,
  type WriteStamp,
} from '../../lib/board/index.ts';
import type { SerialRun } from '../../lib/lanes/serial.ts';
import {
  CARD_COLUMNS,
  type CardRow,
  cardParams,
  cardRow,
  eventParams,
  type FactLink,
  joinTask,
  type LinkRow,
  linkRows,
  type Locality,
} from './card-rows.ts';
import { COLUMN_LIST, INSERT_COUNTER_SQL, INSERT_EVENT_SQL, INSERT_LINK_SQL, INSERT_TASK_SQL } from './board-db-sql.ts';
import { gatherRows } from './gather-rows.ts';
import { requireRowBudget } from './row-budget.ts';
import { SPEC_COLUMNS, type SpecText, specStatements, withSpecText } from './work-rows.ts';
import { WorkTree } from './work-tree.ts';

/** A stored card that does not parse: refused a write, and said so on a read (never served, never replaced). */
class CardQuarantinedError extends BoardUnavailableError {}

const MAX_COUNTER = 999_999_999;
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

/** What a task read takes of a card's history. */
export interface Window {
  /** The newest this many structural (non-bulk) events. */
  readonly structural: number;
  /** The newest this many events of any kind. */
  readonly tail: number;
}

/** A scan of the open set: the structural events the derivations walk and the newest few. */
const OPEN_WINDOW: Window = { structural: 60, tail: DEFAULT_TAIL };
/** A scan of every card (closed ones included): the same structural events, and only the newest one besides. */
const ALL_WINDOW: Window = { structural: 60, tail: 1 };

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

/** A parent's live children by id: `tasks_parent` (parent, id) in order, then the keyset step past the last id. */
export const childPageSql = (keyed: boolean, limit: number): string =>
  `${SELECT_CARD} WHERE parent = ? AND dropped = 0 AND archived_at IS NULL${keyed ? ' AND id > ?' : ''} ORDER BY id LIMIT ${limit}`;

/**
 * The cards these ferrets own or hold, by id: the ids from `tasks_owner` and `tasks_assignee` (each a range per ferret),
 * united and ordered, then the rows by primary key. `count` ferrets, so the statement names that many marks twice.
 */
export const ferretPageSql = (count: number, keyed: boolean, limit: number): string => {
  const list = Array.from({ length: count }, () => '?').join(', ');
  const step = keyed ? ' AND id > ?' : '';
  return `${SELECT_CARD} WHERE id IN (SELECT id FROM tasks WHERE owner IN (${list}) AND archived_at IS NULL${step} UNION SELECT id FROM tasks WHERE assignee IN (${list}) AND archived_at IS NULL${step}) ORDER BY id LIMIT ${limit}`;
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

/**
 * The events of these cards that a window takes, in one statement: per card, its newest `structural` structural events
 * and its newest `tail` events of any kind (each a bounded index read), joined with `UNION ALL`.
 */
const windowSql = (count: number, window: Window): string =>
  Array.from({ length: count }, () =>
    [
      ...(window.structural > 0
        ? [
            `SELECT * FROM (SELECT card_id, seq, data FROM card_events WHERE card_id = ? AND bulk = 0 ORDER BY seq DESC LIMIT ${window.structural})`,
          ]
        : []),
      ...(window.tail > 0
        ? [
            `SELECT * FROM (SELECT card_id, seq, data FROM card_events WHERE card_id = ? ORDER BY seq DESC LIMIT ${window.tail})`,
          ]
        : []),
    ].join(' UNION ALL '),
  ).join(' UNION ALL ');

/** What the store needs besides the database. */
export interface SqliteTaskStoreOptions {
  readonly db: BoardDb;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  /** The category of the lane a task sits in, or `undefined` when its board has no lanes this build knows. */
  readonly categoryOf: (task: Task) => Promise<LaneCategory | undefined>;
  /** This daemon's id: a ref to another machine's card is not a row this store can look up. */
  readonly machineId: () => string | undefined;
  /** The time a restarted archive is stamped with (the kernel clock). */
  readonly now: () => string;
}

interface Loaded {
  readonly task: Task;
  readonly version: number;
  readonly closedAt: string | null;
}

export class SqliteTaskStore implements BoardStore {
  /** The tree rules of a write: depth, and the tasks below a moved topic or parent (`work-tree.ts`). */
  private readonly tree: WorkTree;

  constructor(private readonly options: SqliteTaskStoreOptions) {
    this.tree = new WorkTree(
      options.db,
      task => (task.parent !== null && this.local(task.parent.machineId) ? task.parent.id : undefined),
      options.now,
    );
  }

  private get db(): BoardDb {
    return this.options.db;
  }

  private readonly local: Locality = machineId => machineId === undefined || machineId === this.options.machineId();

  async allocateId(kind: TaskKind): Promise<TaskId> {
    const prefix = TASK_KIND_PREFIX[kind];
    return await this.options.serial.run('board:counters', async () => {
      const next = await this.nextOf(prefix);
      this.unwrap(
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
      const category = await this.options.categoryOf(task);
      const request = stamp === undefined ? self(`create:${id}`) : stampOf(stamp, { id, version: 1 });
      const own = [
        counterStatement(prefix, next),
        ...this.cardStatements(task, undefined, category),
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
        outbox: outboxOf(decision.effects),
      });
      await this.tree.refuse(sent, task, tree.depthAt);
      if (this.unwrap(sent).replayed) throw staleError();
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
  ): Promise<T> {
    return await this.options.serial.run(`board:card:${id}`, async () => {
      if (stamp !== undefined) {
        const seen = await this.replayOf(stamp);
        if (seen !== undefined) {
          stamp.onReplay?.();
          return undefined as T;
        }
      }
      const creates = options.creates ?? [];
      // Ids are reserved under the counters' own section, taken inside the task's (never the other way round), and held to
      // the end of the mutation: no create can take the same number between the read and the insert.
      if (creates.length === 0) return await this.writeHeld(id, decide, stamp, []);
      return await this.options.serial.run('board:counters', async () => {
        const counted = new Map<string, number>();
        const reserved: { readonly id: TaskId; readonly prefix: string; readonly next: number }[] = [];
        for (const kind of creates) {
          const prefix = TASK_KIND_PREFIX[kind];
          const next = counted.get(prefix) ?? (await this.nextOf(prefix));
          if (next > MAX_COUNTER) throw new BoardUnavailableError(`the ${prefix} id counter is exhausted`);
          counted.set(prefix, next + 1);
          reserved.push({ id: `${prefix}${next}` as TaskId, prefix, next });
        }
        return await this.writeHeld(id, decide, stamp, reserved);
      });
    });
  }

  /** The body of {@link write}, inside the task's section (and the counters', when it reserved ids). */
  private async writeHeld<T>(
    id: TaskId,
    decide: (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>,
    stamp: WriteStamp | undefined,
    reserved: readonly { readonly id: TaskId; readonly prefix: string; readonly next: number }[],
  ): Promise<T> {
    const loaded = await this.load(id, DEFAULT_TAIL);
    const decision = await decide(
      loaded?.task,
      reserved.map(each => each.id),
    );
    const born = decision.created ?? [];
    if (decision.task === null) {
      if (born.length > 0) throw new BoardUnavailableError(`a write to ${id} created tasks and stored nothing`);
      return decision.result;
    }
    if (decision.task.id !== id) throw new BoardUnavailableError(`a write to ${id} tried to store ${decision.task.id}`);
    if (born.length !== reserved.length || reserved.some((each, at) => born[at]?.id !== each.id))
      throw new BoardUnavailableError(`a write to ${id} did not create exactly the tasks it reserved`);
    const parsed = CardSchema.parse(decision.task);
    const known = loaded?.task.history ?? [];
    if (
      parsed.history.length < known.length ||
      known.some((event, index) => JSON.stringify(event) !== JSON.stringify(parsed.history[index]))
    )
      throw new BoardUnavailableError(`a write to ${id} rewrote history that was already stored`);
    // The facts the card keeps move forward with the events this write adds, from the facts it was read with: never
    // from a caller's copy, and never from the window.
    const added = parsed.history.slice(known.length);
    const task: Task = {
      ...parsed,
      facts: applyEvents(loaded === undefined ? factsFromHistory([]) : factsOf(loaded.task), added),
    };
    const category = await this.options.categoryOf(task);
    const links = linkRows(task, this.local);
    const linksChanged =
      loaded === undefined || JSON.stringify(linkRows(loaded.task, this.local)) !== JSON.stringify(links);
    const version = (loaded?.version ?? 0) + 1;
    // The daemon's own write is named by the card and the version it moves from: deterministic, never random.
    const request =
      stamp === undefined
        ? self(`write:${id}:v${version}`)
        : stampOf(stamp, { id, version, ...(decision.answer === undefined ? {} : { answer: decision.answer }) });
    const counters = reserved.map(each => counterStatement(each.prefix, each.next));
    const own = [...this.cardStatements(task, loaded, category), ...specStatements(task, loaded?.task)];
    const tree = this.tree.statements(task, loaded?.task, counters.length + own.length);
    const statements = [
      ...counters,
      ...own,
      ...tree.statements,
      ...added.map(eventStatement(id)),
      ...(linksChanged ? linkStatements(id, links) : []),
    ];
    const guards: { readonly task: Task; readonly depthAt: number | undefined }[] = [{ task, depthAt: tree.depthAt }];
    for (const each of born) {
      const child: Task = (() => {
        const checked = CardSchema.parse(each);
        return { ...checked, facts: factsFromHistory(checked.history) };
      })();
      const childOwn = [
        ...this.cardStatements(child, undefined, await this.options.categoryOf(child)),
        ...specStatements(child, undefined),
      ];
      const childTree = this.tree.statements(child, undefined, statements.length + childOwn.length);
      statements.push(
        ...childOwn,
        ...childTree.statements,
        ...child.history.map(eventStatement(child.id)),
        ...linkStatements(child.id, linkRows(child, this.local)).slice(1),
      );
      guards.push({ task: child, depthAt: childTree.depthAt });
    }
    const sent = await this.db.mutate({
      request,
      statements,
      changes: [id, ...born.map(each => each.id)].map(each => ({ entity: 'card', id: each, tombstone: false })),
      outbox: outboxOf(decision.effects),
    });
    for (const guard of guards) await this.tree.refuse(sent, guard.task, guard.depthAt);
    // The request was already answered (a stamp raced its own probe): nothing was written, and none of it is ours to report.
    if (this.unwrap(sent).replayed) throw staleError();
    return decision.result;
  }

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  // the outbox: effects written with a change, leased to a drainer
  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  async claimEffects(limit: number, leaseMs: number): Promise<readonly LeasedBoardEffect[]> {
    const claimed = this.unwrap(await this.db.claim(limit, leaseMs));
    return claimed.effects.map(effect => ({
      effectId: effect.effectId,
      kind: effect.kind,
      payload: JSON.parse(effect.payload) as unknown,
      token: effect.attempts,
    }));
  }

  async completeEffect(effect: LeasedBoardEffect): Promise<void> {
    const done = await this.db.complete(effect.effectId, effect.token);
    // `lease-lost`: another holder took the effect; whichever finishes it, the receiver dedupes on the effect id.
    if (!done.ok && done.error.kind !== 'lease-lost') this.unwrap(done);
  }

  async releaseEffect(effect: LeasedBoardEffect, retryAtMs: number): Promise<{ readonly dead: boolean }> {
    const released = await this.db.release(effect.effectId, effect.token, retryAtMs);
    if (released.ok) return { dead: released.value.dead };
    // `lease-lost`: another holder has it now; it is theirs to retry or to kill.
    if (released.error.kind !== 'lease-lost') this.unwrap(released);
    return { dead: false };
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

  /** A parent's live children by id (`tasks_parent`), any visibility: the Steps child page and a task's embed. */
  async childPage(
    parent: TaskId,
    page: { readonly limit: number; readonly after?: TaskId; readonly tail?: number },
  ): Promise<TaskPage<TaskId>> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const rows = this.unwrap(
      await gatherRows<StoredCard, TaskId>({
        wanted: limit + 1,
        start: page.after,
        read: async (from, count) =>
          await this.db.read<StoredCard>(childPageSql(from !== undefined, count), [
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
    page: { readonly limit: number; readonly after?: TaskId; readonly tail?: number },
  ): Promise<TaskPage<TaskId>> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const names = [...new Set(ferrets)].slice(0, 32);
    const rows = this.unwrap(
      await gatherRows<StoredCard, TaskId>({
        wanted: limit + 1,
        start: page.after,
        read: async (from, count) =>
          await this.db.read<StoredCard>(ferretPageSql(names.length, from !== undefined, count), [
            ...names,
            ...(from === undefined ? [] : [from]),
            ...names,
            ...(from === undefined ? [] : [from]),
          ]),
        cursorOf: row => row.id as TaskId,
      }),
    );
    return await this.idPage(rows, limit, page.tail);
  }

  private async idPage(
    rows: readonly StoredCard[],
    limit: number,
    tail: number | undefined,
  ): Promise<TaskPage<TaskId>> {
    const shown = rows.slice(0, limit);
    const { tasks } = await this.joinRows(shown, windowOf(tail));
    const last = shown.at(-1);
    return { cards: tasks, next: rows.length > limit && last !== undefined ? (last.id as TaskId) : null };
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
  async closedCount(scope: ClosedCountScope): Promise<number> {
    const where = [
      "category = 'closed'",
      'dropped = 0',
      'archived_at IS NULL',
      ...(scope.project === undefined ? [] : ['project = ?']),
      ...(scope.visibility === undefined ? [] : ['visibility = ?']),
      ...(scope.ferret === undefined ? [] : ['(owner = ? OR assignee = ?)']),
      ...(scope.kind === undefined ? [] : ['substr(id, 1, 1) = ?']),
    ];
    const params = [
      ...(scope.project === undefined ? [] : [scope.project]),
      ...(scope.visibility === undefined ? [] : [scope.visibility]),
      ...(scope.ferret === undefined ? [] : [scope.ferret, scope.ferret]),
      ...(scope.kind === undefined ? [] : [TASK_KIND_PREFIX[scope.kind]]),
    ];
    const row = this.unwrap(
      await this.db.read<{ n: number }>(`SELECT count(*) AS n FROM tasks WHERE ${where.join(' AND ')} LIMIT 1`, params),
    )[0];
    return row?.n ?? 0;
  }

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
  private cardStatements(task: Task, loaded: Loaded | undefined, category: LaneCategory | undefined) {
    const row = cardRow(task, category, this.local, loaded?.closedAt ?? null);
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
    if (row === undefined) return undefined;
    const joined = await this.joinRows([row], { structural: OPEN_WINDOW.structural, tail });
    // A point read carries the spec's text (a page never does); a summary and text that are not one spec quarantine the task.
    const read = joined.tasks[0];
    const task = read === undefined ? undefined : withSpecText(read, row);
    if (task === undefined)
      throw new CardQuarantinedError(
        `task ${id} is quarantined (${joined.unreadable[0]?.reason ?? 'its spec text does not match its summary'}); refusing to overwrite the damaged task`,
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
   * The link rows that hold card facts (file claims with their time, released waits, claim-time dependencies) of these
   * cards: one indexed read on the primary key, split when a page is too large.
   */
  private async factLinksOf(ids: readonly string[]): Promise<readonly (FactLink & { readonly card_id: string })[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.read<FactLink & { card_id: string }>(
      `SELECT card_id, kind, ref, state, state_at FROM card_links WHERE card_id IN (${marks(ids.length)}) AND (kind IN ('file', 'undepended') OR (kind = 'depends' AND state IS NOT NULL))`,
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
}

const parseEvent = (data: string): TaskEvent | undefined => {
  try {
    const parsed = CardEventSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** The request row of a stamped write: its small answer (the card id and the version it reached), never the card. */
const stampOf = (
  stamp: WriteStamp,
  answer: { readonly id: string; readonly version: number; readonly answer?: unknown },
) => ({
  caller: stamp.caller,
  requestId: stamp.requestId,
  digest: stamp.digest,
  result: JSON.stringify(answer),
});

/** A request the store makes for itself: its id is deterministic (what it does, to which card, from which version). */
const self = (key: string) => ({
  caller: SELF_CALLER,
  requestId: key,
  digest: requestDigest({ key }),
  result: 'null',
});

const staleError = (): BoardError =>
  new BoardError(
    'version-conflict',
    'the task changed while you were writing it; read it again and retry (nothing was written)',
  );

const outboxOf = (effects: readonly BoardEffect[] | undefined) =>
  (effects ?? []).map(effect => ({
    effectId: effect.effectId,
    kind: effect.kind,
    payload: JSON.stringify(effect.payload ?? null),
  }));

/** Takes the counter's next number: the row is created at 2 for the first id, else moved on from the number just read. */
const counterStatement = (prefix: string, next: number) =>
  next === 1
    ? { sql: INSERT_COUNTER_SQL, params: [prefix, 2], expectChanges: 1 }
    : {
        sql: 'UPDATE counters SET next = next + 1 WHERE prefix = ? AND next = ?',
        params: [prefix, next],
        expectChanges: 1,
      };

const eventStatement = (id: string) => (event: TaskEvent) => ({
  sql: INSERT_EVENT_SQL,
  params: eventParams(id, event),
  expectChanges: 1,
});

const linkStatements = (id: string, rows: readonly LinkRow[]) => [
  { sql: 'DELETE FROM card_links WHERE card_id = ?', params: [id] },
  ...rows.map(row => ({
    sql: INSERT_LINK_SQL,
    params: row,
  })),
];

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
      return new BoardUnavailableError(failure.damage.sentence);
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
