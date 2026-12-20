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

const IDENTIFIER = /^[a-z][a-z0-9_]{0,63}$/u;

/** The first identifier of the descriptor that is not a plain word, or `undefined`. A descriptor is checked before any SQL is built. */
export function badIdentifier(descriptor: RowsDescriptor): string | undefined {
  const names = [
    descriptor.session.table,
    descriptor.session.key,
    ...descriptor.session.columns,
    ...[descriptor.messages, descriptor.parts].flatMap(timed => [
      timed.table,
      timed.session,
      timed.time,
      timed.parent,
      ...timed.key,
      ...timed.columns,
    ]),
  ];
  return names.find(name => !IDENTIFIER.test(name));
}
