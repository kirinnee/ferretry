/**
 * The board's full-text index (Work wiring E22), as schema statements APPENDED to `BOARD_DB_SCHEMA` (kernel CORE-9a runs only
 * the new tail). Nothing here may ever be edited or reordered once released: append a statement instead.
 *
 * - **The tail can never fail on data.** It creates tables and triggers and READS NO TASK, so a file whose cards are old, odd or
 *   damaged still opens. The index of a file that already holds tasks is filled by a BACKGROUND JOB, in batches of
 *   {@link TASK_INDEX_BATCH} tasks ({@link taskIndexBatch}, one short transaction each, the board's own order), and no search or
 *   read ever runs it: a point read behind the job waits for one batch at most. `tasks_fts_state` holds how far the job got
 *   ({@link TASK_INDEX_FROM}) and, once it is whole, {@link TASK_INDEX_BUILT}. Until then a search says `partial`. A batch that
 *   fails stops the job, said out loud, and the next search starts it again where it stopped; the board is open and every write
 *   still works (the triggers cannot fail on a body either, see below), and a task written while the job runs is indexed by its
 *   own trigger and skipped by the job.
 * - `tasks_fts` is a STANDALONE FTS5 table (`tasks` is WITHOUT ROWID: it has no rowid, so it cannot be an external-content table).
 *   Its rowid is the REAL integer rowid of `tasks_fts_ids`, a table that gives each indexed task id one number once, so a write
 *   finds its row by that exact number and no two ids can ever share one (no cast of an id, no collision). The indexed columns are
 *   the words a person finds a task by: its id, title, summary, the text of its ask, clarifications, premise / context / brief /
 *   how-to-test / progress (`body`), and its newest notes (`notes`). The UNINDEXED columns carry what a filter needs.
 * - **Nothing is clipped.** A task's fields are bounded by the contract (a brief 64 KiB, a context 16 KiB, a note's text 4 KiB), so the
 *   index holds every word a person wrote. What a search READS of a long text is bounded where it is read (`excerptSql`).
 * - **Every shape of body is taken as stored.** The extraction checks the JSON type of what it reads (a clarification may be a bare
 *   string, an object or anything else: a string is indexed as it stands, an object by its `text`, the rest is skipped), so an old
 *   row never raises inside the index. A body that is not JSON is not indexed (the store quarantines such a card).
 * - Three triggers keep the table current inside the very write that changes a task; a fourth re-reads a task's notes when a
 *   note is appended. An ARCHIVED task is not indexed.
 * - `open` is 1 for a task still in play (not dropped, not archived, not in a closed lane): the search's open filter.
 */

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
       ${text('$.ask.text')} || ' ' || ${CLARIFICATIONS} || ' ' || ${text('$.premise')} || ' ' || ${text('$.context')} || ' ' || ${text('$.brief')} || ' ' || ${text('$.howToTest')} || ' ' || ${text('$.progress.now')} || ' ' || ${text('$.progress.doneSoFar')} || ' ' || ${text('$.progress.next')},
       coalesce((SELECT group_concat(text, ' ') FROM (SELECT text FROM card_events WHERE card_id = r.id AND kind = 'note' ORDER BY seq DESC LIMIT ${NOTES})), ''),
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
/** The progress of the fill: the board-order key (`idk`) of the last task the job has been through. Gone once the index is built. */
export const TASK_INDEX_FROM = 'fill-from';
/** The tasks one batch of the fill takes: one short transaction, so a read queued behind it waits for this many and no more. */
export const TASK_INDEX_BATCH = 200;

/** A statement and its values. */
export interface FillStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/**
 * ONE batch of the fill: the unarchived tasks whose board-order key is after `after` and, unless this is the last batch, at or
 * before `through`. It numbers them in board order, then indexes the ones that have no row yet (a task written while the job runs
 * was indexed by its trigger and is skipped), then records how far it got, or that the index is whole (the last batch). Idempotent:
 * the same batch twice leaves the index as it was, and a batch the job did not finish is run again whole (one transaction).
 */
export const taskIndexBatch = (after: string, through: string | undefined, last: boolean): readonly FillStatement[] => {
  const range = `r.archived_at IS NULL AND r.idk > ?${through === undefined ? '' : ' AND r.idk <= ?'} AND ${INDEXABLE}`;
  const params = through === undefined ? [after] : [after, through];
  const pending = `NOT EXISTS (SELECT 1 FROM tasks_fts f WHERE f.rowid = ${NUMBER_OF('r.id')})`;
  return [
    {
      sql: `INSERT OR IGNORE INTO tasks_fts_ids (task_id) SELECT r.id FROM tasks r WHERE ${range} ORDER BY r.idk`,
      params,
    },
    { sql: `INSERT INTO tasks_fts (${FTS_COLUMNS}) ${SELECT_ROW} WHERE ${range} AND ${pending}`, params },
    ...(last
      ? [
          {
            sql: `INSERT OR REPLACE INTO tasks_fts_state (name, value) VALUES ('${TASK_INDEX_BUILT}', '1')`,
            params: [],
          },
          { sql: 'DELETE FROM tasks_fts_state WHERE name = ?', params: [TASK_INDEX_FROM] },
        ]
      : [
          {
            sql: `INSERT OR REPLACE INTO tasks_fts_state (name, value) VALUES ('${TASK_INDEX_FROM}', ?)`,
            params: [through],
          },
        ]),
  ];
};

export const TASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE tasks_fts USING fts5(
     ident, title, summary, body, notes, task_id UNINDEXED, project UNINDEXED, topic UNINDEXED, open UNINDEXED, updated UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  // The number each indexed task id is kept under: a real rowid, never a cast of the id.
  'CREATE TABLE tasks_fts_ids (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL UNIQUE)',
  'CREATE TABLE tasks_fts_state (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
  // A file with no task needs no fill: it is built as it stands. A file that holds tasks is filled by a background job.
  `INSERT INTO tasks_fts_state (name, value) SELECT '${TASK_INDEX_BUILT}', '1' WHERE NOT EXISTS (SELECT 1 FROM tasks)`,
  `CREATE TRIGGER tasks_fts_in AFTER INSERT ON tasks BEGIN ${INSERT_ROW('r.id = new.id')}; END`,
  `CREATE TRIGGER tasks_fts_up AFTER UPDATE OF title, summary, body, topic, dropped, category, archived_at, project, updated_at ON tasks
     BEGIN ${DELETE_ROW('old.id')}; ${INSERT_ROW('r.id = new.id')}; END`,
  `CREATE TRIGGER tasks_fts_out AFTER DELETE ON tasks BEGIN ${DELETE_ROW('old.id')}; DELETE FROM tasks_fts_ids WHERE task_id = old.id; END`,
  // A note appended to a task re-reads that task's newest notes into its row.
  `CREATE TRIGGER tasks_fts_note AFTER INSERT ON card_events WHEN new.kind = 'note'
     BEGIN ${DELETE_ROW('new.card_id')}; ${INSERT_ROW('r.id = new.card_id')}; END`,
];
