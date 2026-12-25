import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { FerretDetailsFile, FerretFiles, type FerretId, type FerretRecord } from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import { type Instant, instantFromEpochMs } from '@ferretry/std';

const iso = (value: string): Instant => instantFromEpochMs(Date.parse(value));
import type { LineageIndex, LineageRow } from '../../../../daemon/lib/registry/lineage-index.ts';
import { lineagePage } from '../../../support/daemon/lineage-fakes.ts';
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
function disk(records: readonly FerretRecord[]) {
  const reads: string[] = [];
  const port = {
    list: async () => records.map(each => each.id as string),
    read: async (file: { readonly name: string }, name?: string) => {
      if (file === FerretFiles) {
        reads.push(name as string);
        return { ok: true, value: records.find(each => each.id === name) };
      }
      return { ok: true, value: undefined };
    },
  } as unknown as Pick<StatePort, 'read' | 'list'>;
  return { port, reads };
}

/** The index rows the store hands back, as `loadLineage` pages them. */
const storeOf = (rows: readonly LineageRow[]) => ({
  page: async (after: string | undefined, limit: number) =>
    lineagePage(
      rows
        .filter(row => after === undefined || row.id > after)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, limit),
    ),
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
  test('the index says archived: the record is never opened, its row still answers', async () => {
    const records = [record('live', { state: 'working' }), record('old-1'), record('old-2')];
    const { port, reads } = disk(records);
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: storeOf([archivedRow('old-1'), archivedRow('old-2')]),
      attach: index => attached.push(index),
      hold: () => undefined,
      log,
    });
    expect(reads).toEqual(['live']);
    expect(roster.recordsRead).toBe(1);
    expect(registry.list().map(each => each.id)).toEqual([id('live')]);
    expect(registry.known(id('old-1'))).toBe(true);
    expect(registry.lineage.isArchived(id('old-2'))).toBe(true);
    expect(roster.incomplete).toBe(false);
  });

  test('the conversation-leases folder beside the ferret folders is not a ferret: the roster stays complete', async () => {
    const { port, reads } = disk([record('live', { state: 'working' })]);
    const listed = { ...port, list: async () => ['conversation-leases', 'live'] } as typeof port;
    const roster = await loadRoster({
      state: listed,
      registry: new FerretRegistry(),
      store: storeOf([]),
      attach: () => undefined,
      hold: () => undefined,
      log,
    });
    expect(reads).toEqual(['live']);
    expect(roster.incomplete).toBe(false);
    expect(roster.seen.has('conversation-leases')).toBe(false);
  });

  test('a real ferret folder with no record still marks the roster incomplete', async () => {
    const { port } = disk([record('live', { state: 'working' })]);
    const listed = { ...port, list: async () => ['gone', 'live'] } as typeof port;
    const roster = await loadRoster({
      state: listed,
      registry: new FerretRegistry(),
      store: storeOf([]),
      attach: () => undefined,
      hold: () => undefined,
      log,
    });
    expect(roster.incomplete).toBe(true);
  });

  test('a store still building a table for this release is waited for: the archived ferrets stay archived and are not read', async () => {
    const { port, reads } = disk([record('live', { state: 'working' }), record('old-1')]);
    const registry = new FerretRegistry();
    const rows = [archivedRow('old-1')];
    let asked = 0;
    const roster = await loadRoster({
      state: port,
      registry,
      store: {
        page: async () => {
          asked += 1;
          return (asked <= 2 ? { ok: false, error: { kind: 'upgrading' } } : lineagePage(rows)) as never;
        },
      },
      attach: () => undefined,
      hold: () => undefined,
      log,
      sleep: async () => undefined,
    });
    expect(reads).toEqual(['live']);
    expect(registry.lineage.isArchived(id('old-1'))).toBe(true);
    expect(roster.indexed).toBe(1);
  });

  test('an unreadable index is an empty one: every ferret is read from its own record, and it is said in one sentence', async () => {
    const warned: string[] = [];
    const held: string[] = [];
    const { port, reads } = disk([record('a'), record('b')]);
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: port,
      registry,
      store: {
        page: async () => ({ ok: false, error: { kind: 'damaged' } }) as never,
      },
      attach: () => void held.push('attach'),
      hold: () => void held.push('hold'),
      log: { warn: message => void warned.push(message) },
    });
    // CORE-79: the mirror is held, never attached: nothing this boot holds is written over the database.
    expect(held).toEqual(['hold']);
    expect(roster.lineageKnown).toBe(false);
    expect([...roster.seen].sort()).toEqual(['a', 'b']);
    expect(reads.sort()).toEqual(['a', 'b']);
    expect(roster.indexed).toBe(0);
    expect(warned).toEqual([
      'the lineage index could not be read, so no ferret is archived or deleted and the database is not written until it is read; every ferret is read from its own record and the index is read again in the background',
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
        page: async () => (pages++ === 0 ? lineagePage(first) : { ok: false, error: { kind: 'damaged' } }) as never,
      },
      attach: () => {
        throw new Error('the mirror must not be attached after a failed read');
      },
      hold: () => undefined,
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
      attach: () => undefined,
      hold: () => undefined,
      log: { warn: (message, fields) => void warned.push(`${message} ${JSON.stringify(fields)}`) },
    });
    expect(roster.incomplete).toBe(true);
    // Only the ids whose RECORD cannot be read are named: a document that cannot be read leaves its ferret (half) in the roster.
    expect([...roster.unreadableIds].sort()).toEqual(['bad', 'gone']);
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
      attach: () => undefined,
      hold: () => undefined,
      log,
    });
    expect(registry.known(id('purged'))).toBe(false);
    expect(registry.known(id('here'))).toBe(true);
  });

  test('a PURGED ferret is never read or held, and its tombstone row is never forgotten, even with no record left', async () => {
    const { port, reads } = disk([record('half')]);
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: storeOf([archivedRow('half', { purge: 'started' }), archivedRow('done-1', { purge: 'done' })]),
      attach: () => undefined,
      hold: () => undefined,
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
      attach: () => undefined,
      hold: () => undefined,
      log,
    });
    expect(reads).toHaveLength(40);
    expect(roster.indexed).toBe(10_000);
    expect(registry.lineage.size()).toBe(10_040);
    expect(registry.lineage.archivedCount()).toBe(10_000);
    expect(registry.list()).toHaveLength(40);
  });

  test('the index is ALWAYS read, even on a machine that records nothing archived or purged: no flag or file can make a boot skip it', async () => {
    const { port, reads } = disk([record('a', { state: 'working' }), record('b'), record('gone-for-good')]);
    let pages = 0;
    const registry = new FerretRegistry();
    await loadRoster({
      state: port,
      registry,
      store: {
        page: async () => {
          pages += 1;
          return lineagePage(pages === 1 ? [archivedRow('gone-for-good', { purge: 'done' })] : []);
        },
      },
      attach: () => undefined,
      hold: () => undefined,
      log,
    });
    expect(pages).toBeGreaterThan(0);
    // The tombstone was found although nothing else said a purge ever happened: its record is not read or held.
    expect(reads.sort()).toEqual(['a', 'b']);
    expect(registry.lineage.isPurged(id('gone-for-good'))).toBe(true);
    expect(registry.get(id('gone-for-good'))).toBeUndefined();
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
      attach: () => undefined,
      hold: () => undefined,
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
  test('at most 64 ferrets are read at once, more than one at a time, and the panes come out in name order', async () => {
    const records = Array.from({ length: 150 }, (_, n) =>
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
        for (let turn = 0; turn < 160 - Number((name as string).slice(1)); turn += 1)
          await new Promise(resolve => setImmediate(resolve));
        flying -= 1;
        return { ok: true, value: records.find(each => each.id === name) };
      },
    } as unknown as Pick<StatePort, 'read' | 'list'>;
    const roster = await loadRoster({
      state: port,
      registry: new FerretRegistry(),
      store: storeOf([]),
      attach: () => undefined,
      hold: () => undefined,
      log,
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(64);
    expect(roster.recordsRead).toBe(150);
    expect([...roster.panes.keys()]).toEqual(records.map(each => each.id));
  });
});
