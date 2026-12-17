/**
 * The board's full-text index (Work wiring E22), as schema statements APPENDED to `BOARD_DB_SCHEMA` (kernel CORE-9a runs only
 * the new tail; the backfill below is one statement of that tail, so a file that already holds tasks is filled once, at open,
 * before any other call is answered). Nothing here may ever be edited or reordered: append a statement instead.
 *
 * - `tasks_fts` is a STANDALONE FTS5 table (`tasks` is WITHOUT ROWID, so it cannot be an external-content table). Its rowid is
 *   the task id as a number (`rowidOf`), so a write finds its row by rowid and never scans the index. The indexed columns are
 *   the words a person finds a task by: its id, title, summary, the text of its ask, clarifications, premise / context / brief / how-to-test /
 *   progress (`body`), and its newest notes (`notes`). The UNINDEXED columns carry what a filter needs without reading `tasks`.
 * - Every column is clipped, so one huge task cannot make the index (or one candidate read) huge.
 * - Three triggers keep the table current inside the very write that changes a task; a fourth re-reads a task's notes when a
 *   note is appended. An ARCHIVED task is not indexed.
 * - `open` is 1 for a task still in play (not dropped, not archived, not in a closed lane): the search's open filter.
 */

/** The task id as a number: its kind letter picks one of four residues, its number the rest (ids are `[BFIC][1-9][0-9]{0,8}`). */
export const rowidSql = (id: string): string =>
  `(CAST(substr(${id}, 2) AS INTEGER) * 4 + instr('BFIC', substr(${id}, 1, 1)) - 1)`;

/** The most characters one indexed column holds. */
const CLIP = 8000;
const NOTES = 20;

const text = (path: string): string => `coalesce(json_extract(r.body, '${path}'), '')`;
/** The words of every clarification the owner gave (each `{ text }` of `$.clarifications`). */
const CLARIFICATIONS = `coalesce((SELECT group_concat(json_extract(c.value, '$.text'), ' ') FROM json_each(r.body, '$.clarifications') c), '')`;

/** The row the index keeps for the task `r` (a `tasks` row), as the values of `FTS_COLUMNS`. */
const SELECT_ROW = `SELECT ${rowidSql('r.id')}, r.id, r.title, r.summary,
       substr(${text('$.ask.text')} || ' ' || ${CLARIFICATIONS} || ' ' || ${text('$.premise')} || ' ' || ${text('$.context')} || ' ' || ${text('$.brief')} || ' ' || ${text('$.howToTest')} || ' ' || ${text('$.progress.now')} || ' ' || ${text('$.progress.doneSoFar')} || ' ' || ${text('$.progress.next')}, 1, ${CLIP}),
       substr(coalesce((SELECT group_concat(text, ' ') FROM (SELECT text FROM card_events WHERE card_id = r.id AND kind = 'note' ORDER BY seq DESC LIMIT ${NOTES})), ''), 1, ${CLIP}),
       r.id, r.project, r.topic,
       CASE WHEN r.dropped = 0 AND (r.category IS NULL OR r.category <> 'closed') THEN 1 ELSE 0 END, r.updated_at
  FROM tasks r`;

/**
 * A task the index can hold: its id is `[BFIC][1-9][0-9]{0,8}` and its body is JSON. A row stored under any other id (two of them
 * would share one rowid) or with a damaged body (`json_extract` raises on it) is simply not indexed: a write must never fail
 * because of what the index cannot hold, and a damaged card is quarantined by the store, not searched.
 */
const INDEXABLE = `substr(r.id, 1, 1) IN ('B', 'F', 'I', 'C') AND substr(r.id, 2) GLOB '[1-9]*' AND substr(r.id, 2) NOT GLOB '*[^0-9]*' AND length(r.id) <= 10 AND json_valid(r.body)`;

const FTS_COLUMNS = 'rowid, ident, title, summary, body, notes, task_id, project, topic, open, updated';
const INSERT_ROW = (where: string): string =>
  `INSERT INTO tasks_fts (${FTS_COLUMNS}) ${SELECT_ROW} WHERE ${where} AND r.archived_at IS NULL AND ${INDEXABLE}`;
const DELETE_ROW = (id: string): string => `DELETE FROM tasks_fts WHERE rowid = ${rowidSql(id)}`;

/** The rowid of a task id, computed here: the number `rowidSql` makes, so a read finds the row without reading `tasks`. */
export const rowidOf = (id: string): number => Number(id.slice(1)) * 4 + 'BFIC'.indexOf(id[0] ?? '');

/**
 * The whole index again, from `tasks`, `card_events`: idempotent (run twice, the index is the same), so it is both the backfill of a
 * file that already holds tasks and the repair of an index a person suspects.
 */
export const TASK_INDEX_REBUILD: readonly string[] = [
  'DELETE FROM tasks_fts',
  `INSERT INTO tasks_fts (${FTS_COLUMNS}) ${SELECT_ROW} WHERE r.archived_at IS NULL AND ${INDEXABLE}`,
];

export const TASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE tasks_fts USING fts5(
     ident, title, summary, body, notes, task_id UNINDEXED, project UNINDEXED, topic UNINDEXED, open UNINDEXED, updated UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  // A file that already holds tasks: filled once, here, in the tail.
  ...TASK_INDEX_REBUILD,
  `CREATE TRIGGER tasks_fts_in AFTER INSERT ON tasks BEGIN ${INSERT_ROW('r.id = new.id')}; END`,
  `CREATE TRIGGER tasks_fts_up AFTER UPDATE OF title, summary, body, topic, dropped, category, archived_at, project, updated_at ON tasks
     BEGIN ${DELETE_ROW('old.id')}; ${INSERT_ROW('r.id = new.id')}; END`,
  `CREATE TRIGGER tasks_fts_out AFTER DELETE ON tasks BEGIN ${DELETE_ROW('old.id')}; END`,
  // A note appended to a task re-reads that task's newest notes into its row.
  `CREATE TRIGGER tasks_fts_note AFTER INSERT ON card_events WHEN new.kind = 'note'
     BEGIN ${DELETE_ROW('new.card_id')}; ${INSERT_ROW('r.id = new.card_id')}; END`,
];
