import type { FerretId } from '../../../contract/index.ts';
import { LineageIndex, type LineageRow } from '../../../daemon/lib/registry/lineage-index.ts';
import type { LineageCursor } from '../../../daemon/lib/registry/lineage-store.ts';

/** A lineage page as the store answers it when SQL fetched `rows` and every one decoded. */
export function lineagePage(rows: readonly LineageRow[]) {
  return {
    ok: true as const,
    value: { rows, fetched: rows.length, ...(rows.length === 0 ? {} : { last: rows[rows.length - 1]!.id as string }) },
  };
}

/** The lineage store whose `due` is the index's own order: the in-memory twin of the sql the worker runs. */
function memoryLineageStore(index: LineageIndex) {
  return {
    due: async (cutoffMs: number, limit: number, after?: LineageCursor) => {
      const rest = index
        .dueByEnd(cutoffMs, Number.POSITIVE_INFINITY)
        .filter(
          row =>
            after === undefined ||
            (row.endedAtMs ?? 0) > after.endedAtMs ||
            ((row.endedAtMs ?? 0) === after.endedAtMs && row.id > after.id),
        );
      return { ok: true as const, value: rest.slice(0, limit) };
    },
    dueDelete: async (cutoffMs: number, limit: number) => ({
      ok: true as const,
      value: index.dueForDelete(cutoffMs, limit),
    }),
  };
}

/** What the archive's `lineage` input and its `archived` callback are, over one in-memory index. */
export function memoryLineage(index: LineageIndex = new LineageIndex()) {
  const left: string[][] = [];
  return {
    index,
    left,
    lineage: { index, store: memoryLineageStore(index) },
    // What leaves memory after the session store committed the archive (through this same index).
    archived: async (ids: readonly string[]) => {
      left.push([...ids]);
      return ids;
    },
    /** An autonomous ferret that stopped `endedAtMs`, with its lead if it has one. */
    ended: (id: string, endedAtMs: number, parent?: string): LineageRow => {
      const row: LineageRow = {
        id: id as FerretId,
        ...(parent === undefined ? {} : { parent: parent as FerretId }),
        mode: 'auto',
        state: 'stopped',
        createdAtMs: 0,
        endedAtMs,
        archived: false,
      };
      index.set(row);
      return row;
    },
  };
}
