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
 * - **A candidate finder, not the answer.** It reads the STORED text of the tasks whose index holds the words. Whether a task
 *   still holds them with secrets masked is the caller's judgement (`WorkSearchService`), so a search is no way to guess a secret.
 */
import { type Deadline, ftsMatch, raceDeadline, searchTerms } from '@ferretry/std';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import type { BoardDb } from './lazy-db.ts';
import { TASK_INDEX_BUILT, TASK_INDEX_REBUILD } from './task-search-schema.ts';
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

/** The task rows and the indexed texts of these ids (by primary key and rowid): no history, no event windows. */
const candidatesOf = (ids: readonly string[]): Statement => ({
  sql: `SELECT id, project, lane, category, dropped, owner, title, summary, updated_at,
       (SELECT body FROM tasks_fts WHERE rowid = (SELECT n.id FROM tasks_fts_ids n WHERE n.task_id = tasks.id)) AS fbody,
       (SELECT notes FROM tasks_fts WHERE rowid = (SELECT n.id FROM tasks_fts_ids n WHERE n.task_id = tasks.id)) AS fnotes
  FROM tasks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

/** One match of the window: the task id and the index's BM25 rank (lower is better). */
interface Ranked {
  readonly id: string;
  readonly rank: number;
}

type Read<T> = { readonly ok: true; readonly value: readonly T[] } | { readonly ok: false; readonly kind: string };

export class TaskSearch {
  /** The index is known to hold every task (the marker was read, or this search built it). */
  #built = false;
  /** The build in flight: one at a time, shared by every search that finds the index not yet built. */
  #building: Promise<void> | undefined;

  constructor(private readonly db: Pick<BoardDb, 'page' | 'mutate'>) {}

  async find(request: TaskSearchRequest): Promise<TaskHits> {
    const match = ftsMatch(searchTerms(request.q));
    if (match === undefined) return NONE;
    // A file that held tasks before the index was added is filled once, here and never at open (an old row can never stop the
    // board from opening). Until it is whole the answer is empty and partial; a build that fails is a refusal, said by the caller.
    if (!(await this.#ready(request.deadline))) return { rows: [], more: false, partial: true };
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

  /** Whether the index holds every task: read once, built by the first search that finds it missing (which waits only as long as its budget). */
  async #ready(deadline: Deadline): Promise<boolean> {
    if (this.#built) return true;
    const marker = await this.#read<{ built: number }>(
      { sql: 'SELECT 1 AS built FROM tasks_fts_state WHERE name = ? LIMIT 1', params: [TASK_INDEX_BUILT] },
      deadline,
    );
    if (!marker.ok) return false;
    if (marker.value.length === 0) {
      this.#building ??= this.#build().finally(() => {
        this.#building = undefined;
      });
      if (
        !(await raceDeadline(
          this.#building.then(() => true),
          deadline,
          false,
        ))
      )
        return false;
    }
    this.#built = true;
    return true;
  }

  /** The whole index from the tasks, in one transaction: all of it or none. */
  async #build(): Promise<void> {
    const key = `task-index:${crypto.randomUUID()}`;
    const done = await this.db.mutate({
      request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
      statements: TASK_INDEX_REBUILD.map(sql => ({ sql })),
    });
    if (!done.ok) throw new BoardUnavailableError(`the task search index could not be built: ${done.error.kind}`);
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
