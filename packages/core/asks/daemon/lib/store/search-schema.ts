/**
 * The agenda's full-text index (Work wiring E22), as schema statements APPENDED to `ASKS_SCHEMA` (CORE-9a runs only the new
 * tail; the backfill is one statement of it). Never edit or reorder a statement here: append.
 *
 * `asks_fts` is a standalone FTS5 table whose rowid IS the ask's id, so a write finds its row by rowid. It indexes the ask's id,
 * title, body (why, recommendation, how to resolve, context) and tabs (the first eight, each cut short); `open` and `updated`
 * are unindexed filters. Every column is cut, so one huge ask cannot make the index, or one candidate read, huge. Triggers keep
 * the row current inside the write that changes an ask or one of its tabs.
 */
const BODY_CLIP = 6000;
const TAB_CLIP = 2000;
const TABS_CLIP = 8000;
const TABS = 8;

const SELECT_ROW = `SELECT a.id, 'A' || a.id, a.title,
       substr(a.why || ' ' || coalesce(a.recommendation, '') || ' ' || coalesce(a.how_to_resolve, '') || ' ' || coalesce(a.context, ''), 1, ${BODY_CLIP}),
       substr(coalesce((SELECT group_concat(tab || ' ' || substr(body, 1, ${TAB_CLIP}), ' ') FROM (SELECT tab, body FROM ask_tabs WHERE ask_id = a.id ORDER BY ord LIMIT ${TABS})), ''), 1, ${TABS_CLIP}),
       CASE WHEN a.state = 'open' THEN 1 ELSE 0 END, coalesce(a.closed_at, a.raised_at)
  FROM asks a`;
const COLUMNS = 'rowid, ident, title, body, tabs, open, updated';
const INSERT_ROW = (id: string): string => `INSERT INTO asks_fts (${COLUMNS}) ${SELECT_ROW} WHERE a.id = ${id}`;
const REINDEX = (id: string): string => `DELETE FROM asks_fts WHERE rowid = ${id}; ${INSERT_ROW(id)}`;

export const ASK_SEARCH_SCHEMA: readonly string[] = [
  `CREATE VIRTUAL TABLE asks_fts USING fts5(
     ident, title, body, tabs, open UNINDEXED, updated UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  `INSERT INTO asks_fts (${COLUMNS}) ${SELECT_ROW}`,
  `CREATE TRIGGER asks_fts_in AFTER INSERT ON asks BEGIN ${INSERT_ROW('new.id')}; END`,
  `CREATE TRIGGER asks_fts_up AFTER UPDATE OF title, why, recommendation, how_to_resolve, context, state, closed_at ON asks
     BEGIN ${REINDEX('new.id')}; END`,
  `CREATE TRIGGER asks_fts_out AFTER DELETE ON asks BEGIN DELETE FROM asks_fts WHERE rowid = old.id; END`,
  `CREATE TRIGGER asks_fts_tab_in AFTER INSERT ON ask_tabs BEGIN ${REINDEX('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_tab_up AFTER UPDATE ON ask_tabs BEGIN ${REINDEX('new.ask_id')}; END`,
  `CREATE TRIGGER asks_fts_tab_out AFTER DELETE ON ask_tabs BEGIN ${REINDEX('old.ask_id')}; END`,
];
