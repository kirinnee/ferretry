import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemClock } from '../../../../kernel/host/adapters/clock.ts';
import { bunWorkers } from '../../../../kernel/host/adapters/process.ts';
import { workersFor } from '../../../../kernel/host/permissions.ts';
import { createStatePort, createNodeHostFs } from '../../../../kernel/host/state/index.ts';
import { LineageFile, type FerretId } from '../../../contract/index.ts';
import { LineageIndex, type LineageRow } from '../../../daemon/lib/registry/lineage-index.ts';
import { lazyLineageStore, loadLineage } from '../../../daemon/lib/registry/lineage-store.ts';

test('a real worker-db restart keeps all 2,001 archived rows when a joined page exceeds the answer cap', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fy-lineage-page-'));
  const state = createStatePort({ home, pluginId: 'ferrets', fs: createNodeHostFs(), files: [LineageFile] });
  const workers = workersFor(bunWorkers(), () => (def, name) => state.sqliteGrant(def, name));
  const open = () =>
    lazyLineageStore({
      workers,
      clock: systemClock(),
      url: new URL('../../../daemon/workers/lineage.worker.ts', import.meta.url),
    });
  const rows: LineageRow[] = Array.from({ length: 2_001 }, () => ({
    id: randomUUID() as FerretId,
    mode: 'auto',
    state: 'stopped',
    createdAtMs: 1_000,
    endedAtMs: 2_000,
    archived: true,
    archive: {
      archivedAtMs: 3_000,
      lastSequence: 12,
      name: 'archived-helper',
      updatedAt: '2026-12-20T00:00:00.000Z',
      configTimes: { createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' },
    },
  }));
  let store = open();
  try {
    for (let at = 0; at < rows.length; at += 100)
      expect((await store.write(rows.slice(at, at + 100).map(row => ({ row })))).ok).toBe(true);
    await store.stop();
    store = open();
    const index = new LineageIndex();
    expect(await loadLineage(store, index)).toEqual({ ok: true, value: rows.length });
    expect(index.archivedCount()).toBe(rows.length);
    for (const row of rows) expect(index.get(row.id)).toEqual(row);
  } finally {
    await store.stop();
    await rm(home, { recursive: true, force: true });
  }
});
