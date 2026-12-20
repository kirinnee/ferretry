import type { SqliteHandle } from '@ferretry/kernel/contract';

/** The analytics derivation is independent of the kernel-owned PRAGMA user_version container format. */
export const ANALYTICS_VERSION_TABLE = 'analytics_metadata';

export function readAnalyticsIndexVersion(database: SqliteHandle): number {
  const metadata = database.query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    [ANALYTICS_VERSION_TABLE],
  );
  if (metadata.length > 0)
    return (
      database.query<{ schema_version: number }>(
        'SELECT schema_version FROM analytics_metadata WHERE id = 1 LIMIT 1',
      )[0]?.schema_version ?? 0
    );
  // Before the versions were separated, the adapter wrote its derivation into the kernel's field.
  return database.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0;
}

export function writeAnalyticsIndexVersion(database: SqliteHandle, version: number): void {
  database.run(`CREATE TABLE IF NOT EXISTS analytics_metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1), schema_version INTEGER NOT NULL
  )`);
  database.run(
    `INSERT INTO analytics_metadata (id, schema_version) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET schema_version = excluded.schema_version`,
    [version],
  );
}
