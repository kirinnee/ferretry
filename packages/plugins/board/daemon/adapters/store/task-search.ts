/**
 * Searching the board's tasks (Work wiring E22): one indexed read of `tasks_fts` on the board's database worker.
 *
 * - **Indexed.** Every query names the FTS table (`MATCH`) and so costs the tasks that match, never the tasks there are. A
 *   topic filter walks the topic's tree by the `tasks_topic` and `tasks_parent` indexes.
 * - **Bounded.** A query carries a row cap and a deadline. A statement that answers late or finds the worker busy answers what
 *   it has (nothing) with `more`, never an error and never a wait: the caller says "there is more" and a narrower search finds it.
 *   A statement already inside SQLite cannot be stopped (the worker's declared gap), which is why the cap, not the clock, is
 *   what keeps one query small.
 * - **A candidate finder, not the answer.** It finds tasks whose STORED text holds the words. Whether a task still holds them
 *   with secrets masked is the caller's judgement (`WorkSearchService`), so a search is no way to guess a secret.
 */
import { ftsMatch, searchTerms } from '@ferretry/std';
import { type BoardDb } from './lazy-db.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';

/** The most candidates one search asks for, whatever the page. */
export const MAX_TASK_CANDIDATES = 300;
/** The most matches a search counts (a bigger number says "at least"). */
export const TASK_COUNT_CAP = 1000;
/** The tasks of one topic the filter walks at most. */
const TOPIC_TREE_CAP = 5000;
/** How long one search statement may take before it answers `more` instead. */
const TASK_SEARCH_BUDGET_MS = 400;

export interface TaskSearchRequest {
  readonly q: string;
  /** Only tasks still in play (not dropped, not in a closed lane). */
  readonly open: boolean;
  /** Closed work older than this instant is left out (unless `open` is false and this is undefined). */
  readonly closedSince?: string;
  readonly project?: string;
  /** An agenda item, by its bare id (`A12`): its top tasks and every task under them. */
  readonly topic?: string;
  /** Candidates wanted, best first. */
  readonly limit: number;
}

export interface TaskHits {
  /** The best matches first. */
  readonly ids: readonly string[];
  /** How many tasks match (at most {@link TASK_COUNT_CAP}). */
  readonly total: number;
  /** More matches exist than were returned, or the read ran out of its budget. */
  readonly more: boolean;
}

const NONE: TaskHits = { ids: [], total: 0, more: false };

interface Where {
  readonly cte: string;
  readonly from: string;
  readonly params: readonly unknown[];
}

const filterOf = (request: TaskSearchRequest, match: string): Where => {
  const where = ['tasks_fts MATCH ?'];
  const params: unknown[] = [];
  let cte = '';
  const topicParams: unknown[] = [];
  if (request.topic !== undefined) {
    cte = `WITH RECURSIVE tree(id) AS (
      SELECT id FROM tasks WHERE topic IS NOT NULL AND substr(topic, instr(topic, '/') + 1) = ?
      UNION SELECT c.id FROM tasks c JOIN tree ON c.parent = tree.id LIMIT ${TOPIC_TREE_CAP}) `;
    topicParams.push(request.topic);
    where.push('task_id IN (SELECT id FROM tree)');
  }
  params.push(match);
  if (request.open) where.push('open = 1');
  else if (request.closedSince !== undefined) {
    where.push('(open = 1 OR updated >= ?)');
    params.push(request.closedSince);
  }
  if (request.project !== undefined) {
    where.push('project = ?');
    params.push(request.project);
  }
  return { cte, from: `FROM tasks_fts WHERE ${where.join(' AND ')}`, params: [...topicParams, ...params] };
};

/** The two statements of a search: the best candidates, and how many tasks match (capped). */
export const taskSearchSql = (
  request: TaskSearchRequest,
  match: string,
): { page: string; count: string; params: readonly unknown[] } => {
  const { cte, from, params } = filterOf(request, match);
  return {
    page: `${cte}SELECT task_id AS id, bm25(tasks_fts, 20, 10, 6, 3, 1.5, 0, 0, 0, 0, 0) AS score ${from} ORDER BY score LIMIT ?`,
    count: `${cte}SELECT count(*) AS n FROM (SELECT 1 ${from} LIMIT ${TASK_COUNT_CAP + 1}) LIMIT 1`,
    params,
  };
};

export class TaskSearch {
  constructor(
    private readonly db: Pick<BoardDb, 'page'>,
    private readonly budgetMs: number = TASK_SEARCH_BUDGET_MS,
  ) {}

  async find(request: TaskSearchRequest): Promise<TaskHits> {
    const match = ftsMatch(searchTerms(request.q));
    if (match === undefined) return NONE;
    const wanted = Math.min(request.limit, MAX_TASK_CANDIDATES);
    const sql = taskSearchSql(request, match);
    const options = { deadlineMs: this.budgetMs };
    const [found, counted] = await Promise.all([
      this.db.page<{ id: string }>(sql.page, [...sql.params, wanted + 1], options),
      this.db.page<{ n: number }>(sql.count, sql.params, options),
    ]);
    // A search that runs out of its budget, or finds the worker busy, answers "more" and nothing else: never an error.
    const late = (result: { ok: boolean; error?: { kind: string } }): boolean =>
      !result.ok && (result.error?.kind === 'timeout' || result.error?.kind === 'busy');
    if (late(found) || late(counted)) return { ids: [], total: 0, more: true };
    if (!found.ok) throw new BoardUnavailableError(`the task search could not read the board: ${found.error.kind}`);
    const ids = found.value.slice(0, wanted).map(row => row.id);
    const total = counted.ok ? Math.min(counted.value[0]?.n ?? 0, TASK_COUNT_CAP) : ids.length;
    return {
      ids,
      total,
      more: found.value.length > wanted || (counted.ok && (counted.value[0]?.n ?? 0) > TASK_COUNT_CAP),
    };
  }
}
