/**
 * The board's source of truth: `board.sqlite`, on a worker thread (`kernel/worker-db`, PLAN §2.2 and §3).
 *
 * - **Nothing is held in memory.** Boot reads no card; every read is one indexed query, or a scan in pages that are
 *   dropped as it goes. A card is its row (the task without its history), its history rows and its link rows.
 * - **One task write = ONE mutation**: the card row guarded on `version` (`expectChanges: 1`), one row per NEW history
 *   entry (a move is one), the link rows only when they changed, a `changes` mark and the request row — committed
 *   together or not at all. A write that lost a race is `version-conflict` and nothing is stored.
 * - **Exactly once** (PLAN §4): a write that carries a {@link WriteStamp} whose caller, id and digest were already
 *   answered returns the stored result BEFORE `decide` runs, so a retry repeats no hook and no side effect. Another
 *   digest under the same id is refused. A write with no stamp is the daemon's own and is not replayable.
 * - **Writes are serialized per task** (the keyed serial), so two writes to one task never interleave and writes to
 *   different tasks never wait on each other.
 * - **A card that no longer parses is quarantined**, never fatal: left where it is, excluded from reads, reported in
 *   each scan's `quarantined`, and refused by {@link write}, since overwriting it would replace the evidence.
 * - **Ids are never reused**: the counter lives in the same file and is bumped in one guarded mutation.
 */
