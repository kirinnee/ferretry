import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StatePort } from '@ferretry/kernel/contract';
import { systemClock } from '../../../../kernel/host/adapters/clock.ts';
import { bunWorkers } from '../../../../kernel/host/adapters/process.ts';
import { workersFor } from '../../../../kernel/host/permissions.ts';
import { createStatePort, createNodeHostFs } from '../../../../kernel/host/state/index.ts';
import { FerretFiles, FerretRecordSchema, LineageFile, type FerretId } from '../../../contract/index.ts';
import { LineageIndex, type LineageRow } from '../../../daemon/lib/registry/lineage-index.ts';
import { durableLineage, lazyLineageStore, loadLineage } from '../../../daemon/lib/registry/lineage-store.ts';
import { FerretRegistry } from '../../../daemon/lib/registry/registry.ts';
import { loadRoster } from '../../../daemon/lib/registry/roster-load.ts';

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

test('one malformed SQL row cannot truncate a retried page or overwrite 2,001 healthy archives at boot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fy-lineage-malformed-page-'));
  const state = createStatePort({ home, pluginId: 'ferrets', fs: createNodeHostFs(), files: [LineageFile] });
  const workers = workersFor(bunWorkers(), () => (def, name) => state.sqliteGrant(def, name));
  const clock = systemClock();
  const open = () =>
    lazyLineageStore({
      workers,
      clock,
      url: new URL('../../../daemon/workers/lineage.worker.ts', import.meta.url),
    });
  const id = (at: number) => `00000000-0000-4000-8000-${String(at).padStart(12, '0')}` as FerretId;
  const malformed = id(123);
  const rows: LineageRow[] = Array.from({ length: 2_002 }, (_, at) => ({
    id: id(at),
    ...(at === 123 ? { parent: 'bad parent' as FerretId } : {}),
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
  const records = new Map(
    rows.map(row => [
      row.id,
      FerretRecordSchema.parse({
        format: 1,
        id: row.id,
        name: 'archived-helper',
        role: 'lead',
        mode: 'auto',
        harness: 'claude-code',
        runner: 'tmux',
        folder: '/dummy',
        state: 'stopped',
        createdAt: '1970-01-01T00:00:01.000Z',
        stateAt: '1970-01-01T00:00:02.000Z',
      }),
    ]),
  );
  const reads: string[] = [],
    warnings: string[] = [];
  const log = {
    warn: (message: string) => {
      warnings.push(message);
    },
  };
  const documents = {
    list: async () => [...records.keys()],
    read: async (file: { readonly name: string }, name?: string) => {
      if (file === FerretFiles) {
        reads.push(name!);
        return { ok: true, value: records.get(name as FerretId) };
      }
      return { ok: true, value: undefined };
    },
  } as unknown as Pick<StatePort, 'read' | 'list'>;
  let store = open();
  try {
    for (let at = 0; at < rows.length; at += 100)
      expect((await store.write(rows.slice(at, at + 100).map(row => ({ row })))).ok).toBe(true);
    await store.stop();
    store = open();
    const registry = new FerretRegistry();
    const durable = durableLineage(store, { after: () => () => {} }, log);
    const roster = await loadRoster({
      state: documents,
      registry,
      store,
      attach: index => index.attach(durable.sink),
      hold: durable.hold,
      log,
    });
    expect(await durable.flush()).toBe(true);
    await store.stop();
    store = open();
    const persisted = new LineageIndex();
    expect(await loadLineage(store, persisted)).toEqual({ ok: true, value: rows.length });
    expect(persisted.archivedCount()).toBe(2_001);
    for (const row of rows) if (row.id !== malformed) expect(persisted.get(row.id)).toEqual(row);
    expect(roster.lineageKnown).toBe(true);
    expect(roster.indexed).toBe(2_001);
    expect(roster.incomplete).toBe(false);
    expect(reads).toEqual([malformed]);
    expect(warnings.some(message => message.includes('malformed lineage'))).toBe(true);
  } finally {
    await store.stop();
    await rm(home, { recursive: true, force: true });
  }
});
