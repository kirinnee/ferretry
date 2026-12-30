/**
 * THE DUMP: every table of a store's sqlite file, whole text, in a stable order.
 *
 * The tables come from the file's own list (`sqlite_master`), never from a list typed here, so a table a later change adds
 * is in the dump by itself. The file is opened a second time, read only, straight from disk: the kernel's own reads are
 * capped at 1 MiB an answer, and a dump must hold a 400,000-character text whole.
 *
 * A table that cannot be read stops the dump with its name and the reason, unless it is derived (then it stays in the dump, marked `unreadable`).
 *
 * A virtual table (the full-text index) and its shadow tables are marked `derived`: they are in the dump, but they hold only
 * copies of words kept elsewhere, so the owner-words check never counts them (a stale copy could hide a lost word).
 */
import { Database } from 'bun:sqlite';

/** One stored value. A blob is written as `blob:<bytes>:<base64>`, so a dump compares and prints as plain data. */
export type Cell = string | number | null;

export interface TableDump {
  /** A virtual table or one of its shadow tables: a copy of words kept elsewhere. */
  readonly derived: boolean;
  /** The columns, in the order the table declares them. */
  readonly columns: readonly string[];
  /** The primary key columns; empty when the table has none (a row is then named by its `rowid`). */
  readonly key: readonly string[];
  /** Set when the table could not be read: the reason. Its rows are then empty and that is said. */
  readonly unreadable?: string;
  /** The rows by their key, in key order. */
  readonly rows: Readonly<Record<string, Readonly<Record<string, Cell>>>>;
}

/** One store: its tables by name, in name order. */
export type StoreDump = Readonly<Record<string, TableDump>>;

/** Every store of the world by its name (`asks`, `board`). */
export type Dump = Readonly<Record<string, StoreDump>>;

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const cellOf = (value: unknown): Cell => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Uint8Array) return `blob:${String(value.byteLength)}:${Buffer.from(value).toString('base64')}`;
  return JSON.stringify(value);
};

/** Every table of the sqlite file at `path`, whole. */
export function dumpDatabase(path: string): StoreDump {
  const db = new Database(path, { readonly: true });
  try {
    return dumpFrom(db);
  } finally {
    db.close();
  }
}

/** Every table of an open database, whole (the connection stays the caller's: a row can hand in one that fails on a table). */
export function dumpFrom(db: Pick<Database, 'query'>): StoreDump {
  const master = db
    .query<{ name: string; sql: string | null }, []>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all();
  const virtual = master.filter(table => /^\s*CREATE\s+VIRTUAL/iu.test(table.sql ?? '')).map(table => table.name);
  const tables: Record<string, TableDump> = {};
  for (const { name } of [...master].sort((left, right) => byText(left.name, right.name))) {
    const derived = virtual.some(parent => name === parent || name.startsWith(`${parent}_`));
    try {
      const info = db
        .query<{ name: string; pk: number }, [string]>('SELECT name, pk FROM pragma_table_info(?)')
        .all(name);
      const columns = info.map(column => column.name);
      const key = info
        .filter(column => column.pk > 0)
        .sort((left, right) => left.pk - right.pk)
        .map(column => column.name);
      let rows: Record<string, unknown>[];
      let withRowid = true;
      try {
        rows = db.query<Record<string, unknown>, []>(`SELECT rowid AS "__rowid", * FROM ${quoted(name)}`).all();
      } catch {
        withRowid = false;
        rows = db.query<Record<string, unknown>, []>(`SELECT * FROM ${quoted(name)}`).all();
      }
      const named: [string, Record<string, Cell>][] = rows.map((row, index) => {
        const cells: Record<string, Cell> = {};
        for (const column of columns) cells[column] = cellOf(row[column]);
        const at =
          key.length > 0
            ? key.map(column => String(cells[column])).join('|')
            : withRowid
              ? `rowid:${String(row.__rowid)}`
              : `row:${String(index)}`;
        return [at, cells];
      });
      tables[name] = {
        derived,
        columns,
        key,
        rows: Object.fromEntries(named.sort((left, right) => byText(left[0], right[0]))),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // A table that holds words and cannot be read would make a proof green because it saw nothing, before and after alike: it stops the dump.
      if (!derived) throw new Error(`the table ${name} could not be read: ${reason}`);
      tables[name] = {
        derived,
        columns: [],
        key: [],
        unreadable: reason,
        rows: {},
      };
    }
  }
  return tables;
}
