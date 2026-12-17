/**
 * Searching the board's tasks (Work wiring E22): indexed reads of `tasks_fts` on the board's database worker.
 *
 * - **Indexed.** Every query names the FTS table (`MATCH`) and so costs the tasks that match, never the tasks there are. A
 *   topic filter seeks the topic's key with an equality on `tasks_topic` and walks the tree under it by `tasks_parent`.
 * - **One ranking.** The window is the best {@link MAX_TASK_CANDIDATES} by BM25, then the newest id (ids only grow):
 *   the same set and the same order for every page of a search.
 * - **Bounded.** Every read carries ONE deadline the whole search shares. A read that answers late or finds the worker busy keeps
 *   what the earlier reads gave and says `partial`, never an error and never a wait. A statement already inside SQLite cannot be
 *   stopped (the worker's declared gap), which is why the window, not the clock, is what keeps one query small.
 * - **One matcher.** The index decides what matches (the words are handed to it quoted, as the start of a word, see
 *   `@ferretry/std` fts-query); each candidate carries the index's own rank (`relevance`) and the caller only re-orders by it. The
 *   window statement answers ids and ranks only (about 40 JSON bytes a row, 300 rows against the worker's 262,144-byte page cap).
 * - **The fill is a background job.** An index that was never filled (a file that held tasks before it was added) is filled by a job
 *   in short batches that yields the worker between them; a search NEVER fills it and never waits for it: until it is whole the
 *   answer is `partial` and `building`, empty, so the board is as available as it was and a point read waits for one batch.
 * - **A candidate finder, not the answer.** It reads the STORED text of the tasks whose index holds the words. Whether a task
 *   still holds them with secrets masked is the caller's judgement (`WorkSearchService`), so a search is no way to guess a secret.
 */
import { type Deadline, ftsMatch, heldSql, longSql, milliseconds, searchTerms, wholeSql } from '@ferretry/std';
import type { Clock } from '@ferretry/kernel/contract';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import type { BoardDb } from './lazy-db.ts';
import {
  TASK_INDEX_BATCH,
  TASK_INDEX_BUILT,
  TASK_INDEX_FROM,
  TASK_INDEX_WEIGHT,
  fillBatchOf,
  taskIndexBatch,
} from './task-search-schema.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';

/** The most candidates one search judges, whatever the page. */
export const MAX_TASK_CANDIDATES = 300;
/** The tasks of one topic the filter walks at most. */
const TOPIC_TREE_CAP = 5000;
/** The candidates one read takes at first: a read that comes back too large for the worker's page is halved until it fits. */
const READ_AT_FIRST = 50;

export interface TaskSearchRequest {
  readonly q: string;
  readonly state: 'open' | 'closed' | 'all';
  /** Closed work last touched before this instant is left out of the window. */
  readonly closedSince?: string;
  /** The other side of the window: ONLY closed work last touched before `closedSince`. */
  readonly olderOnly?: boolean;
  /** An exact task id: found whatever its age, the window never applies. */
  readonly named?: string;
  readonly project?: string;
  /** An agenda item by its qualified key (`lead/A12`): its top tasks and every task under them. */
  readonly topic?: string;
  /** Candidates wanted, best first. */
  readonly limit: number;
  readonly deadline: Deadline;
}

/** A task as the search reads it: the columns the answer needs and the INDEXED text it was found by (nothing is hydrated). */
export interface TaskCandidate {
  readonly id: string;
  readonly project: string;
  readonly lane: string;
  readonly category: string | null;
  readonly dropped: 0 | 1;
  readonly owner: string;
  readonly title: string;
  readonly summary: string;
  readonly updated_at: string;
  /** The indexed body, as the candidate carries it: whole when short, EMPTY when long (see `flong`). */
  readonly fbody: string;
  /** The indexed notes, the same. */
  readonly fnotes: string;
  /** 1 when `fbody` or `fnotes` is too long to travel with a candidate: its text is read whole for the answer's page, never cut here. */
  readonly flong: 0 | 1;
}

/** The texts of one task, WHOLE: what the answer's page reads once a hit is on it. */
export interface TaskTexts {
  readonly id: string;
  readonly fbody: string;
  readonly fnotes: string;
}

/** A candidate with how the index ranked it. */
export interface TaskHit extends TaskCandidate {
  /** The index's own rank, higher is better (BM25 of the words, title above summary above body above notes). 0 for a task an exact id named. */
  readonly relevance: number;
  /** The task is the one an exact id named: it ranks above any text. */
  readonly named?: true;
}

