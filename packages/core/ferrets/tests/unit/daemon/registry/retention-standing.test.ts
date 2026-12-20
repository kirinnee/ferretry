import { expect, test } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import { LineageIndex, type LineageRow } from '../../../../daemon/lib/registry/lineage-index.ts';
import { retentionStanding } from '../../../../daemon/lib/registry/retention-standing.ts';

test('only committed lineage authorizes cache deletion; archived or unreadable disk records remain present', async () => {
  // Arrange: disk documents and the live registry are deliberately not inputs to this read.
  const lineage = new LineageIndex();
  let committed = false;
  const subject = retentionStanding({ lineage, committed: () => committed });
  const id = 'invented' as FerretId;
  const row: LineageRow = { id, state: 'stopped', createdAtMs: 0, archived: false };
  expect(await subject(id)).toBe('unavailable');

  // Act / Assert: the same missing row is gone only when its durable absence is known.
  committed = true;
  expect(await subject(id)).toBe('gone');
  for (const state of ['working', 'stopped'] as const) {
    lineage.set({ ...row, state });
    expect(await subject(id)).toBe('present');
  }
  lineage.set({ ...row, archived: true });
  expect(await subject(id)).toBe('present');
  for (const purge of ['started', 'done'] as const) {
    lineage.setPurge(id, purge);
    committed = false;
    expect(await subject(id)).toBe('unavailable');
    committed = true;
    expect(await subject(id)).toBe('gone');
  }
});
