/**
 * The board's full-text index (Work wiring E22), as schema statements APPENDED to `BOARD_DB_SCHEMA` (kernel CORE-9a runs only
 * the new tail). Nothing here may ever be edited or reordered once released: append a statement instead.
 *
 * **THE INDEX HOLDS MASKED TEXT ONLY.** SQL cannot call the vault, so no trigger writes text into the index. A trigger only MARKS a
 * task as changed (`tasks_fts_dirty`: its id and a version, no text), inside the very write that changed it, and the index JOB
 * (`TaskSearch`, JavaScript) reads the marked tasks, has the vault mask the WHOLE text of every field, and writes only the masked
 * text into `tasks_fts`. A secret never enters the index, so a search judges nothing at read time (docs/work-search.md).
 *
 * - **The tail can never fail on data.** It creates tables and triggers and READS NO TASK, so a file whose cards are old, odd or
 *   damaged still OPENS. A file that already holds tasks is indexed by the job, which first marks every task (an id read, never a body).
 * - `tasks_fts_dirty (task_id, ver, stale)`: a task whose index row is behind. `ver` rises on every change, so the job removes a mark
 *   only if the task did not change since it read it. `stale = 1` says the row's text was masked under an OLDER set of values (or was
 *   never indexed): the index cannot be trusted for it, so a search says `building` until none is left. A mark with `stale = 0` is an
 *   ordinary write: the row keeps its last masked text for the moment until the job replaces it.
 * - `tasks_fts_state` holds `saved-version`: the DURABLE identity of the saved values (the vault's secrets and the Accounts logins) that the index was last made under (a digest of the
 *   sealed entries of both; never of a value). When the vault's version moves, the job marks every task `stale` and records the new one; a search that finds the two apart says `building`.
 * - `tasks_fts` is a STANDALONE FTS5 table (`tasks` is WITHOUT ROWID: it has no rowid, so it cannot be an external-content table).
 *   Its rowid is the REAL integer rowid of `tasks_fts_ids`, a table that gives each indexed task id one number once, so a write
 *   finds its row by that exact number and no two ids can ever share one (no cast of an id, no collision). The indexed columns are
 *   the words a person finds a task by: its id, title, summary, the text of its ask, clarifications, premise / context / brief /
 *   how-to-test / progress (`body`), and its newest notes (`notes`). The UNINDEXED columns carry what a filter needs.
 * - **Nothing is clipped.** A task's fields are bounded by the contract (a brief 64 KiB, a context 16 KiB, a note's text 4 KiB), so the
 *   index holds every word a person wrote, masked. What a hit SHOWS of a long text is an excerpt cut by SQLite from the masked index.
 * - **Every shape of body is taken as stored.** The extraction checks the JSON type of what it reads (a clarification may be a bare
 *   string, an object or anything else: a string is indexed as it stands, an object by its `text`, the rest is skipped), so an old
 *   row never raises inside the job. A body that is not JSON is not indexed (the store quarantines such a card).
 * - An ARCHIVED task is not indexed. `open` is 1 for a task still in play (not dropped, not archived, not in a closed lane).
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

/** A task the index can hold: its body is JSON. A damaged body is simply not indexed (a write must never fail because of what the index cannot hold). */
const INDEXABLE = 'json_valid(r.body)';

/** Marks a task as behind the index (an insert, or one more version of the mark that is there). Holds no text. */
const MARK = (id: string): string =>
  `INSERT INTO tasks_fts_dirty (task_id, ver, stale) VALUES (${id}, 1, 0) ON CONFLICT (task_id) DO UPDATE SET ver = ver + 1`;

/** The row of `tasks_fts_state` that holds the vault's saved-secrets version the index was made under. */
export const TASK_INDEX_VERSION = 'saved-version';
/** The most tasks one batch takes (a bound on its statements; the bytes bound it further, see `indexBatchOf`). */
const TASK_INDEX_BATCH = 200;

/**
 * SQL for the text a task puts into the index, by its size in BYTES (`octet_length` is read from the row's header: a batch's weights cost
 * no scan of the bodies): the title, summary and body (whose JSON holds every indexed field) and its newest notes.
 */
const TASK_INDEX_WEIGHT = `(octet_length(r.title) + octet_length(r.summary) + octet_length(r.body)
  + coalesce((SELECT sum(octet_length(n.text)) FROM (SELECT text FROM card_events WHERE card_id = r.id AND kind = 'note' ORDER BY seq DESC LIMIT ${String(NOTES)}) n), 0))`;

