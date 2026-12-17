/**
 * The agenda's full-text index (Work wiring E22), as schema statements APPENDED to `ASKS_SCHEMA` (CORE-9a runs only the new
 * tail; the backfill is the tail's last statement). Never edit or reorder a statement once released: append.
 *
 * `asks_fts` is a standalone FTS5 table whose rowid IS the ask's id, so a write finds its row by rowid. It holds each ask for
 * TWO AUDIENCES, both written at index time and so both found by the index alone:
 *
 * - the OWNER's text (`ident`, `title`, `body`, `tabs`): the ask whole (its title, why, recommendation, how-to-resolve,
 *   context, and the first eight tabs, each cut short). The owner and a device search these columns.
 * - the FERRET's projection of a Warden ask (`notice`): the three fixed sentences a ferret reads in place of the ask
 *   (`FERRET_NOTICE_SENTENCES`, the very words `projectedRow` serves), plus `ident` (an id is not a secret). A ferret never
 *   searches `title`, `body` or `tabs` of a Warden ask, so what it finds is exactly what a read gives it.
 *
 * `board` (the ferret that raised the ask), `about` (the ferret it is about, if it names one) and `target` (the ferret a notice is
 * read on: `about`, else `board`) are unindexed copies, so a ferret's board filter is one lookup of the index row and never a
 * join to `asks`.
 *
 * `audience` says which asks a ferret reads as a notice, from the row alone: `1` the Warden raised it (certain), `2` a ferret
 * raised it, which is a notice only when that ferret was started by the Warden (Ferrets says so at search time, never SQLite),
 * `0` neither. `notice` is empty for `0`. `open` and `updated` are unindexed filters. Every column is cut, so one huge ask cannot
 * make the index, or one candidate read, huge. Triggers keep the row current inside the write that changes an ask or a tab.
 */
import { FERRET_NOTICE_SENTENCES } from '../../../contract/ferret-notice.ts';

const BODY_CLIP = 6000;
const TAB_CLIP = 2000;
const TABS_CLIP = 8000;
const TABS = 8;

/** The fixed sentences as one SQL string literal. */
const NOTICE = `'${Object.values(FERRET_NOTICE_SENTENCES).join(' ').replaceAll("'", "''")}'`;
/** Which asks a ferret may read as a notice (see the module comment). */
const AUDIENCE = `CASE WHEN a.raiser = 'warden' THEN 1 WHEN a.raised_by = 'agent' AND a.from_ferret IS NOT NULL THEN 2 ELSE 0 END`;

const SELECT_ROW = `SELECT a.id, 'A' || a.id, a.title,
       substr(a.why || ' ' || coalesce(a.recommendation, '') || ' ' || coalesce(a.how_to_resolve, '') || ' ' || coalesce(a.context, ''), 1, ${BODY_CLIP}),
       substr(coalesce((SELECT group_concat(tab || ' ' || substr(body, 1, ${TAB_CLIP}), ' ') FROM (SELECT tab, body FROM ask_tabs WHERE ask_id = a.id ORDER BY ord LIMIT ${TABS})), ''), 1, ${TABS_CLIP}),
       CASE WHEN ${AUDIENCE} = 0 THEN '' ELSE ${NOTICE} END,
       CASE WHEN a.state = 'open' THEN 1 ELSE 0 END, coalesce(a.closed_at, a.raised_at), ${AUDIENCE},
       a.from_ferret, CASE WHEN a.about_kind = 'ferret' THEN a.about_ref END,
       CASE WHEN a.about_kind = 'ferret' AND a.about_ref IS NOT NULL THEN a.about_ref ELSE a.from_ferret END
  FROM asks a`;
const COLUMNS = 'rowid, ident, title, body, tabs, notice, open, updated, audience, board, about, target';
const INSERT_ROW = (id: string): string => `INSERT INTO asks_fts (${COLUMNS}) ${SELECT_ROW} WHERE a.id = ${id}`;
const REINDEX = (id: string): string => `DELETE FROM asks_fts WHERE rowid = ${id}; ${INSERT_ROW(id)}`;

/**
 * The whole index again, from `asks` and `ask_tabs`: idempotent (run twice, the index is the same), so it is both the backfill of a
 * file that already holds asks and the repair of an index a person suspects.
 */
export const ASK_INDEX_REBUILD: readonly string[] = [
  'DELETE FROM asks_fts',
  `INSERT INTO asks_fts (${COLUMNS}) ${SELECT_ROW}`,
];

export const ASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE asks_fts USING fts5(
     ident, title, body, tabs, notice, open UNINDEXED, updated UNINDEXED, audience UNINDEXED,
     board UNINDEXED, about UNINDEXED, target UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  ...ASK_INDEX_REBUILD,
  `CREATE TRIGGER asks_fts_in AFTER INSERT ON asks BEGIN ${INSERT_ROW('new.id')}; END`,
  `CREATE TRIGGER asks_fts_up AFTER UPDATE OF title, why, recommendation, how_to_resolve, context, state, closed_at, raiser, raised_by, from_ferret, about_kind, about_ref ON asks
     BEGIN ${REINDEX('new.id')}; END`,
  `CREATE TRIGGER asks_fts_out AFTER DELETE ON asks BEGIN DELETE FROM asks_fts WHERE rowid = old.id; END`,
  `CREATE TRIGGER asks_fts_tab_in AFTER INSERT ON ask_tabs BEGIN ${REINDEX('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_tab_up AFTER UPDATE ON ask_tabs BEGIN ${REINDEX('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_tab_out AFTER DELETE ON ask_tabs BEGIN ${REINDEX('old.ask_id')}; END`,
];
