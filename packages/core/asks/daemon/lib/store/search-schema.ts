/**
 * The agenda's full-text index (Work wiring E22), as schema statements APPENDED to `ASKS_SCHEMA` (CORE-9a runs only the new
 * tail). Never edit or reorder a statement once released: append.
 *
 * **THE INDEX HOLDS MASKED TEXT ONLY.** SQL cannot call the vault, so no trigger writes text into the index. A trigger only MARKS an
 * ask as changed (`asks_fts_dirty`: its id and a version, no text), inside the very write that changed it or one of its tabs, and
 * the index JOB (`AskIndex`, JavaScript) reads the marked asks, has the vault mask the WHOLE text of every field, and writes only the
 * masked text into `asks_fts`. A secret never enters the index, so a search judges nothing at read time.
 *
 * - `asks_fts_dirty (ask_id, ver, stale)`: an ask whose index row is behind. `ver` rises on every change, so the job removes a mark only
 *   if the ask did not change since it read it. `stale = 1` says the row was masked under an OLDER set of values (or never indexed): a
 *   search says `building` until none is left. A mark with `stale = 0` is an ordinary write: the row keeps its last masked text for
 *   the moment until the job replaces it.
 * - `asks_fts_state` holds `saved-version`: the DURABLE identity of the saved values (the vault's secrets and the Accounts logins) that the index was last made under (a digest of the sealed entries of both; never of a value).
 * - `asks_fts` is a standalone FTS5 table whose rowid IS the ask's id, so a write finds its row by rowid. It holds each ask for
 *   TWO AUDIENCES, both written by the job and so both found by the index alone:
 *   - the OWNER's text (`ident`, `title`, `body`, `tabs`): the ask WHOLE, masked (its title, why, recommendation, how-to-resolve,
 *     context, and EVERY tab in full: the contract bounds them, at 200,000 characters of tabs and 64,000 of context, so nothing the
 *     owner wrote is out of reach of a word search). The owner and a device search these columns.
 *   - the FERRET's projection of a Warden ask (`notice`): the three fixed sentences a ferret reads in place of the ask
 *     (`FERRET_NOTICE_SENTENCES`, the very words `projectedRow` serves), plus `ident` (an id is not a secret). A ferret never
 *     searches `title`, `body` or `tabs` of a Warden ask, so what it finds is exactly what a read gives it.
 *
 * `board` (the ferret that raised the ask), `about` (the ferret it is about, if it names one) and `target` (the ferret a notice is
 * read on: `about`, else `board`) are unindexed copies, so a ferret's board filter is one lookup of the index row and never a
 * join to `asks`.
 *
 * `audience` says which asks a ferret reads as a notice, from the row alone: `1` the Warden raised it (certain), `2` a ferret
 * raised it, which is a notice only when that ferret was started by the Warden (Ferrets says so at search time, never SQLite),
 * `0` neither. `notice` is empty for `0`. `open` and `updated` are unindexed filters.
 */
import { FERRET_NOTICE_SENTENCES } from '../../../contract/ferret-notice.ts';

/** The fixed sentences as one SQL string literal. */
const NOTICE = `'${Object.values(FERRET_NOTICE_SENTENCES).join(' ').replaceAll("'", "''")}'`;
/** Which asks a ferret may read as a notice (see the module comment). */
const AUDIENCE = `CASE WHEN a.raiser = 'warden' THEN 1 WHEN a.raised_by = 'agent' AND a.from_ferret IS NOT NULL THEN 2 ELSE 0 END`;

/** The name of the row of `asks_fts_state` that holds the vault's saved-secrets version the index is held under. */
export const ASK_INDEX_VERSION = 'saved-version';
/** The most asks one batch takes (a bound on its statements; the bytes bound it further, see `indexBatchOf`). */
const ASK_INDEX_BATCH = 200;

/** Marks an ask as behind the index (an insert, or one more version of the mark that is there). Holds no text. */
const MARK = (id: string): string =>
  `INSERT INTO asks_fts_dirty (ask_id, ver, stale) VALUES (${id}, 1, 0) ON CONFLICT (ask_id) DO UPDATE SET ver = ver + 1`;