/**
 * The next tasks that are behind the index, with their versions and weights: stale ones first, then the ordinary writes, each in id order.
 *
 * **The page is picked BEFORE anything is weighed.** The inner query takes at most one batch of ids from each of the two partial indexes
 * (`WHERE stale = 1 ORDER BY task_id LIMIT n`, then `stale = 0`: each an ordered walk of an index that stops at the limit, with no sort);
 * the two arms of a `UNION ALL` run in turn and the compound stops at `n` rows, so the second arm never starts when the first fills the
 * page. Only the outer query joins those `n` rows to `tasks` and weighs them. A page costs one batch whatever the size of the dirty set.
 */
export const dirtyPage = (): { readonly sql: string } => ({
  sql: `SELECT p.id AS id, p.ver AS ver, coalesce(${TASK_INDEX_WEIGHT}, 0) AS weight
  FROM (
    SELECT task_id AS id, ver FROM (SELECT task_id, ver FROM tasks_fts_dirty WHERE stale = 1 ORDER BY task_id LIMIT ${String(TASK_INDEX_BATCH)})
    UNION ALL
    SELECT task_id, ver FROM (SELECT task_id, ver FROM tasks_fts_dirty WHERE stale = 0 ORDER BY task_id LIMIT ${String(TASK_INDEX_BATCH)})
    LIMIT ${String(TASK_INDEX_BATCH)}
  ) p LEFT JOIN tasks r ON r.id = p.id`,
});

/** The next task ids after `after`, in id order, at most one batch: one chunk of a reseed, read as ids and never as bodies. */
export const RESEED_PAGE = `SELECT id FROM tasks WHERE id > ? ORDER BY id LIMIT ${String(TASK_INDEX_BATCH)}`;

/** The SQL for each text a task puts into the index (alias `r` is the `tasks` row): what the job reads, and reads in slices when a row does not fit a page. */
export const TASK_TEXTS = {
  title: 'r.title',
  summary: 'r.summary',
  body: `${text('$.ask.text')} || ' ' || ${CLARIFICATIONS} || ' ' || ${text('$.premise')} || ' ' || ${text('$.context')} || ' ' || ${text('$.brief')} || ' ' || ${text('$.howToTest')} || ' ' || ${text('$.progress.now')} || ' ' || ${text('$.progress.doneSoFar')} || ' ' || ${text('$.progress.next')}`,
  notes: `coalesce((SELECT group_concat(text, ' ') FROM (SELECT text FROM card_events WHERE card_id = r.id AND kind = 'note' ORDER BY seq DESC LIMIT ${String(NOTES)})), '')`,
} as const;

/**
 * What the job reads of the tasks it is about to index: every text UNMASKED (it is masked in the job, before it is written). `withText`
 * false answers the same row with the four texts empty, for a task whose texts are then read in slices.
 */
export const taskRawRows = (count: number, withText: boolean): string =>
  `SELECT r.id AS id, ${withText ? TASK_TEXTS.title : "''"} AS title, ${withText ? TASK_TEXTS.summary : "''"} AS summary,
       ${withText ? TASK_TEXTS.body : "''"} AS body, ${withText ? TASK_TEXTS.notes : "''"} AS notes,
       r.project AS project, r.topic AS topic,
       CASE WHEN r.dropped = 0 AND (r.category IS NULL OR r.category <> 'closed') THEN 1 ELSE 0 END AS open, r.updated_at AS updated,
       CASE WHEN r.archived_at IS NULL AND ${INDEXABLE} THEN 1 ELSE 0 END AS indexable
  FROM tasks r WHERE r.id IN (${Array.from({ length: count }, () => '?').join(', ')}) LIMIT ${String(count)}`;

/** One task as the job reads it, unmasked. */
export interface TaskRaw {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly notes: string;
  readonly project: string;
  readonly topic: string | null;
  readonly open: 0 | 1;
  readonly updated: string;
  readonly indexable: 0 | 1;
}

/** One task's masked text, as it goes into the index. */
export interface TaskMasked {
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly notes: string;
}

/** A statement and its values. */
export interface IndexStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/**
 * The statements that put one task's MASKED text into the index and clear its mark, in ONE transaction with the rest of the batch. Each is
 * guarded on the mark still being the version the job read (`ver`): a task that changed meanwhile keeps its newer mark and is done
 * again, and a task that was deleted meanwhile (its mark went with it) is not written at all.
 */
