/**
 * Writes v4's board into v5's `state/board/board.sqlite`. The product owns the file's shape: its schema list, the kernel's
 * own schema installer (standard tables, schema hash), the row builders of the Board store and the statements that
 * insert them are all IMPORTED, never copied, so a later table or column change in Board moves this tool with it and
 * the converter's typecheck says so. Board keeps no reader for v4's card files: this is the only way v4 cards arrive.
 */
import type { SqliteHandle } from '../../../../packages/core/kernel/contract/index.ts';
import { installSchema } from '../../../../packages/core/kernel/worker-db/ops.ts';
import { BoardDbFile } from '../../../../packages/plugins/board/contract/board-db.ts';
import { BOARD_DB_SCHEMA } from '../../../../packages/plugins/board/daemon/adapters/store/board-db-schema.ts';
import {
  INSERT_COUNTER_SQL,
  INSERT_EVENT_SQL,
  FOCUS_COLUMNS,
  INSERT_LINK_SQL,
  INSERT_TASK_SQL,
} from '../../../../packages/plugins/board/daemon/adapters/store/board-db-sql.ts';
import {
  cardParams,
  cardRow,
  eventParams,
  linkRows,
  type Locality,
} from '../../../../packages/plugins/board/daemon/adapters/store/card-rows.ts';
import { Database } from 'bun:sqlite';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { LaneCategory, Task } from '@ferretry/plugin-board/contract';
import type { FocusEntry } from './board.ts';

/** A card with the category of the lane it sits in (`undefined`: its board has no lane set). */
export interface BoardDbCard {
  readonly task: Task;
  readonly category: LaneCategory | undefined;
}

/**
 * Creates the file at `path` (which must not exist), installs Board's schema in it and stores every card, its events,
 * its links and the id counters (`next`: the next number per id letter; a letter at 1 has no row, as in a fresh board).
 * One transaction: a failure leaves no half-filled file for the caller to find (the caller removes the scratch).
 */
export async function writeBoardDb(
  path: string,
  cards: readonly BoardDbCard[],
  local: Locality,
  next: Readonly<Record<string, number>>,
  focus: readonly FocusEntry[],
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const database = new Database(path, { create: true, strict: false });
  try {
    // What the kernel's own opener stamps, so the daemon reads this file as the format it expects.
    database.exec(`PRAGMA user_version = ${BoardDbFile.format}`);
    database.exec('PRAGMA journal_mode = WAL');
    const handle: SqliteHandle = {
      query: <Row>(sql: string, params: readonly unknown[] = []) =>
        database.query(sql).all(...(params as never[])) as Row[],
      run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
      transaction: fn => database.transaction(fn)(),
      close: () => database.close(),
    };
    installSchema(handle, BOARD_DB_SCHEMA, 'board.sqlite');
    handle.transaction(() => {
      for (const { task, category } of cards) {
        handle.run(INSERT_TASK_SQL, [...cardParams(cardRow(task, category, local))]);
        for (const event of task.history) handle.run(INSERT_EVENT_SQL, [...eventParams(task.id, event)]);
        for (const row of linkRows(task, local)) handle.run(INSERT_LINK_SQL, [...row]);
      }
      // A ferret's task and anchor are stored as the JSON of the reference, as Board's focus store writes them.
      for (const row of focus)
        handle.run(`INSERT INTO focus_rows (${FOCUS_COLUMNS}) VALUES (?, ?, ?, ?, ?)`, [
          row.ferret,
          row.card === null ? null : JSON.stringify(row.card),
          row.anchor === null ? null : JSON.stringify(row.anchor),
          row.skip?.reason ?? null,
          row.skip?.at ?? null,
        ]);
      for (const [prefix, value] of Object.entries(next))
        if (value > 1) handle.run(INSERT_COUNTER_SQL, [prefix, value]);
    });
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    database.close();
  }
}
