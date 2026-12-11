/**
 * Writes the ferrets v4 had ARCHIVED into v5's lineage index, `state/ferrets/lineage.sqlite` (CORE-20b: the index is the only
 * archive record; there is no `archive.json`). The product owns the file's shape: its schema list, the row builder and the
 * statements that store a row and what its archive kept are all IMPORTED, never copied, so a later column change in Ferrets
 * moves this tool with it and the converter's typecheck says so.
 *
 * Only archived ferrets get a row. Every other ferret gets its row from its own record when the daemon boots, as always. An
 * archived ferret's record is still written (`ferret.json`), but the boot never reads it: the row says it is archived.
 */
import { LineageFile, type FerretRecord } from '@ferretry/core-ferrets/contract';
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { SqliteHandle } from '../../../../packages/core/kernel/contract/index.ts';
import { installSchema } from '../../../../packages/core/kernel/worker-db/ops.ts';
import { lineageRowOf, type LineageMode } from '../../../../packages/core/ferrets/daemon/lib/registry/lineage-index.ts';
import { LINEAGE_SCHEMA } from '../../../../packages/core/ferrets/daemon/lib/registry/lineage-schema.ts';
import { lineageStatements } from '../../../../packages/core/ferrets/daemon/lib/registry/lineage-statements.ts';
import { json, type V4ArchivedSession } from '../v4/ferrets.ts';
import type { StepContext } from './index.ts';

const LINEAGE_PATH = join('state/ferrets', LineageFile.path);
const Mode = z.object({ mode: z.enum(['auto', 'interactive']).optional() });

/** How many archived ferrets were written (v4 entries naming no converted ferret are not). */
export async function writeLineage(
  ctx: StepContext,
  records: readonly FerretRecord[],
  archived: ReadonlyMap<string, V4ArchivedSession>,
): Promise<number> {
  const rows = [];
  for (const record of records) {
    const entry = archived.get(record.id);
    if (entry === undefined) continue;
    // A converted record carries no `mode`: v4 kept it in `config.json` (v5 files it under the start options).
    const config = await json(join(ctx.v4.sessions, record.id, 'config.json'), z.looseObject(Mode.shape));
    const mode: LineageMode | undefined = config?.mode;
    const archivedAtMs = Date.parse(entry.archivedAt);
    rows.push({
      row: {
        ...lineageRowOf(record, mode, true),
        archive: {
          archivedAtMs: Number.isNaN(archivedAtMs) ? 0 : archivedAtMs,
          ...(entry.name === undefined ? {} : { name: entry.name }),
          ...(entry.configCreatedAt === undefined || entry.configUpdatedAt === undefined
            ? {}
            : { configTimes: { createdAt: entry.configCreatedAt, updatedAt: entry.configUpdatedAt } }),
          lastSequence: entry.lastSequence,
          ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
        },
      },
    });
  }
  if (rows.length === 0) return 0;
  if (!ctx.dryRun) {
    await writeLineageDb(ctx.v5.resolve(LINEAGE_PATH), rows);
    return rows.length;
  }
  // A dry run fills a scratch file that is removed at once: the same rows are built and stored, the new home is untouched.
  const scratch = await mkdtemp(join(tmpdir(), 'fy-lineage-'));
  try {
    await writeLineageDb(join(scratch, 'lineage.sqlite'), rows);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return rows.length;
}

/** Creates the file at `path` (which must not exist), installs the lineage schema and stores `rows` in one transaction. */
async function writeLineageDb(path: string, rows: Parameters<typeof lineageStatements>[0]): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const database = new Database(path, { create: true, strict: false });
  try {
    // What the kernel's own opener stamps, so the daemon reads this file as the format it expects.
    database.exec(`PRAGMA user_version = ${LineageFile.format}`);
    database.exec('PRAGMA journal_mode = WAL');
    const handle: SqliteHandle = {
      query: <Row>(sql: string, params: readonly unknown[] = []) =>
        database.query(sql).all(...(params as never[])) as Row[],
      run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
      transaction: fn => database.transaction(fn)(),
      close: () => database.close(),
    };
    installSchema(handle, LINEAGE_SCHEMA, 'lineage.sqlite');
    handle.transaction(() => {
      for (const statement of lineageStatements(rows)) handle.run(statement.sql, [...statement.params]);
    });
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    database.close();
  }
}
