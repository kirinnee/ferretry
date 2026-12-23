import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import { type Instant, instantFromEpochMs } from '@ferretry/std';

const iso = (value: string): Instant => instantFromEpochMs(Date.parse(value));
import {
  type ArchiveInfo,
  LineageIndex,
  type LineageRow,
  type LineageSink,
} from '../../../../daemon/lib/registry/lineage-index.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';

const id = (value: string): FerretId => value as FerretId;
const record = (name: string, parent?: string, over: Partial<FerretRecord> = {}): FerretRecord => ({
  format: 1,
  id: id(name),
  name,
  ...(parent === undefined ? {} : { parent: id(parent) }),
  role: parent === undefined ? 'lead' : 'helper',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${name}`,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
  ...over,
});
const stopped = (name: string, parent?: string, stateAt: Instant | string = '2026-01-01T00:00:00.000Z') =>
  record(name, parent, { state: 'stopped', stateAt: typeof stateAt === 'string' ? iso(stateAt) : stateAt });

/** A sink that remembers what it was told. */
function recording(): LineageSink & { readonly upserts: LineageRow[]; readonly removes: FerretId[] } {
  const upserts: LineageRow[] = [];
  const removes: FerretId[] = [];
  return { upserts, removes, upsert: row => upserts.push(row), remove: ferret => removes.push(ferret) };
}

describe('the lineage index is the authority for who started whom', () => {
  test('an archived lead still answers: a live child keeps the SAME reach before and after the lead left memory', () => {
    const registry = new FerretRegistry([
      record('lead', undefined, { state: 'stopped' }),
      record('child', 'lead'),
      record('grand', 'child'),
    ]);
    const asked = (): readonly boolean[] => [
      registry.mayTouch(id('lead'), id('child')),
      registry.mayTouch(id('lead'), id('grand')),
      registry.mayTouch(id('child'), id('grand')),
      registry.mayTouch(id('grand'), id('lead')),
      registry.isAncestorOf(id('lead'), id('grand')),
      registry.isAncestorOf(id('child'), id('lead')),
    ];
    const before = asked();
    const children = registry.children(id('lead'));
    const depths = [...registry.depths(id('lead'))];

    expect(registry.evict(id('lead'))).toBe(true);

    expect(registry.get(id('lead'))).toBeUndefined();
    expect(registry.summary(id('lead'))).toBeUndefined();
    expect(registry.known(id('lead'))).toBe(true);
    expect(registry.lineage.isArchived(id('lead'))).toBe(true);
    expect(asked()).toEqual(before);
    expect(registry.leadOf(id('child'))).toBe(id('lead'));
    expect(registry.children(id('lead'))).toEqual(children);
    expect([...registry.depths(id('lead'))]).toEqual(depths);
  });

  test('an archived MIDDLE ferret does not cut the chain: its live child is still the root’s descendant', () => {
    const registry = new FerretRegistry([
      record('root'),
      record('middle', 'root', { state: 'stopped' }),
      record('leaf', 'middle'),
    ]);
    registry.evict(id('middle'));
    expect(registry.isAncestorOf(id('root'), id('leaf'))).toBe(true);
    expect(registry.depths(id('root')).get(id('leaf'))).toBe(2);
    // The held children of root: the archived middle is not held, so it is not listed; the walk still reaches past it.
    expect(registry.children(id('root'))).toEqual([]);
  });

  test('evicting a ferret the registry does not hold still marks its row archived', () => {
    const registry = new FerretRegistry();
    registry.lineage.load([{ id: id('away'), state: 'stopped', createdAtMs: 1, endedAtMs: 2, archived: false }]);
    expect(registry.evict(id('away'))).toBe(false);
    expect(registry.lineage.isArchived(id('away'))).toBe(true);
  });

  test('a write brings it back: put holds it again and the row is live', () => {
    const registry = new FerretRegistry([record('lead', undefined, { state: 'stopped' }), record('child', 'lead')]);
    registry.evict(id('lead'));
    registry.put(record('lead'));
    expect(registry.get(id('lead'))).toBeDefined();
    expect(registry.lineage.isArchived(id('lead'))).toBe(false);
    expect(registry.lineage.archivedCount()).toBe(0);
  });

  test('eviction keeps nothing but the row: record, summary, details and wait leave memory', () => {
    const registry = new FerretRegistry([stopped('old')]);
    registry.putDetails(id('old'), { options: { mode: 'auto' } } as never);
    registry.evict(id('old'));
    expect(registry.get(id('old'))).toBeUndefined();
    expect(registry.detailsOf(id('old'))).toBeUndefined();
    expect(registry.list()).toEqual([]);
    expect(registry.lineage.size()).toBe(1);
  });

  test('a removed ferret leaves the index too', () => {
    const registry = new FerretRegistry([record('lead'), record('child', 'lead')]);
    registry.remove(id('child'));
    expect(registry.known(id('child'))).toBe(false);
    expect(registry.lineage.children(id('lead'))).toEqual([]);
  });

  test('G43 stays: an unknown ferret, a cycle and a chain past the depth limit are never an ancestor', () => {
    const index = new LineageIndex();
    for (let at = 0; at < 20; at += 1)
      index.set({
        id: id(`c${at}`),
        ...(at === 0 ? {} : { parent: id(`c${at - 1}`) }),
        state: 'working',
        createdAtMs: at,
        archived: false,
      });
    index.set({ id: id('x'), parent: id('y'), state: 'working', createdAtMs: 0, archived: false });
    index.set({ id: id('y'), parent: id('x'), state: 'working', createdAtMs: 0, archived: false });
    expect(index.mayTouch(id('c0'), id('c5'))).toBe(true);
    expect(index.mayTouch(id('c0'), id('c19'))).toBe(false);
    expect(index.isAncestorOf(id('nobody'), id('x'))).toBe(false);
    expect(index.isAncestorOf(id('x'), id('x'))).toBe(false);
  });

  test('a reparent moves the child between leads', () => {
    const index = new LineageIndex();
    const row = (ferret: string, parent?: string): LineageRow => ({
      id: id(ferret),
      ...(parent === undefined ? {} : { parent: id(parent) }),
      state: 'working',
      createdAtMs: 0,
      archived: false,
    });
    index.set(row('a'));
    index.set(row('b'));
    index.set(row('c', 'a'));
    index.set(row('c', 'b'));
    expect(index.children(id('a'))).toEqual([]);
    expect(index.children(id('b'))).toEqual([id('c')]);
  });
});

describe('the index and its durable mirror', () => {
  test('every change is told to the sink once; an unchanged row is not told again', () => {
    const sink = recording();
    const registry = new FerretRegistry();
    registry.lineage.attach(sink);
    registry.put(record('a'));
    registry.put(record('a'));
    expect(sink.upserts).toHaveLength(1);
    registry.put(record('a', undefined, { state: 'stopped', stateAt: iso('2026-01-02T00:00:00.000Z') }));
    expect(sink.upserts).toHaveLength(2);
    expect(sink.upserts[1]?.endedAtMs).toBe(Date.parse('2026-01-02T00:00:00.000Z'));
    registry.evict(id('a'));
    expect(sink.upserts[2]?.archived).toBe(true);
    registry.remove(id('a'));
    expect(sink.removes).toEqual([id('a')]);
  });

  test('rows loaded from the mirror are held and never written back', () => {
    const sink = recording();
    const index = new LineageIndex(sink);
    index.load([{ id: id('a'), state: 'stopped', createdAtMs: 1, endedAtMs: 2, archived: true }]);
    expect(index.isArchived(id('a'))).toBe(true);
    expect(index.archivedCount()).toBe(1);
    expect(sink.upserts).toEqual([]);
  });

  test('a mode that arrives with the details moves the row (a converted ferret has none on its record)', () => {
    const sink = recording();
    const registry = new FerretRegistry();
    registry.lineage.attach(sink);
    registry.put(record('a', undefined, { mode: undefined, state: 'stopped' }));
    expect(registry.lineage.get(id('a'))?.mode).toBeUndefined();
    registry.putDetails(id('a'), { options: { mode: 'auto' } } as never);
    expect(registry.lineage.get(id('a'))?.mode).toBe('auto');
  });

  test('due by end: autonomous, stopped, not archived, ended by the cutoff, oldest end first', () => {
    const registry = new FerretRegistry([
      stopped('newer', undefined, '2026-01-05T00:00:00.000Z'),
      stopped('older', undefined, '2026-01-01T00:00:00.000Z'),
      stopped('human', undefined, '2026-01-01T00:00:00.000Z'),
      record('running'),
      stopped('too-new', undefined, '2026-02-01T00:00:00.000Z'),
    ]);
    registry.put(stopped('human', undefined, '2026-01-01T00:00:00.000Z'));
    registry.put({ ...stopped('human'), mode: 'interactive' });
    const cutoff = Date.parse('2026-01-10T00:00:00.000Z');
    expect(registry.lineage.dueByEnd(cutoff, 10).map(row => row.id)).toEqual([id('older'), id('newer')]);
    registry.evict(id('older'));
    expect(registry.lineage.dueByEnd(cutoff, 10).map(row => row.id)).toEqual([id('newer')]);
  });
});

describe('what an archive keeps (CORE-20b)', () => {
  const kept = { archivedAtMs: 5_000, name: 'oak', lastSequence: 3 };
  const ended = (name: string, over: Partial<LineageRow> = {}): LineageRow => ({
    id: name as FerretId,
    state: 'stopped',
    mode: 'auto',
    createdAtMs: 1,
    endedAtMs: 100,
    archived: false,
    ...over,
  });

  test('a row set again with an equal record (another object) is unchanged and not written; any field of it that differs is a change', () => {
    const full = {
      archivedAtMs: 5_000,
      name: 'oak',
      configTimes: { createdAt: 'c1', updatedAt: 'u1' },
      lastSequence: 3,
      updatedAt: 't1',
    };
    const sink = recording();
    const index = new LineageIndex();
    index.set(ended('a', { archived: true, archive: full }));
    index.attach(sink);
    index.set(ended('a', { archived: true, archive: { ...full, configTimes: { ...full.configTimes } } }));
    expect(sink.upserts).toHaveLength(0);
    const changes: ArchiveInfo[] = [
      { ...full, archivedAtMs: 6_000 },
      { ...full, name: 'elm' },
      { ...full, configTimes: { createdAt: 'c2', updatedAt: 'u1' } },
      { ...full, configTimes: { createdAt: 'c1', updatedAt: 'u2' } },
      { ...full, lastSequence: 4 },
      { ...full, updatedAt: 't2' },
    ];
    for (const archive of changes) {
      index.set(ended('a', { archived: true, archive }));
      expect(sink.upserts).toHaveLength(1);
      index.set(ended('a', { archived: true, archive: full }));
      sink.upserts.length = 0;
    }
  });

  test('the flag and its record move together; marking again keeps the record; a revive drops it', () => {
    const index = new LineageIndex();
    index.set(ended('a'));
    expect(index.setArchived('a' as FerretId, true, kept)).toBe(true);
    expect(index.get('a' as FerretId)?.archive).toEqual(kept);
    expect(index.setArchived('a' as FerretId, true)).toBe(true);
    expect(index.get('a' as FerretId)?.archive).toEqual(kept);
    expect(index.setArchived('a' as FerretId, false)).toBe(true);
    expect(index.get('a' as FerretId)?.archive).toBeUndefined();
    expect(index.archivedCount()).toBe(0);
  });

  test('archivedRows lists the archived, not purged, oldest archived first, and the count is the same set', () => {
    const index = new LineageIndex();
    for (const name of ['c', 'a', 'b', 'p']) index.set(ended(name));
    index.setArchived('c' as FerretId, true, { ...kept, archivedAtMs: 1 });
    index.setArchived('a' as FerretId, true, { ...kept, archivedAtMs: 9 });
    index.setArchived('b' as FerretId, true, { ...kept, archivedAtMs: 9 });
    index.setArchived('p' as FerretId, true, kept);
    index.setPurge('p' as FerretId, 'started');
    expect(index.archivedRows().map(row => row.id)).toEqual(['c', 'a', 'b'] as FerretId[]);
    expect(index.archivedCount()).toBe(3);
    // The id list Insights reads: the one archived last first (ties by id), a begun purge left out.
    expect(index.archivedIdsNewestFirst()).toEqual(['a', 'b', 'c'] as FerretId[]);
    // Only those archived at or after an instant (a ferret archived earlier ended earlier still).
    expect(index.archivedIdsNewestFirst(9)).toEqual(['a', 'b'] as FerretId[]);
    expect(index.archivedIdsNewestFirst(10)).toEqual([]);
    index.setPurge('b' as FerretId, 'done');
    expect(index.archivedRows().map(row => row.id)).toEqual(['c', 'a'] as FerretId[]);
    expect(index.archivedCount()).toBe(2);
  });

  test('a begun purge keeps the record until it is done (so a purge that cannot commit is taken back whole); done drops it', () => {
    const index = new LineageIndex();
    index.set(ended('a'));
    index.setArchived('a' as FerretId, true, kept);
    index.setPurge('a' as FerretId, 'started');
    expect(index.get('a' as FerretId)?.archive).toEqual(kept);
    index.clearStartedPurge('a' as FerretId);
    expect(index.get('a' as FerretId)?.archive).toEqual(kept);
    expect(index.archivedCount()).toBe(1);
    index.setPurge('a' as FerretId, 'done');
    expect(index.get('a' as FerretId)?.archive).toBeUndefined();
  });

  test('a put of the same ferret (a revive) clears the record, and a purged ferret never gets one back', () => {
    const index = new LineageIndex();
    index.set(ended('a'));
    index.setArchived('a' as FerretId, true, kept);
    index.set(ended('a'));
    expect(index.get('a' as FerretId)).toMatchObject({ archived: false });
    expect(index.get('a' as FerretId)?.archive).toBeUndefined();
    index.setPurge('a' as FerretId, 'done');
    expect(index.setArchived('a' as FerretId, true, kept)).toBe(false);
    expect(index.get('a' as FerretId)?.archive).toBeUndefined();
  });
});
