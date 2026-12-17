/**
 * The board's full-text index (Work wiring E22), as schema statements APPENDED to `BOARD_DB_SCHEMA` (kernel CORE-9a runs only
 * the new tail). Nothing here may ever be edited or reordered once released: append a statement instead.
 *
 * - **The tail can never fail on data.** It creates tables and triggers and READS NO TASK, so a file whose cards are old, odd or
 *   damaged still opens. The index of a file that already holds tasks is filled by {@link TASK_INDEX_REBUILD}, which the first
 *   search runs (one transaction, and `tasks_fts_state` says it ran). A rebuild that fails leaves search unavailable, said in the
 *   answer; the board is open and every write still works (the triggers cannot fail on a body either, see below).
 * - `tasks_fts` is a STANDALONE FTS5 table (`tasks` is WITHOUT ROWID: it has no rowid, so it cannot be an external-content table).
 *   Its rowid is the REAL integer rowid of `tasks_fts_ids`, a table that gives each indexed task id one number once, so a write
 *   finds its row by that exact number and no two ids can ever share one (no cast of an id, no collision). The indexed columns are
 *   the words a person finds a task by: its id, title, summary, the text of its ask, clarifications, premise / context / brief /
 *   how-to-test / progress (`body`), and its newest notes (`notes`). The UNINDEXED columns carry what a filter needs.
 * - Every column is clipped, so one huge task cannot make the index (or one candidate read) huge.
 * - **Every shape of body is taken as stored.** The extraction checks the JSON type of what it reads (a clarification may be a bare
 *   string, an object or anything else: a string is indexed as it stands, an object by its `text`, the rest is skipped), so an old
 *   row never raises inside the index. A body that is not JSON is not indexed (the store quarantines such a card).
 * - Three triggers keep the table current inside the very write that changes a task; a fourth re-reads a task's notes when a
 *   note is appended. An ARCHIVED task is not indexed.
 * - `open` is 1 for a task still in play (not dropped, not archived, not in a closed lane): the search's open filter.
 */

/** The most characters one indexed column holds. */
const CLIP = 8000;
const NOTES = 20;

const BODY = (alias: string): string => `CASE WHEN json_valid(${alias}.body) THEN ${alias}.body ELSE '{}' END`;
/** The text at a JSON path of the body, as stored (a nested object or number reads as its own text); nothing when it is not there. */
const text = (path: string): string => `coalesce(json_extract(${BODY('r')}, '${path}'), '')`;
/**
 * The words of every clarification the owner gave: a string as it stands, an object's `text` when that is a string, nothing for any
 * other shape. `json_extract` runs only on an element that is an object, so a bare string never reaches it as if it were JSON.
 */
const CLARIFICATIONS = `coalesce((SELECT group_concat(
         CASE c.type WHEN 'text' THEN c.value WHEN 'object' THEN CASE WHEN json_type(c.value, '$.text') = 'text' THEN json_extract(c.value, '$.text') END END, ' ')
       FROM json_each(${BODY('r')}, '$.clarifications') c), '')`;

/** The number the index keeps a task under: the real rowid of its `tasks_fts_ids` row. */
const NUMBER_OF = (id: string): string => `(SELECT n.id FROM tasks_fts_ids n WHERE n.task_id = ${id})`;

/** The row the index keeps for the task `r` (a `tasks` row), as the values of `FTS_COLUMNS`. */
const SELECT_ROW = `SELECT ${NUMBER_OF('r.id')}, r.id, r.title, r.summary,
       substr(${text('$.ask.text')} || ' ' || ${CLARIFICATIONS} || ' ' || ${text('$.premise')} || ' ' || ${text('$.context')} || ' ' || ${text('$.brief')} || ' ' || ${text('$.howToTest')} || ' ' || ${text('$.progress.now')} || ' ' || ${text('$.progress.doneSoFar')} || ' ' || ${text('$.progress.next')}, 1, ${CLIP}),
       substr(coalesce((SELECT group_concat(text, ' ') FROM (SELECT text FROM card_events WHERE card_id = r.id AND kind = 'note' ORDER BY seq DESC LIMIT ${NOTES})), ''), 1, ${CLIP}),
       r.id, r.project, r.topic,
       CASE WHEN r.dropped = 0 AND (r.category IS NULL OR r.category <> 'closed') THEN 1 ELSE 0 END, r.updated_at
  FROM tasks r`;