export const taskIndexStatements = (
  raw: TaskRaw,
  ver: number,
  masked: TaskMasked | undefined,
): readonly IndexStatement[] => {
  const guard = 'EXISTS (SELECT 1 FROM tasks_fts_dirty WHERE task_id = ? AND ver = ?)';
  const mine = [raw.id, ver];
  return [
    { sql: `INSERT OR IGNORE INTO tasks_fts_ids (task_id) SELECT ? WHERE ${guard}`, params: [raw.id, ...mine] },
    { sql: `DELETE FROM tasks_fts WHERE rowid = ${NUMBER_OF('?')} AND ${guard}`, params: [raw.id, ...mine] },
    ...(masked === undefined
      ? []
      : [
          {
            sql: `INSERT INTO tasks_fts (rowid, ident, title, summary, body, notes, task_id, project, topic, open, updated)
  SELECT ${NUMBER_OF('?')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
            params: [
              raw.id,
              raw.id,
              masked.title,
              masked.summary,
              masked.body,
              masked.notes,
              raw.id,
              raw.project,
              raw.topic,
              raw.open,
              raw.updated,
              ...mine,
            ],
          },
        ]),
    { sql: 'DELETE FROM tasks_fts_dirty WHERE task_id = ? AND ver = ?', params: mine },
  ];
};

/**
 * One chunk of a reseed: marks the tasks whose ids lie in `lo..hi` and that could be indexed as behind the index AND stale (their text was
 * never masked under the values now known). Reads ids and writes marks: never a body. The job takes the chunks one batch of ids at a time
 * (`RESEED_PAGE`), never every task in one write.
 */
export const reseedChunk = (lo: string, hi: string): readonly IndexStatement[] => [
  {
    sql: `INSERT INTO tasks_fts_dirty (task_id, ver, stale) SELECT r.id, 1, 1 FROM tasks r WHERE r.archived_at IS NULL AND r.id BETWEEN ? AND ?
  ON CONFLICT (task_id) DO UPDATE SET ver = ver + 1, stale = 1`,
    params: [lo, hi],
  },
  // A task that is no longer indexable (archived since) and still has a row is cleaned by the job like any other mark.
  {
    sql: `INSERT INTO tasks_fts_dirty (task_id, ver, stale) SELECT t.task_id, 1, 1 FROM tasks_fts_ids t
  WHERE t.task_id BETWEEN ? AND ? AND EXISTS (SELECT 1 FROM tasks r WHERE r.id = t.task_id AND r.archived_at IS NOT NULL)
  ON CONFLICT (task_id) DO UPDATE SET ver = ver + 1, stale = 1`,
    params: [lo, hi],
  },
];

/**
 * Records the set of values the index is held under. It is written LAST, once every chunk of the reseed is in: until then the stored
 * version is the old one, so a search says `building` and a crash starts the reseed again from the first task.
 */
export const versionStatement = (version: string): IndexStatement => ({
  sql: `INSERT OR REPLACE INTO tasks_fts_state (name, value) VALUES ('${TASK_INDEX_VERSION}', ?)`,
  params: [version],
});

export const TASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE tasks_fts USING fts5(
     ident, title, summary, body, notes, task_id UNINDEXED, project UNINDEXED, topic UNINDEXED, open UNINDEXED, updated UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  // The number each indexed task id is kept under: a real rowid, never a cast of the id.
  'CREATE TABLE tasks_fts_ids (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL UNIQUE)',
  'CREATE TABLE tasks_fts_state (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
  // The tasks whose index row is behind: an id and a version, never text.
  'CREATE TABLE tasks_fts_dirty (task_id TEXT PRIMARY KEY, ver INTEGER NOT NULL, stale INTEGER NOT NULL) WITHOUT ROWID',
  'CREATE INDEX tasks_fts_dirty_stale ON tasks_fts_dirty (task_id) WHERE stale = 1',
  // The ordinary writes, in id order: the second half of the job's page (`dirtyPage`) is an ordered walk of this index, never of the table.
  'CREATE INDEX tasks_fts_dirty_fresh ON tasks_fts_dirty (task_id) WHERE stale = 0',
  `CREATE TRIGGER tasks_fts_in AFTER INSERT ON tasks BEGIN ${MARK('new.id')}; END`,
  `CREATE TRIGGER tasks_fts_up AFTER UPDATE OF title, summary, body, topic, dropped, category, archived_at, project, updated_at ON tasks
     BEGIN ${MARK('new.id')}; END`,
  `CREATE TRIGGER tasks_fts_out AFTER DELETE ON tasks
     BEGIN DELETE FROM tasks_fts WHERE rowid = ${NUMBER_OF('old.id')}; DELETE FROM tasks_fts_ids WHERE task_id = old.id; DELETE FROM tasks_fts_dirty WHERE task_id = old.id; END`,
  // A note appended to a task changes its newest notes.
  `CREATE TRIGGER tasks_fts_note AFTER INSERT ON card_events WHEN new.kind = 'note' BEGIN ${MARK('new.card_id')}; END`,
];