export interface TaskHits {
  /** The best matches first. */
  readonly rows: readonly TaskHit[];
  /** More tasks match than the window holds. */
  readonly more: boolean;
  /** A read ran out of the search's time, or found the worker busy: `rows` is what was read before. */
  readonly partial: boolean;
  /** The index is still being filled (it was never built for the tasks already there): `rows` is empty, and a later search answers. */
  readonly building?: true;
}

const NONE: TaskHits = { rows: [], more: false, partial: false };

interface Statement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** The statements of a search: the window of best candidates, and the one task a query names by id (no window). Every one names `tasks_fts`'s `MATCH`. */
export const taskSearchPlans = (request: TaskSearchRequest, match: string): { page: Statement; named?: Statement } => {
  const where = ['tasks_fts MATCH ?'];
  const params: unknown[] = [match];
  if (request.state === 'open') where.push('open = 1');
  else if (request.state === 'closed') where.push('open = 0');
  if (request.project !== undefined) {
    where.push('project = ?');
    params.push(request.project);
  }
  const cte =
    request.topic === undefined
      ? ''
      : `WITH RECURSIVE tree(id) AS (
      SELECT id FROM tasks WHERE topic = ?
      UNION SELECT c.id FROM tasks c JOIN tree ON c.parent = tree.id LIMIT ${TOPIC_TREE_CAP}) `;
  const lead = request.topic === undefined ? [] : [request.topic];
  if (request.topic !== undefined) where.push('task_id IN (SELECT id FROM tree)');
  const fixed = [...lead, ...params];
  const window: string[] = [];
  if (request.closedSince !== undefined) {
    window.push(request.olderOnly === true ? '(open = 0 AND updated < ?)' : '(open = 1 OR updated >= ?)');
    params.push(request.closedSince);
  }
  const from = (conditions: readonly string[]): string => `FROM tasks_fts WHERE ${conditions.join(' AND ')}`;
  return {
    page: {
      sql: `${cte}SELECT task_id AS id, bm25(tasks_fts, 20, 10, 6, 3, 1.5, 0, 0, 0, 0, 0) AS rank ${from([...where, ...window])} ORDER BY rank, rowid DESC LIMIT ?`,
      params: [...lead, ...params, request.limit + 1],
    },
    ...(request.named === undefined
      ? {}
      : {
          // The window never applies to an id: it names one task, whatever its age.
          named: {
            sql: `${cte}SELECT task_id AS id, 0 AS rank ${from([...where, 'rowid = (SELECT n.id FROM tasks_fts_ids n WHERE n.task_id = ?)'])} LIMIT 1`,
            params: [...fixed, request.named],
          },
        }),
  };
};

const NUMBER = '(SELECT n.id FROM tasks_fts_ids n WHERE n.task_id = tasks.id)';

/**
 * The task rows and the indexed texts of these ids (by primary key and rowid): no history, no event windows. The index holds a
 * long text whole; a candidate carries a short text as it is and NOTHING of a long one (`flong`): a long text is read whole for the
 * answer's page only (`textsOf`), masked, and only then cut, so no cut ever lands inside a secret.
 */