/**
 * What an agenda says in its document and nowhere else: where we are (added to the body), and its CURRENT round: what happens after the
 * reply, the choice's reason, its options' labels and details, and each form field's question, its short name and (pick one or many) every option's label and description. Only an `agenda` row reads it: an old item's object
 * row is a projection (tab names), never text. `#-1` is the last round, so a closed round's text leaves the index when the next is written.
 */
const AGENDA_WHERE = `coalesce((SELECT ' ' || json_extract(o.body_json, '$.whereWeAre') FROM ask_objects o WHERE o.ask_id = a.id AND a.kind = 'agenda'), '')`;
const AGENDA_ROUND = `coalesce((SELECT ' ' || coalesce(json_extract(o.body_json, '$.rounds[#-1].after'), '') || ' ' || coalesce(json_extract(o.body_json, '$.rounds[#-1].action.why'), '')
    || ' ' || coalesce((SELECT group_concat(json_extract(x.value, '$.label') || ' ' || coalesce(json_extract(x.value, '$.detail'), ''), ' ') FROM json_each(o.body_json, '$.rounds[#-1].action.options') x), '')
    || ' ' || coalesce((SELECT group_concat(coalesce(json_extract(x.value, '$.label'), '') || ' ' || coalesce(json_extract(x.value, '$.name'), '') || ' ' || coalesce((SELECT group_concat(coalesce(json_extract(p.value, '$.label'), '') || ' ' || coalesce(json_extract(p.value, '$.description'), ''), ' ') FROM json_each(x.value, '$.options') p), ''), ' ') FROM json_each(o.body_json, '$.rounds[#-1].action.fields') x), '')
  FROM ask_objects o WHERE o.ask_id = a.id AND a.kind = 'agenda'), '')`;
/** A topic's tabs live in its document (`ask_objects.body_json`), not in `ask_tabs`: each one's title and body are indexed with the rest. */
const TOPIC_TABS = `coalesce((SELECT ' ' || group_concat(json_extract(j.value, '$.title') || ' ' || json_extract(j.value, '$.body'), ' ') FROM ask_objects o, json_each(o.body_json, '$.tabs') j WHERE o.ask_id = a.id AND a.kind = 'topic'), '')`;

/** The SQL for each text an ask puts into the index (alias `a` is the `asks` row): what the job reads, and reads in slices when a row does not fit a page. */
export const ASK_TEXTS = {
  title: 'a.title',
  body: `a.why || ' ' || coalesce(a.recommendation, '') || ' ' || coalesce(a.how_to_resolve, '') || ' ' || coalesce(a.context, '') || ${AGENDA_WHERE}`,
  tabs: `coalesce((SELECT group_concat(tab || ' ' || body, ' ') FROM (SELECT tab, body FROM ask_tabs WHERE ask_id = a.id ORDER BY ord)), '') || ${TOPIC_TABS} || ${AGENDA_ROUND}`,
} as const;

/**
 * The next asks that are behind the index, with their marks' versions and their size in BYTES (`octet_length` is read from the row's
 * header, so a batch's weights cost no scan of the texts): stale ones first, then the ordinary writes, each in id order.
 *
 * **The page is picked BEFORE anything is weighed.** The inner query takes at most one batch of ids from each of the two partial indexes
 * (`WHERE stale = 1 ORDER BY ask_id LIMIT n`, then `stale = 0`: each an ordered walk of an index that stops at the limit, with no sort).
 * The two arms of a `UNION ALL` run in turn and the compound stops at `n` rows, so the second arm never starts when the first fills the
 * page. Only the outer query joins those `n` rows to `asks` and its tabs. A page costs one batch whatever the size of the dirty set (a
 * first start after an upgrade marks every ask: 600,000 of them); a page that weighed the whole table to sort it took 80 ms at that size
 * and stalled the worker for the length of the job.
 */
