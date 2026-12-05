import type { SqliteHandle } from '@ferretry/kernel/contract';

/** Rows of the search table not yet filled: the rowids after `next` up to `end`. */
interface SearchFill {
  readonly next: number;
  readonly end: number;
}

/** What the index holds of its search: whether the table exists here, and the fill still owed to it. */
export interface SearchTable {
  readonly available: boolean;
  readonly fill: SearchFill | undefined;
}

/**
 * Makes the trigram search over `conv.hay`, kept by two triggers (an UPDATE never changes `hay`; a write is a DELETE then an
 * INSERT, so the delete one fires). A table that is new beside rows already held (the cache is kept, not dropped) is FILLED in
 * slices by the index; until it has been, a search uses `instr` instead.
 *
 * The table, both triggers and the fill's start are ONE transaction: a stop between them cannot leave an empty table marked
 * complete. Where the build has no trigram tokenizer (or the table cannot be made at all) the search is left out, not the
 * index: the triggers are dropped so a write never reaches a table that is not there, the failure is warned once, and a search
 * uses `instr`.
 */
export function openSearchTable(db: SqliteHandle, warn?: (message: string) => void): SearchTable {
  const held = db.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name = 'conv_fts'")[0]?.n === 1;
  try {
    db.transaction(() => {
      db.run("CREATE VIRTUAL TABLE IF NOT EXISTS conv_fts USING fts5(hay, tokenize='trigram')");
      db.run(
        'CREATE TRIGGER IF NOT EXISTS conv_search_in AFTER INSERT ON conv BEGIN INSERT INTO conv_fts (rowid, hay) VALUES (new.rowid, new.hay); END',
      );
      db.run(
        'CREATE TRIGGER IF NOT EXISTS conv_search_out AFTER DELETE ON conv BEGIN DELETE FROM conv_fts WHERE rowid = old.rowid; END',
      );
      if (held) return;
      const end = db.query<{ n: number | null }>('SELECT max(rowid) AS n FROM conv')[0]?.n ?? null;
      if (end !== null)
        db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('fill_next', '0'), ('fill_end', ?)", [String(end)]);
    });
  } catch (cause) {
    db.run('DROP TRIGGER IF EXISTS conv_search_in');
    db.run('DROP TRIGGER IF EXISTS conv_search_out');
    warn?.(
      `conversation index: the search table could not be made, so a search reads every row instead (${cause instanceof Error ? cause.message : String(cause)})`,
    );
    return { available: false, fill: undefined };
  }
  const next = db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'fill_next'")[0]?.v;
  const end = db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'fill_end'")[0]?.v;
  return {
    available: true,
    fill: next === undefined || end === undefined ? undefined : { next: Number(next), end: Number(end) },
  };
}
