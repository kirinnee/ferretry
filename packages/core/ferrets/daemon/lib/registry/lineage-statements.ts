import type { FerretId } from '../../../contract/index.ts';
import type { LineageRow } from './lineage-index.ts';

/** The columns of a `lineage` row, in the order a write binds them. */
export const COLUMNS = 'id, parent, mode, state, created_at, ended_at, archived';

export type LineageChange = { readonly row: LineageRow } | { readonly remove: FerretId };

/** One statement of a lineage write. */
interface LineageStatement {
  readonly sql: string;
  readonly params: readonly (string | number | null)[];
}

/**
 * The statements that make `changes` durable. A row and what its archive kept are ONE transaction: never an archived flag
 * without its record, and a revive, a purge or a removal takes the record in the same breath. Exported so the v4 migration
 * writes an archived ferret with the very statements the daemon does (imported, never copied).
 */
export function lineageStatements(changes: readonly LineageChange[]): LineageStatement[] {
  return changes.flatMap(change => {
    if ('remove' in change)
      return [
        { sql: 'DELETE FROM archive_info WHERE id = ?', params: [change.remove] },
        { sql: 'DELETE FROM lineage WHERE id = ?', params: [change.remove] },
      ];
    const { row } = change;
    const upsert = {
      sql: `INSERT OR REPLACE INTO lineage (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        row.id,
        row.parent ?? null,
        row.mode ?? null,
        row.state,
        row.createdAtMs,
        row.endedAtMs ?? null,
        row.purge === 'done' ? 3 : row.purge === 'started' ? 2 : row.archived ? 1 : 0,
      ],
    };
    const kept = row.purge === undefined && row.archived ? row.archive : undefined;
    return [
      upsert,
      kept === undefined
        ? { sql: 'DELETE FROM archive_info WHERE id = ?', params: [row.id] }
        : {
            sql: `INSERT OR REPLACE INTO archive_info
              (id, archived_at, name, config_created_at, config_updated_at, last_sequence, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
            params: [
              row.id,
              kept.archivedAtMs,
              kept.name ?? null,
              kept.configTimes?.createdAt ?? null,
              kept.configTimes?.updatedAt ?? null,
              kept.lastSequence,
              kept.updatedAt ?? null,
            ],
          },
    ];
  });
}