export const ASK_DIRTY_PAGE = `SELECT p.id AS id, p.ver AS ver,
  coalesce(octet_length(a.title) + octet_length(a.why) + coalesce(octet_length(a.recommendation), 0) + coalesce(octet_length(a.how_to_resolve), 0)
    + coalesce(octet_length(a.context), 0) + coalesce((SELECT sum(octet_length(t.body) + octet_length(t.tab)) FROM ask_tabs t WHERE t.ask_id = a.id), 0)
    + coalesce((SELECT octet_length(o.body_json) FROM ask_objects o WHERE o.ask_id = a.id), 0), 0) AS weight
  FROM (
    SELECT ask_id AS id, ver FROM (SELECT ask_id, ver FROM asks_fts_dirty WHERE stale = 1 ORDER BY ask_id LIMIT ${String(ASK_INDEX_BATCH)})
    UNION ALL
    SELECT ask_id, ver FROM (SELECT ask_id, ver FROM asks_fts_dirty WHERE stale = 0 ORDER BY ask_id LIMIT ${String(ASK_INDEX_BATCH)})
    LIMIT ${String(ASK_INDEX_BATCH)}
  ) p LEFT JOIN asks a ON a.id = p.id`;

/** The next ids after `after`, in id order, at most one batch: one chunk of a reseed, read as ids and never as texts. */
export const ASK_RESEED_PAGE = `SELECT id FROM asks WHERE id > ? ORDER BY id LIMIT ${String(ASK_INDEX_BATCH)}`;

/**
 * What the job reads of the asks it is about to index: every text UNMASKED (masked in the job before it is written), and the columns
 * that need no masking. `withText` false answers the row with the three texts empty, for an ask whose texts are then read in slices.
 */
export const askRawRows = (count: number, withText: boolean): string =>
  `SELECT a.id AS id, ${withText ? ASK_TEXTS.title : "''"} AS title, ${withText ? ASK_TEXTS.body : "''"} AS body, ${withText ? ASK_TEXTS.tabs : "''"} AS tabs,
       CASE WHEN ${AUDIENCE} = 0 THEN '' ELSE ${NOTICE} END AS notice,
       CASE WHEN a.state = 'open' THEN 1 ELSE 0 END AS open, coalesce(a.closed_at, a.raised_at) AS updated, ${AUDIENCE} AS audience,
       a.from_ferret AS board, CASE WHEN a.about_kind = 'ferret' THEN a.about_ref END AS about,
       CASE WHEN a.about_kind = 'ferret' AND a.about_ref IS NOT NULL THEN a.about_ref ELSE a.from_ferret END AS target
  FROM asks a WHERE a.id IN (${Array.from({ length: count }, () => '?').join(', ')}) LIMIT ${String(count)}`;

/** One ask as the job reads it, unmasked. */
export interface AskRaw {
  readonly id: number;
  readonly title: string;
  readonly body: string;
  readonly tabs: string;
  readonly notice: string;
  readonly open: 0 | 1;
  readonly updated: string;
  readonly audience: 0 | 1 | 2;
  readonly board: string | null;
  readonly about: string | null;
  readonly target: string | null;
}

/** One ask's masked text, as it goes into the index. */
export interface AskMasked {
  readonly title: string;
  readonly body: string;
  readonly tabs: string;
}

/** A statement and its values. */
export interface IndexStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/**
 * The statements that put one ask's MASKED text into the index and clear its mark, in ONE transaction with the rest of the batch. Each
 * is guarded on the mark still being the version the job read (`ver`): an ask that changed meanwhile keeps its newer mark and is done
 * again, and an ask that was deleted meanwhile (its mark went with it) is not written at all. `masked` undefined: the ask is gone.
 */