const candidatesOf = (ids: readonly string[]): Statement => ({
  sql: `SELECT id, project, lane, category, dropped, owner, title, summary, updated_at,
       ${heldSql('tasks_fts', 'body', NUMBER)} AS fbody,
       ${heldSql('tasks_fts', 'notes', NUMBER)} AS fnotes,
       ${longSql('tasks_fts', ['body', 'notes'], NUMBER)} AS flong
  FROM tasks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

/** The indexed texts of these ids, WHOLE (each is bounded by its field's limit in the contract). */
const textsOf = (ids: readonly string[]): Statement => ({
  sql: `SELECT id, ${wholeSql('tasks_fts', 'body', NUMBER)} AS fbody, ${wholeSql('tasks_fts', 'notes', NUMBER)} AS fnotes
  FROM tasks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

/** One match of the window: the task id and the index's BM25 rank (lower is better). */
interface Ranked {
  readonly id: string;
  readonly rank: number;
}

type Read<T> = { readonly ok: true; readonly value: readonly T[] } | { readonly ok: false; readonly kind: string };

/** How long after a fill failed a search starts it again (a failing fill is not retried by every search). */
const RETRY_FILL_MS = 30_000;

export interface TaskSearchOptions {
  /** Said when the fill fails (the job, not a search, is what failed). */
  readonly warn?: (message: string) => void;
  /** The kernel's clock: the retry delay of a failed fill, and the turn of the event loop that gives the worker back between batches. */
  readonly clock: Pick<Clock, 'nowMs' | 'sleep'>;
}

export class TaskSearch {
  /** The index is known to hold every task (the marker was read, or the fill finished). */
  #built = false;
  /** The fill in flight: one at a time, however many searches find the index not yet built. */
  #filling: Promise<void> | undefined;
  /** When a failed fill may be started again. */
  #retryAt = 0;

  constructor(
    private readonly db: Pick<BoardDb, 'page' | 'mutate'>,
    private readonly options: TaskSearchOptions,
  ) {}

  async find(request: TaskSearchRequest): Promise<TaskHits> {
    const match = ftsMatch(searchTerms(request.q));
    if (match === undefined) return NONE;
    // A file that held tasks before the index was added is filled by a background job, never by a search and never at open (an old
    // row can never stop the board from opening). Until it is whole the answer is empty, partial and says why.
    const ready = await this.#ready(request.deadline);
    if (ready !== 'ready')
      return { rows: [], more: false, partial: true, ...(ready === 'building' ? { building: true as const } : {}) };
    const plans = taskSearchPlans(request, match);
    const [page, named] = await Promise.all([
      this.#read<Ranked>(plans.page, request.deadline),
      plans.named === undefined
        ? Promise.resolve<Read<Ranked>>({ ok: true, value: [] })
        : this.#read<Ranked>(plans.named, request.deadline),
    ]);
    const late = !page.ok || !named.ok;
    const found = page.ok ? page.value : [];
    const more = found.length > request.limit;
    const namedIds = new Set((named.ok ? named.value : []).map(row => row.id));
    const ranked = new Map<string, Ranked>();
    for (const row of [...(named.ok ? named.value : []), ...found.slice(0, request.limit)])
      if (!ranked.has(row.id)) ranked.set(row.id, row);
    if (ranked.size === 0) return { rows: [], more, partial: late };
    const read = await this.#candidates([...ranked.keys()], request.deadline);
    // The window's own order, the named task first: the same for every page.
    const rows = [...ranked.values()].flatMap(({ id, rank }): TaskHit[] => {
      const candidate = read.rows.get(id);
      return candidate === undefined
        ? []
        : [{ ...candidate, relevance: Math.max(0, -rank), ...(namedIds.has(id) ? { named: true as const } : {}) }];
    });
    return { rows, more: more && rows.length > 0, partial: late || read.late };
  }

  /**
   * The indexed texts of these tasks WHOLE, for the answer's page: the few rows a person is shown, each text bounded by its field's
   * limit. A read that comes back too large for the worker's page is halved; a task whose text still does not fit, or whose read was
   * late, is missing from the answer (its hit then shows its title), never an error and never a cut text.
   */
  async texts(ids: readonly string[], deadline: Deadline): Promise<ReadonlyMap<string, TaskTexts>> {
    const found = new Map<string, TaskTexts>();
    const take = async (chunk: readonly string[]): Promise<void> => {
      const read = await this.#read<TaskTexts>(textsOf(chunk), deadline);
      if (read.ok) {
        for (const row of read.value) found.set(row.id, row);
      } else if (read.kind === 'too-large' && chunk.length > 1) {
        const half = Math.ceil(chunk.length / 2);
        await Promise.all([take(chunk.slice(0, half)), take(chunk.slice(half))]);
      }
    };
    await take(ids);
    return found;
  }

  /** Waits for the fill in flight, if one is. For an orderly shutdown and for tests. */
  async settled(): Promise<void> {
    await this.#filling;
  }

  /**
   * Whether the index holds every task: `ready` once the marker says so; otherwise the fill job is started (never waited for) and the
   * answer is `building`; `late` when even the marker could not be read in time.
   */
  async #ready(deadline: Deadline): Promise<'ready' | 'building' | 'late'> {
    if (this.#built) return 'ready';
    const marker = await this.#read<{ built: number }>(
      { sql: 'SELECT 1 AS built FROM tasks_fts_state WHERE name = ? LIMIT 1', params: [TASK_INDEX_BUILT] },
      deadline,
    );
    if (!marker.ok) return 'late';
    if (marker.value.length > 0) {
      this.#built = true;
      return 'ready';
    }
    this.#start();
    return 'building';
  }

  /** Starts the fill job unless one runs or one failed a moment ago. A job never rejects: a failure is said and retried later. */
  #start(): void {
    const now = this.options.clock.nowMs();
    if (this.#filling !== undefined || now < this.#retryAt) return;
    this.#filling = this.#fill()
      .then(() => {
        this.#built = true;
      })
      .catch((error: unknown) => {
        this.#retryAt = this.options.clock.nowMs() + RETRY_FILL_MS;
        this.options.warn?.(
          `the task search index could not be filled: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.#filling = undefined;
      });
  }

  /**
   * The index from the tasks, in batches bounded by WORK that start where the last stopped (`TASK_INDEX_FROM`): take the next
   * board-order keys until the text they index reaches FILL_BATCH_BYTES or they are {@link TASK_INDEX_BATCH}, whichever comes
   * first ({@link fillBatchOf}), fill them in ONE short transaction, give the worker back, and go on. A read queued behind the job
   * waits for one bounded batch, never for the board, however long the briefs are.
   */
  async #fill(): Promise<void> {
    const state = await this.#state<{ name: string; value: string }>(
      'SELECT name, value FROM tasks_fts_state WHERE name IN (?, ?) LIMIT 2',
      [TASK_INDEX_BUILT, TASK_INDEX_FROM],
    );
    if (state.some(row => row.name === TASK_INDEX_BUILT)) return;
    let after = state.find(row => row.name === TASK_INDEX_FROM)?.value ?? '';
    for (;;) {
      const rows = await this.#state<{ idk: string; weight: number }>(
        `SELECT idk, ${TASK_INDEX_WEIGHT} AS weight FROM tasks WHERE archived_at IS NULL AND idk > ? ORDER BY idk LIMIT ${String(TASK_INDEX_BATCH)}`,
        [after],
      );
      const taken = fillBatchOf(rows);
      const last = taken.length === rows.length && rows.length < TASK_INDEX_BATCH;
      const through = last ? undefined : taken[taken.length - 1]?.idk;
      const key = `task-index:${crypto.randomUUID()}`;
      const done = await this.db.mutate({
        request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
        statements: taskIndexBatch(after, through, last),
      });
      if (!done.ok) throw new Error(`a batch of the task search index failed: ${done.error.kind}`);
      if (last || through === undefined) return;
      after = through;
      await this.options.clock.sleep(milliseconds(0));
    }
  }

  /** A read of the fill's own, with no search deadline (the worker's own applies); a failure ends the job. */
  async #state<T>(sql: string, params: readonly unknown[]): Promise<readonly T[]> {
    const result = await this.db.page<T>(sql, params);
    if (!result.ok) throw new Error(`the task search index could not be read: ${result.error.kind}`);
    return result.value;
  }

  /** One statement, with what is left of the search's time; a late or busy worker is a value, never an error. */
  async #read<T>(statement: Statement, deadline: Deadline): Promise<Read<T>> {
    const left = deadline.remainingMs();
    if (left <= 0) return { ok: false, kind: 'timeout' };
    const result = await this.db.page<T>(statement.sql, statement.params, { deadlineMs: left });
    if (result.ok) return { ok: true, value: result.value };
    if (result.error.kind === 'timeout' || result.error.kind === 'busy' || result.error.kind === 'too-large')
      return { ok: false, kind: result.error.kind };
    throw new BoardUnavailableError(`the task search could not read the board: ${result.error.kind}`);
  }

  /** The candidates, by id, in parallel chunks that are halved while one comes back too large; a chunk that is late is skipped. */
  async #candidates(
    ids: readonly string[],
    deadline: Deadline,
  ): Promise<{ readonly rows: ReadonlyMap<string, TaskCandidate>; readonly late: boolean }> {
    const rows = new Map<string, TaskCandidate>();
    let late = false;
    const take = async (chunk: readonly string[]): Promise<void> => {
      const read = await this.#read<TaskCandidate>(candidatesOf(chunk), deadline);
      if (read.ok) {
        for (const row of read.value) rows.set(row.id, row);
      } else if (read.kind === 'too-large' && chunk.length > 1) {
        const half = Math.ceil(chunk.length / 2);
        await Promise.all([take(chunk.slice(0, half)), take(chunk.slice(half))]);
      } else late = true;
    };
    const chunks: string[][] = [];
    for (let at = 0; at < ids.length; at += READ_AT_FIRST) chunks.push(ids.slice(at, at + READ_AT_FIRST));
    await Promise.all(chunks.map(take));
    return { rows, late };
  }
}
