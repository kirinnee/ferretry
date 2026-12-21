/**
 * THE PROJECT-WIDE HISTORY, READ FROM THE BOARD'S DATABASE (E20b): the structural events of public, unarchived tasks, newest
 * first by `(at, task id, seq)`, one keyset page at a time (never OFFSET), optionally only the tasks of one topic.
 *
 * - Without a topic the page is ONE walk of `card_events_at` from the cursor (`at DESC, card_id DESC, seq DESC`, partial on
 *   `bulk = 0`, so the pile of notes is not in it) with a primary-key read of each task: the project, visibility and archive
 *   filters are applied to the task the event belongs to. The walk is forced (`CROSS JOIN`, `INDEXED BY`) so the planner
 *   cannot start from `tasks` and sort.
 * - With a topic the task set comes first: the top tasks that name the ask (`tasks_topic_ask`, by the ask id alone: the ferret in
 *   the key is whoever wrote it) and everything below them (`tasks_parent`), then each task's structural events
 *   (`card_events_core`); the listing is that set's events, sorted. A topic's task tree is bounded, so the sort is.
 * - A page is 256 KiB at most: when the database says `too-large` the page is halved and read again, down to one entry.
 * - An event that does not parse is the board's own damage and is refused by sentence, as `cardEvents` refuses it; nothing is
 *   skipped silently.
 */
import { CardEventSchema, type ProjectHistoryEntry, type BoardProjectId } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';
import { TOPIC_ASK_SQL } from './board-db-schema.ts';
import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

/**
 * Edges a topic's tree is walked down from its top task, at most (the tree's own depth cap is 64: past it nothing is below; the
 * same bound as `OPEN_ON_TOPIC_SQL`).
 */
const TOPIC_WALK_DEPTH = 66;

/** The listing a page belongs to. */
export interface ProjectHistoryScope {
  readonly project?: BoardProjectId;
  /** An ask id (`A12`). */
  readonly topic?: string;
}

/** The sort key of an entry: where the page after it starts. */
export interface ProjectHistoryKey {
  readonly at: string;
  readonly task: string;
  readonly seq: number;
}

/** One entry as the store holds it: the words of its event are the reader's. */
type StoredHistoryEntry = Omit<ProjectHistoryEntry, 'text'> & { readonly seq: number };

/** A page read: the entries (newest first, with the key of each) and whether older ones are waiting. */
export interface ProjectHistoryRows {
  readonly entries: readonly StoredHistoryEntry[];
  readonly more: boolean;
}

interface Row {
  readonly task: string;
  readonly title: string;
  readonly at: string;
  readonly seq: number;
  readonly data: string;
}

const COLUMNS = 'e.card_id AS task, k.title AS title, e.at AS at, e.seq AS seq, e.data AS data';
const AFTER = '(e.at, e.card_id, e.seq) < (?, ?, ?)';
const ORDER = 'ORDER BY e.at DESC, e.card_id DESC, e.seq DESC';

/** The statement of one page of the listing, and its parameters. A pure function of the scope and the cursor. */
export const projectHistorySql = (
  scope: ProjectHistoryScope,
  after: ProjectHistoryKey | undefined,
  limit: number,
): { readonly sql: string; readonly params: readonly unknown[] } => {
  const project = scope.project === undefined ? [] : ['k.project = ?'];
  const cursor = after === undefined ? [] : [AFTER];
  const where = ["k.visibility = 'public'", 'k.archived_at IS NULL', ...project, ...cursor].join(' AND ');
  const tail = after === undefined ? [] : [after.at, after.task, after.seq];
  if (scope.topic === undefined) {
    return {
      sql: `SELECT ${COLUMNS} FROM card_events e INDEXED BY card_events_at CROSS JOIN tasks k ON k.id = e.card_id
        WHERE e.bulk = 0 AND ${where} ${ORDER} LIMIT ${limit}`,
      params: [...(scope.project === undefined ? [] : [scope.project]), ...tail],
    };
  }
  return {
    sql: `WITH RECURSIVE under(id, n) AS (
        SELECT id, 1 FROM tasks INDEXED BY tasks_topic_ask WHERE ${TOPIC_ASK_SQL} = ? AND topic IS NOT NULL
        UNION ALL SELECT t.id, under.n + 1 FROM tasks t JOIN under ON t.parent = under.id WHERE under.n < ${TOPIC_WALK_DEPTH}
      )
      SELECT ${COLUMNS} FROM under CROSS JOIN tasks k ON k.id = under.id
        CROSS JOIN card_events e INDEXED BY card_events_core ON e.card_id = under.id AND e.bulk = 0
        WHERE ${where} ${ORDER} LIMIT ${limit}`,
    params: [scope.topic, ...(scope.project === undefined ? [] : [scope.project]), ...tail],
  };
};

/** The JSON a stored event holds, or `undefined` for text that is not JSON. */
const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** One stored row as an entry: its event read through the board's one event schema, or the damage named. */
const entryOf = (row: Row): StoredHistoryEntry => {
  const parsed = CardEventSchema.safeParse(jsonOf(row.data));
  if (!parsed.success) throw new BoardUnavailableError(`event ${row.seq} of ${row.task} does not parse`);
  return { task: row.task, title: row.title, at: row.at, seq: row.seq, event: parsed.data };
};

/** The page of the listing after `after` (or its newest page): `limit` entries at most, fewer when the page would be over 256 KiB. */
export async function readProjectHistory(
  db: Pick<BoardDb, 'page'>,
  scope: ProjectHistoryScope,
  after: ProjectHistoryKey | undefined,
  limit: number,
): Promise<ProjectHistoryRows> {
  let size = Math.max(1, limit);
  for (;;) {
    const { sql, params } = projectHistorySql(scope, after, size + 1);
    const rows = await db.page<Row>(sql, params);
    if (!rows.ok && rows.error.kind === 'too-large' && size > 1) {
      size = Math.max(1, Math.floor(size / 2));
      continue;
    }
    if (!rows.ok) throw refusalOf(rows.error);
    return { entries: rows.value.slice(0, size).map(entryOf), more: rows.value.length > size };
  }
}