export const askIndexStatements = (
  id: number,
  ver: number,
  raw: AskRaw | undefined,
  masked: AskMasked | undefined,
): readonly IndexStatement[] => {
  const guard = 'EXISTS (SELECT 1 FROM asks_fts_dirty WHERE ask_id = ? AND ver = ?)';
  const mine = [id, ver];
  return [
    { sql: `DELETE FROM asks_fts WHERE rowid = ? AND ${guard}`, params: [id, ...mine] },
    ...(raw === undefined || masked === undefined
      ? []
      : [
          {
            sql: `INSERT INTO asks_fts (rowid, ident, title, body, tabs, notice, open, updated, audience, board, about, target)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
            params: [
              id,
              `A${String(id)}`,
              masked.title,
              masked.body,
              masked.tabs,
              raw.notice,
              raw.open,
              raw.updated,
              raw.audience,
              raw.board,
              raw.about,
              raw.target,
              ...mine,
            ],
          },
        ]),
    { sql: 'DELETE FROM asks_fts_dirty WHERE ask_id = ? AND ver = ?', params: mine },
  ];
};

/**
 * One chunk of a reseed: marks the asks whose ids lie in `lo..hi` as behind the index AND stale (their text was never masked under the
 * values now known). Reads ids and writes marks: never a text. The job takes the chunks one batch of ids at a time (`ASK_RESEED_PAGE`),
 * never every ask in one write: a reseed of 600,000 asks in one statement held the worker for 350-780 ms.
 */
export const askReseedChunk = (lo: number, hi: number): IndexStatement => ({
  sql: `INSERT INTO asks_fts_dirty (ask_id, ver, stale) SELECT a.id, 1, 1 FROM asks a WHERE a.id BETWEEN ? AND ?
  ON CONFLICT (ask_id) DO UPDATE SET ver = ver + 1, stale = 1`,
  params: [lo, hi],
});

/**
 * Records the set of values the index is held under. It is written LAST, once every chunk of the reseed is in: until then the stored
 * version is the old one, so a search says `building` and a crash starts the reseed again from the first ask.
 */
export const askVersionStatement = (version: string): IndexStatement => ({
  sql: `INSERT OR REPLACE INTO asks_fts_state (name, value) VALUES ('${ASK_INDEX_VERSION}', ?)`,
  params: [version],
});

export const ASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE asks_fts USING fts5(
     ident, title, body, tabs, notice, open UNINDEXED, updated UNINDEXED, audience UNINDEXED,
     board UNINDEXED, about UNINDEXED, target UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  'CREATE TABLE asks_fts_state (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
  // The asks whose index row is behind: an id and a version, never text.
  'CREATE TABLE asks_fts_dirty (ask_id INTEGER PRIMARY KEY, ver INTEGER NOT NULL, stale INTEGER NOT NULL)',
  'CREATE INDEX asks_fts_dirty_stale ON asks_fts_dirty (ask_id) WHERE stale = 1',
  // The ordinary writes, in id order: the second half of the job's page (`ASK_DIRTY_PAGE`) is an ordered walk of this index, never of the table.
  'CREATE INDEX asks_fts_dirty_fresh ON asks_fts_dirty (ask_id) WHERE stale = 0',
  `CREATE TRIGGER asks_fts_in AFTER INSERT ON asks BEGIN ${MARK('new.id')}; END`,
  `CREATE TRIGGER asks_fts_up AFTER UPDATE OF title, why, recommendation, how_to_resolve, context, state, closed_at, raiser, raised_by, from_ferret, about_kind, about_ref ON asks
     BEGIN ${MARK('new.id')}; END`,
  'CREATE TRIGGER asks_fts_out AFTER DELETE ON asks BEGIN DELETE FROM asks_fts WHERE rowid = old.id; DELETE FROM asks_fts_dirty WHERE ask_id = old.id; END',
  `CREATE TRIGGER asks_fts_tab_in AFTER INSERT ON ask_tabs BEGIN ${MARK('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_tab_up AFTER UPDATE ON ask_tabs BEGIN ${MARK('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_tab_out AFTER DELETE ON ask_tabs BEGIN ${MARK('old.ask_id')}; END`,
];

/**
 * Work wiring E22b (appended AFTER the topic and agenda objects, so it is a tail of CREATE statements only): a write of an object's
 * document marks its ask, exactly as a write of an `ask_tabs` row does. A topic's tabs and an agenda's rounds live only in
 * `ask_objects.body_json`, so without this a rewrite of them left the index on the old text until some other write touched the ask.
 * Only `body_json` marks: the `answering` and `verify_pending` columns change no text.
 */
export const ASK_OBJECT_SEARCH_SCHEMA: readonly string[] = [
  `CREATE TRIGGER asks_fts_obj_in AFTER INSERT ON ask_objects BEGIN ${MARK('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_obj_up AFTER UPDATE OF body_json ON ask_objects BEGIN ${MARK('new.ask_id')}; END`,
];