/**
 * A task the index can hold: its body is JSON. A damaged body is simply not indexed: a write must never fail because of what the
 * index cannot hold, and a damaged card is quarantined by the store, not searched.
 */
const INDEXABLE = 'json_valid(r.body)';

const FTS_COLUMNS = 'rowid, ident, title, summary, body, notes, task_id, project, topic, open, updated';
/** The tasks matching `where`: given their numbers, then their rows. */
const INSERT_ROW = (where: string): string =>
  `INSERT OR IGNORE INTO tasks_fts_ids (task_id) SELECT r.id FROM tasks r WHERE ${where} AND r.archived_at IS NULL AND ${INDEXABLE};
   INSERT INTO tasks_fts (${FTS_COLUMNS}) ${SELECT_ROW} WHERE ${where} AND r.archived_at IS NULL AND ${INDEXABLE}`;
const DELETE_ROW = (id: string): string => `DELETE FROM tasks_fts WHERE rowid = ${NUMBER_OF(id)}`;

/** The marker `tasks_fts_state` holds once the whole index has been built from the tasks that were already there. */
export const TASK_INDEX_BUILT = 'built';

/**
 * The whole index again, from `tasks` and `card_events`, in ONE transaction: idempotent (run twice, the index is the same), so it
 * is both the first fill of a file that already holds tasks and the repair of an index a person suspects. Numbers are handed out
 * in board order, so a later task always has a larger number than an earlier one.
 */
export const TASK_INDEX_REBUILD: readonly string[] = [
  'DELETE FROM tasks_fts',
  'DELETE FROM tasks_fts_ids',
  `INSERT INTO tasks_fts_ids (task_id) SELECT r.id FROM tasks r WHERE r.archived_at IS NULL AND ${INDEXABLE} ORDER BY r.idk`,
  `INSERT INTO tasks_fts (${FTS_COLUMNS}) ${SELECT_ROW} WHERE r.archived_at IS NULL AND ${INDEXABLE}`,
  `INSERT OR REPLACE INTO tasks_fts_state (name, value) VALUES ('${TASK_INDEX_BUILT}', '1')`,
];

export const TASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE tasks_fts USING fts5(
     ident, title, summary, body, notes, task_id UNINDEXED, project UNINDEXED, topic UNINDEXED, open UNINDEXED, updated UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  // The number each indexed task id is kept under: a real rowid, never a cast of the id.
  'CREATE TABLE tasks_fts_ids (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL UNIQUE)',
  'CREATE TABLE tasks_fts_state (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
  // A file with no task needs no fill: it is built as it stands. A file that holds tasks is filled by the first search.
  `INSERT INTO tasks_fts_state (name, value) SELECT '${TASK_INDEX_BUILT}', '1' WHERE NOT EXISTS (SELECT 1 FROM tasks)`,
  `CREATE TRIGGER tasks_fts_in AFTER INSERT ON tasks BEGIN ${INSERT_ROW('r.id = new.id')}; END`,
  `CREATE TRIGGER tasks_fts_up AFTER UPDATE OF title, summary, body, topic, dropped, category, archived_at, project, updated_at ON tasks
     BEGIN ${DELETE_ROW('old.id')}; ${INSERT_ROW('r.id = new.id')}; END`,
  `CREATE TRIGGER tasks_fts_out AFTER DELETE ON tasks BEGIN ${DELETE_ROW('old.id')}; DELETE FROM tasks_fts_ids WHERE task_id = old.id; END`,
  // A note appended to a task re-reads that task's newest notes into its row.
  `CREATE TRIGGER tasks_fts_note AFTER INSERT ON card_events WHEN new.kind = 'note'
     BEGIN ${DELETE_ROW('new.card_id')}; ${INSERT_ROW('r.id = new.card_id')}; END`,
];
