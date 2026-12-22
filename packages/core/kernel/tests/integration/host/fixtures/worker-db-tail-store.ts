/** One store whose plugin ships its schema twice: before, and with CREATE INDEX statements appended (CORE-78). */
import { defineState } from '../../../../contract/index.ts';

export const TailStore = defineState({ name: 'wdbt', path: 'wdbt.sqlite', store: 'sqlite', format: 1 });

export const TAIL_BASE: readonly string[] = ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'];
/** ~2.5 ms a row: over the 500 rows the tests use the build takes over a second, long enough to see the open return while it runs. */
export const SLOW_INDEX =
  "CREATE INDEX cards_slow ON cards (length(replace(hex(zeroblob(200000 + id % 2)), '0', 'a')))";
export const TAIL_SCHEMA: readonly string[] = [...TAIL_BASE, SLOW_INDEX, 'CREATE INDEX cards_title ON cards (title)'];
export const BAD_SCHEMA: readonly string[] = [...TAIL_BASE, 'CREATE INDEX cards_bad ON cards (no_such_column)'];

/** Format 2 of the same store: a format step whose `add` is a column, then an appended index, with a backfill (the pattern the docs recommend). */
export const STEP_BACKFILL =
  'UPDATE cards SET done = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid';
export const TailStepStore = defineState({
  name: 'wdbt',
  path: 'wdbt.sqlite',
  store: 'sqlite',
  format: 2,
  upgrade: {
    from: 1,
    add: ['ALTER TABLE cards ADD COLUMN done INTEGER', 'CREATE INDEX cards_title ON cards (title)'],
    backfill: { sql: STEP_BACKFILL, batch: 500 },
  },
});
