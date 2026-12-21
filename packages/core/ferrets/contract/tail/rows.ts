/**
 * WHAT A HARNESS THAT KEEPS ITS CONVERSATION IN A DATABASE TELLS THE TAIL HOST, as pure data: which tables and which named
 * columns may be read, by which session and in what time order. The host builds the few fixed SELECT shapes from it and runs them
 * read-only; it never runs SQL a plugin wrote, and it names no harness. Every identifier must be a plain lower-case word.
 *
 *   - `session`: ONE row, found by its primary key (`SELECT <columns> FROM <table> WHERE <key> = ?`): the turn and its totals.
 *   - `messages` and `parts`: rows of the session at or after a time (`time`), in `(time, key…)` order, read a page at a time with a
 *     keyset; `parts` carry the key of their message (`parent`) so the open messages' parts can be read by key.
 */
export interface RowsSession {
  readonly table: string;
  readonly key: string;
  readonly columns: readonly string[];
}

export interface RowsTimed {
  readonly table: string;
  /** The column that holds the session's id. */
  readonly session: string;
  /** The column the table is read in time order by. It moves when a row is rewritten. */
  readonly time: string;
  /** The columns that tell two rows apart, in order (a part is `message_id`, `ordinal`). */
  readonly key: readonly string[];
  readonly columns: readonly string[];
  /** The key column that names the MESSAGE a row belongs to (a message's own key; a part's `message_id`). */
  readonly parent: string;
}

export interface RowsDescriptor {
  readonly session: RowsSession;
  readonly messages: RowsTimed;
  readonly parts: RowsTimed;
}

/** One row as the worker read it: the table's role and the named columns, by name. */
export type RawRow = {
  readonly table: 'message' | 'part' | 'session';
  readonly columns: Readonly<Record<string, unknown>>;
};

/**
 * Set on a `tail` half whose harness keeps the conversation in a database: the descriptor (data), where to read from (`plan`, from
 * the translator's own cursor) and the events its translator takes from raw rows (`events`). The host runs the reads read-only
 * and names no harness. A ferret whose tail file also names a `session` is read by a rows tap instead of a file tap.
 */
export interface RowsHalf {
  readonly descriptor: RowsDescriptor;
  /** What the translator's own cursor asks the host to read by key: the messages it keeps open. Where the host's read of the tables goes on from is the host's own. */
  plan(cursor: string | undefined): { readonly openMessages: readonly string[] };
  events(rows: readonly RawRow[]): readonly unknown[];
}
