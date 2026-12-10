import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { FerretDetailsFile, FerretFiles, type FerretId, type FerretRecord } from '../../../../contract/index.ts';
import { PurgeMarkFile } from '../../../../contract/state/purge-mark.state.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import { type Instant, instantFromEpochMs } from '@ferretry/std';

const iso = (value: string): Instant => instantFromEpochMs(Date.parse(value));
import type { LineageIndex, LineageRow } from '../../../../daemon/lib/registry/lineage-index.ts';
import { LINEAGE_PAGE } from '../../../../daemon/lib/registry/lineage-store.ts';
import { loadRoster } from '../../../../daemon/lib/registry/roster-load.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';

const id = (value: string): FerretId => value as FerretId;
const record = (name: string, over: Partial<FerretRecord> = {}): FerretRecord => ({
  format: 1,
  id: id(name),
  name,
  role: 'lead',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${name}`,
  state: 'stopped',
  createdAt: T0,
  stateAt: iso('2026-01-01T00:00:00.000Z'),
  ...over,
});

/** A state port that counts every ferret record it is asked to read. */
function disk(records: readonly FerretRecord[], options: { readonly marked?: boolean } = {}) {
  const reads: string[] = [];
  const port = {
    list: async () => records.map(each => each.id as string),
    read: async (file: { readonly name: string }, name?: string) => {
      if (file === FerretFiles) {
        reads.push(name as string);
        return { ok: true, value: records.find(each => each.id === name) };
      }
      if (file === PurgeMarkFile && options.marked === true)
        return { ok: true, value: { firstAt: '2026-01-01T00:00:00.000Z' } };
      return { ok: true, value: undefined };
    },
  } as unknown as Pick<StatePort, 'read' | 'list'>;
  return { port, reads };
}

/** The index rows the store hands back, as `loadLineage` pages them. */
const storeOf = (rows: readonly LineageRow[]) => ({
  page: async (after: string | undefined, limit: number) => ({
    ok: true as const,
    value: rows
      .filter(row => after === undefined || row.id > after)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, limit),
  }),
});
const archivedRow = (name: string, over: Partial<LineageRow> = {}): LineageRow => ({
  id: id(name),
  state: 'stopped',
  mode: 'auto',
  createdAtMs: 0,
  endedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
  archived: true,
  ...over,
});
const log = { warn: () => undefined };
const attached: LineageIndex[] = [];

describe('the boot reads only the ferrets that are live', () => {
  test('both halves say archived: the record is never opened, its row still answers', async () => {
    const records = [record('live', { state: 'working' }), record('old-1'), record('old-2')];
    const { port, reads } = disk(records);
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: storeOf([archivedRow('old-1'), archivedRow('old-2')]),
      sessionArchived: ferret => ferret.startsWith('old'),
      sessionArchivedCount: () => 1,
      attach: index => attached.push(index),
      log,
    });
    expect(reads).toEqual(['live']);
    expect(roster.recordsRead).toBe(1);
    expect(registry.list().map(each => each.id)).toEqual([id('live')]);
    expect(registry.known(id('old-1'))).toBe(true);
    expect(registry.lineage.isArchived(id('old-2'))).toBe(true);
    expect(roster.incomplete).toBe(false);
  });

  test('DISAGREE: the index says archived, the session store does not (a revive that crashed): the ferret is LIVE', async () => {
    const { port, reads } = disk([record('back', { state: 'working' })]);
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: storeOf([archivedRow('back')]),
      sessionArchived: () => false,
      sessionArchivedCount: () => 1,
      attach: () => undefined,
      log,
    });
    expect(reads).toEqual(['back']);
    expect(registry.get(id('back'))).toBeDefined();
    expect(registry.lineage.isArchived(id('back'))).toBe(false);
  });

  test('DISAGREE: the session store says archived, the index does not (an archive that crashed): read once, then evicted and marked', async () => {
    const { port, reads } = disk([record('half')]);
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: storeOf([]),
      sessionArchived: ferret => ferret === 'half',
      sessionArchivedCount: () => 1,
      attach: () => undefined,
      log,
    });
    expect(reads).toEqual(['half']);
    expect(registry.get(id('half'))).toBeUndefined();
    expect(registry.lineage.isArchived(id('half'))).toBe(true);
  });

  test('an unreadable index is an empty one: every ferret is read from its own record, and it is said in one sentence', async () => {
    const warned: string[] = [];
    const { port, reads } = disk([record('a'), record('b')]);
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: {
        page: async () => ({ ok: false, error: { kind: 'damaged' } }) as never,
      },
      sessionArchived: () => false,
      sessionArchivedCount: () => 1,
      attach: () => undefined,
      log: { warn: message => void warned.push(message) },
    });
    expect(reads.sort()).toEqual(['a', 'b']);
    expect(roster.indexed).toBe(0);
    expect(warned).toEqual([
      'the lineage index could not be read, so no ferret is archived this run and every ferret is read from its own record',
    ]);
  });

  test('an index that fails PART-WAY: no eviction, nothing skipped, the partial rows are cleared, the boot reads every record', async () => {
    const warned: string[] = [];
    const first = Array.from({ length: LINEAGE_PAGE }, (_, at) => archivedRow(`old-${String(at).padStart(4, '0')}`));
    let pages = 0;
    const { port, reads } = disk([record('old-0000'), record('live', { state: 'working' })]);
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: {
        page: async () =>
          (pages++ === 0 ? { ok: true, value: first } : { ok: false, error: { kind: 'damaged' } }) as never,
      },
      sessionArchived: ferret => ferret.startsWith('old'),
      sessionArchivedCount: () => 1,
      attach: () => undefined,
      log: { warn: message => void warned.push(message) },
    });
    expect(reads.sort()).toEqual(['live', 'old-0000']);
    expect(registry.get(id('old-0000'))).toBeDefined();
    expect(registry.lineage.isArchived(id('old-0000'))).toBe(false);
    expect(registry.lineage.size()).toBe(2);
    expect(roster.indexed).toBe(0);
    expect(warned).toHaveLength(1);
  });

  test('a record that cannot be read, one that is gone and a document that cannot be read all make the roster incomplete', async () => {
    const warned: string[] = [];
    const port = {
      list: async () => ['bad', 'gone', 'half'],
      read: async (file: unknown, name?: string) => {
        if (file === FerretFiles) {
          if (name === 'bad') return { ok: false, error: { file: 'ferrets/bad/ferret.json' } };
          return { ok: true, value: name === 'half' ? record('half', { state: 'working' }) : undefined };
        }
        if (file === FerretDetailsFile && name === 'half')
          return { ok: false, error: { file: 'ferrets/half/details.json' } };
        return { ok: true, value: undefined };
      },
    } as unknown as Pick<StatePort, 'read' | 'list'>;
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: storeOf([]),
      sessionArchived: () => false,
      sessionArchivedCount: () => 0,
      attach: () => undefined,
      log: { warn: (message, fields) => void warned.push(`${message} ${JSON.stringify(fields)}`) },
    });
    expect(roster.incomplete).toBe(true);
    expect(registry.list().map(each => each.id)).toEqual([id('half')]);
    expect(warned).toEqual([
      'a ferret record could not be read {"file":"ferrets/bad/ferret.json"}',
      'a ferret document could not be read {"file":"ferrets/half/details.json"}',
    ]);
  });

  test('a row whose ferret is gone from disk is forgotten; the live ferrets keep their rows', async () => {
    const { port } = disk([record('here', { state: 'working' })]);
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: storeOf([archivedRow('here', { archived: false }), archivedRow('purged')]),
      sessionArchived: () => false,
      sessionArchivedCount: () => 1,
      attach: () => undefined,
      log,
    });
    expect(registry.known(id('purged'))).toBe(false);
    expect(registry.known(id('here'))).toBe(true);
  });

  test('a PURGED ferret is never read or held, and its tombstone row is never forgotten, even with no record left', async () => {
    const { port, reads } = disk([record('half')], { marked: true });
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: storeOf([archivedRow('half', { purge: 'started' }), archivedRow('done-1', { purge: 'done' })]),
      sessionArchived: () => false,
      sessionArchivedCount: () => 0,
      attach: () => undefined,
      log,
    });
    expect(reads).toEqual([]);
    expect(registry.get(id('half'))).toBeUndefined();
    expect(registry.lineage.isPurged(id('half'))).toBe(true);
    expect(registry.lineage.isPurged(id('done-1'))).toBe(true);
  });

  test('M: 10,000 ended ferrets — the boot reads the live ones only', async () => {
    const live = Array.from({ length: 40 }, (_, at) =>
      record(`live-${String(at).padStart(5, '0')}`, { state: 'working' }),
    );
    const ended = Array.from({ length: 10_000 }, (_, at) => record(`ended-${String(at).padStart(5, '0')}`));
    const { port, reads } = disk([...live, ...ended]);
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: storeOf(ended.map(each => archivedRow(each.id as string))),
      sessionArchived: ferret => ferret.startsWith('ended-'),
      sessionArchivedCount: () => 1,
      attach: () => undefined,
      log,
    });
    expect(reads).toHaveLength(40);
    expect(roster.indexed).toBe(10_000);
    expect(registry.lineage.size()).toBe(10_040);
    expect(registry.lineage.archivedCount()).toBe(10_000);
    expect(registry.list()).toHaveLength(40);
  });

  test('nothing archived: nothing can be skipped, so the index is not even read', async () => {
    const { port, reads } = disk([record('a', { state: 'working' }), record('b')]);
    let pages = 0;
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: {
        page: async () => {
          pages += 1;
          return { ok: true as const, value: [] };
        },
      },
      sessionArchived: () => false,
      sessionArchivedCount: () => 0,
      attach: () => undefined,
      log,
    });
    expect(pages).toBe(0);
    expect(reads.sort()).toEqual(['a', 'b']);
  });
});

describe('M: 10,000 ended ferrets on disk', () => {
  test('the boot opens the live records only, and every archived ferret still answers from the index', async () => {
    const live = 25;
    const total = 10_000;
    const byId = new Map<string, FerretRecord>();
    for (let at = 0; at < total; at += 1) {
      const name = `f${String(at).padStart(5, '0')}`;
      byId.set(name, at < live ? record(name, { state: 'working' }) : record(name));
    }
    const reads: string[] = [];
    const port = {
      list: async () => [...byId.keys()],
      read: async (file: unknown, name?: string) => {
        if (file === FerretFiles) reads.push(name as string);
        return { ok: true, value: name === undefined ? undefined : byId.get(name) };
      },
    } as unknown as Pick<StatePort, 'read' | 'list'>;
    const rows = [...byId.keys()].slice(live).map(name => archivedRow(name));
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: storeOf(rows),
      sessionArchived: ferret => !byId.get(ferret)?.state.startsWith('working'),
      sessionArchivedCount: () => rows.length,
      attach: () => undefined,
      log,
    });
    expect(reads.length).toBe(live);
    expect(roster.recordsRead).toBe(live);
    expect(registry.list()).toHaveLength(live);
    expect(registry.lineage.size()).toBe(total);
    expect(registry.lineage.archivedCount()).toBe(total - live);
    expect(registry.mayTouch(id('f00000'), id('f09999'))).toBe(false);
    expect(registry.mayTouch(id('f09999'), id('f09999'))).toBe(true);
    expect(registry.mayTouch(id('f00000'), id('unknown'))).toBe(false);
  });
});

describe('the reads overlap, the answers are applied in name order (CORE-70)', () => {
  test('at most 16 ferrets are read at once, more than one at a time, and the panes come out in name order', async () => {
    const records = Array.from({ length: 60 }, (_, n) =>
      record(`f${String(n).padStart(3, '0')}`, { state: 'working', handle: `%${String(n)}` }),
    );
    let flying = 0;
    let peak = 0;
    const port = {
      list: async () => records.map(each => each.id as string),
      read: async (file: { readonly name: string }, name?: string) => {
        if (file !== FerretFiles) return { ok: true, value: undefined };
        flying += 1;
        peak = Math.max(peak, flying);
        // Later names answer sooner, so an apply-on-arrival loop would come out in the wrong order.
        await new Promise(resolve => setTimeout(resolve, 60 - Number((name as string).slice(1)) / 2));
        flying -= 1;
        return { ok: true, value: records.find(each => each.id === name) };
      },
    } as unknown as Pick<StatePort, 'read' | 'list'>;
    const roster = await loadRoster({
      state: port,
      registry: new FerretRegistry(),
      store: storeOf([]),
      sessionArchived: () => false,
      sessionArchivedCount: () => 0,
      attach: () => undefined,
      log,
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(16);
    expect(roster.recordsRead).toBe(60);
    expect([...roster.panes.keys()]).toEqual(records.map(each => each.id));
  });
});
