import { Database, constants } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import type { RowsHandle, RowsServerDeps } from '../lib/tail-rows/serve.ts';

/** How long a statement waits for a writer's lock: short, because the next look tries again and OpenCode must never wait on us. */
const BUSY_MS = 100;

/**
 * Opens a database READ-ONLY and never writes to it: `readonly`, `query_only`, a short busy timeout, and no journal or checkpoint
 * pragma. A read-only open of a WAL database leaves an empty `-wal` and a `-shm` beside it, as SQLite does for any reader; the
 * owner removes them when it next runs (measured, `FT-19-opencode-db.md`). `immutable` is never used: the owner may start at any
 * moment, and an immutable read of a file that changes gives wrong rows without an error.
 */
function open(file: string): RowsHandle {
  // `NOFOLLOW`: a link planted at the end of the path is refused by SQLite itself, not followed.
  const db = new Database(file, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_NOFOLLOW);
  try {
    db.exec('PRAGMA query_only = ON');
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    const version = db.query('PRAGMA data_version');
    return {
      reader: {
        all: (sql, params) => db.query(sql).all(...(params as never[])) as Record<string, unknown>[],
        exec: sql => db.exec(sql),
      },
      dataVersion: () => (version.get() as { data_version: number }).data_version,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** The device and inode of what the name is, a link not followed: the same spelling the Tail host's fence proves. */
function identityOf(file: string): string | undefined {
  try {
    const info = lstatSync(file, { bigint: true });
    return `${info.dev}:${info.ino}`;
  } catch {
    return undefined;
  }
}

export const sqliteRows: RowsServerDeps = { open, identityOf };