import {
  type LaneCategory,
  type BoardQuarantinedTask,
  CardSchema,
  type Task,
  type TaskId,
  type TaskKind,
  TASK_KIND_PREFIX,
} from '../../../contract/index.ts';
import { type DbFailure, type DbResult, requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
import type { BoardDb } from './lazy-db.ts';
import {
  type BoardDiagnostics,
  type BoardScope,
  type BoardSnapshot,
  type BoardStore,
  BoardUnavailableError,
  type BoardWrite,
  BoardError,
  type WriteStamp,
} from '../../lib/board/index.ts';
import type { SerialRun } from '../../lib/lanes/serial.ts';
import {
  CARD_COLUMNS,
  type CardRow,
  cardParams,
  cardRow,
  eventParams,
  joinTask,
  type LinkRow,
  linkRows,
  type Locality,
} from './card-rows.ts';

/** A stored card that does not parse: refused a write, and said so on a read (never served, never replaced). */
class CardQuarantinedError extends BoardUnavailableError {}

const MAX_COUNTER = 999_999_999;
/** Cards one scan call reads; a call that answers `too-large` is retried with half. */
const SCAN_PAGE = 25;
/** Ids one `IN (…)` read names. */
const IN_CHUNK = 100;
/** Ancestors one walk follows (a loop in `parent` is cut by the seen set anyway). */
const MAX_DEPTH = 64;
/** Cards a neighbourhood gathers at most: a card with more live descendants than this is not drawn whole. */
const MAX_NEIGHBOURS = 5_000;
/** A stored answer above this is kept as `null`: the service never reads a replayed answer, only that it was one. */
const ANSWER_BYTES = 192 * 1024;

interface StoredCard extends CardRow {
  readonly version: number;
}

const COLUMN_LIST = CARD_COLUMNS.join(', ');
const SELECT_CARD = `SELECT ${COLUMN_LIST}, version FROM tasks`;
const PLACEHOLDERS = CARD_COLUMNS.map(() => '?').join(', ');
const UPDATE_COLUMNS = CARD_COLUMNS.filter(column => column !== 'id')
  .map(column => `${column} = ?`)
  .join(', ');

/** A lane page's statement: the lane index in order, then the keyset step past the last row of the page before. */
export const lanePageSql = (keyed: boolean, limit: number): string =>
  `${SELECT_CARD} WHERE project = ? AND category = ? AND lane = ? AND visibility = 'public' AND archived_at IS NULL${
    keyed
      ? ' AND (ord_key > ? OR (ord_key = ? AND updated_at < ?) OR (ord_key = ? AND updated_at = ? AND idk > ?))'
      : ''
  } ORDER BY ord_key, updated_at DESC, idk LIMIT ${limit}`;

const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

/** What the store needs besides the database. */
export interface SqliteTaskStoreOptions {
  readonly db: BoardDb;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  /** The category of the lane a task sits in, or `undefined` when its board has no lanes this build knows. */
  readonly categoryOf: (task: Task) => Promise<LaneCategory | undefined>;
  /** This daemon's id: a ref to another machine's card is not a row this store can look up. */
  readonly machineId: () => string | undefined;
}

interface Loaded {
  readonly task: Task;
  readonly version: number;
}

export class SqliteTaskStore implements BoardStore {
  constructor(private readonly options: SqliteTaskStoreOptions) {}

  private get db(): BoardDb {
    return this.options.db;
  }

  private readonly local: Locality = machineId => machineId === undefined || machineId === this.options.machineId();

  async allocateId(kind: TaskKind): Promise<TaskId> {
    const prefix = TASK_KIND_PREFIX[kind];
    return await this.options.serial.run('board:counters', async () => {
      const answer = this.unwrap(
        await this.db.mutate({
          request: self(`counter:${prefix}`, crypto.randomUUID()),
          statements: [
            {
              sql: 'INSERT INTO counters (prefix, next) VALUES (?, 2) ON CONFLICT (prefix) DO UPDATE SET next = next + 1 RETURNING next',
              params: [prefix],
              returning: true,
              expectChanges: 1,
            },
          ],
        }),
      );
      const next = (answer.statements[0]?.rows?.[0] as { next: number } | undefined)?.next ?? 0;
      const allocated = next - 1;
      if (allocated < 1 || allocated > MAX_COUNTER)
        throw new BoardUnavailableError(`the ${prefix} id counter is exhausted`);
      return `${prefix}${allocated}` as TaskId;
    });
  }

  async get(id: TaskId): Promise<Task | undefined> {
    const loaded = await this.load(id);
    return loaded?.task;
  }

  async many(ids: readonly TaskId[]): Promise<readonly Task[]> {
    const found: Task[] = [];
    const wanted = [...new Set(ids)];
    for (let at = 0; at < wanted.length; at += IN_CHUNK) {
      const chunk = wanted.slice(at, at + IN_CHUNK);
      const rows = this.unwrap(
        await this.db.read<StoredCard>(`${SELECT_CARD} WHERE id IN (${marks(chunk.length)})`, chunk),
      );
      const { tasks } = await this.join(rows);
      found.push(...tasks);
    }
    return found;
  }

  async neighbourhood(id: TaskId): Promise<readonly Task[]> {
    const card = await this.get(id).catch((error: unknown) => {
      if (error instanceof CardQuarantinedError)
        throw new BoardError('not-found', `task &${id} is quarantined: its task is damaged and kept as evidence`);
      throw error;
    });
    if (card === undefined) return [];
    const seen = new Map<TaskId, Task>([[id, card]]);
    // Ancestors: the parent chain on this machine.
    let parent = card.parent !== null && this.local(card.parent.machineId) ? card.parent.id : undefined;
    for (let depth = 0; parent !== undefined && !seen.has(parent) && depth < MAX_DEPTH; depth += 1) {
      const up = (await this.many([parent]))[0];
      if (up === undefined) break;
      seen.set(up.id, up);
      parent = up.parent !== null && this.local(up.parent.machineId) ? up.parent.id : undefined;
    }
    // Live descendants, level by level; a loop in `parent` is walked once.
    let level: readonly TaskId[] = [id];
    while (level.length > 0 && seen.size < MAX_NEIGHBOURS) {
      const next: TaskId[] = [];
      for (let at = 0; at < level.length; at += IN_CHUNK) {
        const chunk = level.slice(at, at + IN_CHUNK);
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

  async read(scope: BoardScope = 'all'): Promise<BoardSnapshot> {
    const where =
      scope === 'open' ? "archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed')" : '1 = 1';
    const cards: Task[] = [];
    const quarantined: BoardQuarantinedTask[] = [];
    let after = '';
    let page = SCAN_PAGE;
    for (;;) {
      const rows = await this.db.read<StoredCard>(
        `${SELECT_CARD} WHERE ${where} AND idk > ? ORDER BY idk LIMIT ${page}`,
        [after],
      );
      if (!rows.ok) {
        if (rows.error.kind === 'too-large' && page > 1) {
          page = Math.max(1, Math.floor(page / 2));
          continue;
        }
        this.unwrap(rows);
      }
      const batch = rows.ok ? rows.value : [];
      if (batch.length === 0) break;
      const joined = await this.join(batch);
      cards.push(...joined.tasks);
      quarantined.push(...joined.unreadable);
      after = batch[batch.length - 1]?.idk ?? after;
      if (batch.length < page) break;
    }
    return { cards, quarantined };
  }

  async write<T>(
    id: TaskId,
    decide: (current: Task | undefined) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
  ): Promise<T> {
    return await this.options.serial.run(`board:card:${id}`, async () => {
      if (stamp !== undefined) {
        const seen = this.unwrap(
          await this.db.read<{ digest: string; result: string }>(
            'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
            [stamp.caller, stamp.requestId],
          ),
        )[0];
        if (seen !== undefined) {
          if (seen.digest !== stamp.digest)
            throw new BoardError('invalid', `request ${stamp.requestId} was already used for another request`);
          stamp.onReplay?.();
          return JSON.parse(seen.result) as T;
        }
      }
      const loaded = await this.load(id);
      const decision = await decide(loaded?.task);
      if (decision.task === null) return decision.result;
      if (decision.task.id !== id)
        throw new BoardUnavailableError(`a write to ${id} tried to store ${decision.task.id}`);
      const task = CardSchema.parse(decision.task);
      const known = loaded?.task.history ?? [];
      if (
        task.history.length < known.length ||
        known.some((event, index) => JSON.stringify(event) !== JSON.stringify(task.history[index]))
      )
        throw new BoardUnavailableError(`a write to ${id} rewrote history that was already stored`);
      const row = cardRow(task, await this.options.categoryOf(task), this.local);
      const links = linkRows(task, this.local);
      const linksChanged =
        loaded === undefined || JSON.stringify(linkRows(loaded.task, this.local)) !== JSON.stringify(links);
      const request = stamp === undefined ? self(`write:${id}`, crypto.randomUUID()) : stampOf(stamp, decision.result);
      this.unwrap(
        await this.db.mutate({
          request,
          statements: [
            loaded === undefined
              ? {
                  sql: `INSERT INTO tasks (${COLUMN_LIST}, version) VALUES (${PLACEHOLDERS}, 1)`,
                  params: cardParams(row),
                  expectChanges: 1,
                }
              : {
                  sql: `UPDATE tasks SET ${UPDATE_COLUMNS}, version = version + 1 WHERE id = ? AND version = ?`,
                  params: [...cardParams(row).slice(1), id, loaded.version],
                  expectChanges: 1,
                },
            ...task.history.slice(known.length).map(event => ({
              sql: 'INSERT INTO card_events (card_id, seq, at, who, kind, text, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
              params: eventParams(id, event),
              expectChanges: 1,
            })),
            ...(linksChanged ? linkStatements(id, links) : []),
          ],
          changes: [{ entity: 'card', id, tombstone: false }],
        }),
      );
      return decision.result;
    });
  }

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  // reads beyond the port: the primitives the lane pages and the card's child pages are built on
  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One page of a lane's public, unarchived cards in board order (manual `order` first, unordered last, then the most
   * recently changed, then the id), from the lane index. `after` is the opaque cursor of the page before.
   */
  async lanePage(
    lane: { readonly project: string; readonly category: LaneCategory; readonly lane: string },
    page: { readonly limit: number; readonly after?: LanePageCursor },
  ): Promise<{ readonly cards: readonly Task[]; readonly next: LanePageCursor | null }> {
    const limit = Math.max(1, Math.min(page.limit, 50));
    const after = page.after;
    const rows = this.unwrap(
      await this.db.read<StoredCard & { ord_key: number }>(lanePageSql(after !== undefined, limit + 1), [
        lane.project,
        lane.category,
        lane.lane,
        ...(after === undefined
          ? []
          : [after.ordKey, after.ordKey, after.updatedAt, after.ordKey, after.updatedAt, after.idk]),
      ]),
    );
    const shown = rows.slice(0, limit);
    const { tasks } = await this.join(shown);
    const last = shown.at(-1);
    return {
      cards: tasks,
      next:
        rows.length > limit && last !== undefined
          ? { ordKey: last.ord_key, updatedAt: last.updated_at, idk: last.idk }
          : null,
    };
  }

  /** A card's events, newest first: its last `limit`, or the `limit` before `beforeSeq`. The child page of its history. */
  async events(
    id: TaskId,
    page: { readonly limit: number; readonly beforeSeq?: number },
  ): Promise<
    readonly {
      readonly seq: number;
      readonly at: string;
      readonly who: string;
      readonly kind: string;
      readonly text: string;
    }[]
  > {
    return this.unwrap(
      await this.db.read<{ seq: number; at: string; who: string; kind: string; text: string }>(
        `SELECT seq, at, who, kind, text FROM card_events WHERE card_id = ?${page.beforeSeq === undefined ? '' : ' AND seq < ?'} ORDER BY seq DESC LIMIT ${Math.max(1, Math.min(page.limit, 100))}`,
        page.beforeSeq === undefined ? [id] : [id, page.beforeSeq],
      ),
    );
  }

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The card and its whole history, or `undefined`; a card that does not parse is refused loudly (never overwritten). */
  private async load(id: TaskId): Promise<Loaded | undefined> {
    const row = this.unwrap(await this.db.read<StoredCard>(`${SELECT_CARD} WHERE id = ? LIMIT 1`, [id]))[0];
    if (row === undefined) return undefined;
    const joined = await this.join([row]);
    const task = joined.tasks[0];
    if (task === undefined)
      throw new CardQuarantinedError(`task ${id} is quarantined; refusing to overwrite the damaged task`);
    return { task, version: row.version };
  }

  /** Reads the history of these rows and joins each into its task; one that does not parse is reported, not thrown. */
  private async join(rows: readonly StoredCard[]): Promise<{
    readonly tasks: readonly Task[];
    readonly unreadable: readonly BoardQuarantinedTask[];
  }> {
    if (rows.length === 0) return { tasks: [], unreadable: [] };
    const events = new Map<string, string[]>();
    for (const row of rows) events.set(row.id, []);
    const ids = rows.map(row => row.id);
    for (let at = 0; at < ids.length; at += 10) {
      const chunk = ids.slice(at, at + 10);
      const found = this.unwrap(
        await this.db.read<{ card_id: string; data: string }>(
          `SELECT card_id, data FROM card_events WHERE card_id IN (${marks(chunk.length)}) ORDER BY card_id, seq`,
          chunk,
        ),
      );
      for (const event of found) events.get(event.card_id)?.push(event.data);
    }
    const tasks: Task[] = [];
    const unreadable: BoardQuarantinedTask[] = [];
    for (const row of rows) {
      const joined = joinTask(row.id, row.body, events.get(row.id) ?? []);
      if (joined.ok) tasks.push(joined.task);
      else {
        unreadable.push({ id: row.id as TaskId, reason: joined.reason });
        this.options.diagnostics.warn(`board task ${row.id} is quarantined: ${joined.reason}`);
      }
    }
    return { tasks, unreadable };
  }

  /** A typed failure becomes the board's own refusal: a lost race says so; anything else is "cannot be written now". */
  private unwrap<V>(result: DbResult<V>): V {
    if (result.ok) return result.value;
    throw refusalOf(result.error);
  }
}

/** Where the next lane page starts: the last row's sort key. Opaque to callers. */
export interface LanePageCursor {
  readonly ordKey: number;
  readonly updatedAt: string;
  readonly idk: string;
}

const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

/** The request row of a stamped write: its stored answer (a replay returns it), or `null` when it is over the cap. */
const stampOf = (stamp: WriteStamp, result: unknown) => {
  const answer = JSON.stringify(result ?? null);
  return {
    caller: stamp.caller,
    requestId: stamp.requestId,
    digest: stamp.digest,
    result: bytesOf(answer) > ANSWER_BYTES ? 'null' : answer,
  };
};

/** A request the store makes for itself: not replayable, its answer is nothing (a unique id, so no two collide). */
const self = (key: string, nonce: string) => ({
  caller: SELF_CALLER,
  requestId: `${key}:${nonce}`,
  digest: requestDigest({ key, nonce }),
  result: 'null',
});

const linkStatements = (id: string, rows: readonly LinkRow[]) => [
  { sql: 'DELETE FROM card_links WHERE card_id = ?', params: [id] },
  ...rows.map(row => ({
    sql: 'INSERT OR IGNORE INTO card_links (card_id, kind, ref, state, state_at) VALUES (?, ?, ?, ?, ?)',
    params: row,
  })),
];

function refusalOf(failure: DbFailure): Error {
  switch (failure.kind) {
    case 'stale':
      return new BoardError(
        'version-conflict',
        'the task changed while you were writing it; read it again and retry (nothing was written)',
      );
    case 'conflict':
      return new BoardError('invalid', `request ${failure.requestId} was already used for another request`);
    case 'busy':
      return new BoardUnavailableError('the board database is busy');
    case 'timeout':
      return new BoardUnavailableError('the board database did not answer in time');
    case 'too-large':
      return new BoardUnavailableError(`a board read or write was ${failure.bytes} bytes, over the ${failure.cap} cap`);
    case 'damaged':
      return new BoardUnavailableError(failure.damage.sentence);
    default:
      return new BoardUnavailableError(failure.kind === 'failed' ? failure.message : failure.kind);
  }
}
