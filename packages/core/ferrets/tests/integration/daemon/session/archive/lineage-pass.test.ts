import { describe, expect, test } from 'bun:test';
import { createSessionArchive } from '../../../../../daemon/adapters/session/archive/session-archive.ts';
import type { FerretId } from '../../../../../contract/index.ts';
import { LineageIndex, type LineageRow } from '../../../../../daemon/lib/registry/lineage-index.ts';
import type { LineageCursor } from '../../../../../daemon/lib/registry/lineage-store.ts';
import { archiveDeadline } from '../../../../support/daemon/archive-deadline.ts';

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const HOUR = 3_600_000;
const ago = (hours: number): number => NOW - hours * HOUR;
const id = (value: string): FerretId => value as FerretId;

const row = (name: string, over: Partial<LineageRow> = {}): LineageRow => ({
  id: id(name),
  state: 'stopped',
  mode: 'auto',
  createdAtMs: 1,
  endedAtMs: ago(100),
  archived: false,
  ...over,
});

/**
 * The archive over a real lineage index, a store whose `due` is the index's own order (the sql's twin), and a session
 * storage that records what was read: so the tests can say what a pass COST.
 */
function world(
  rows: readonly LineageRow[],
  keeps: { pinned?: readonly string[]; openAgenda?: readonly string[] } = {},
  /** Runs once the pass has decided and the storage is about to verify: a ferret resumed in the gap. */
  beforeVerify: (index: LineageIndex) => void = () => undefined,
) {
  const index = new LineageIndex();
  index.load(rows);
  const dueCalls: { limit: number; after: LineageCursor | undefined }[] = [];
  const store = {
    due: async (cutoffMs: number, limit: number, after?: LineageCursor) => {
      dueCalls.push({ limit, after });
      const all = index.dueByEnd(cutoffMs, Number.POSITIVE_INFINITY);
      const rest =
        after === undefined
          ? all
          : all.filter(
              each =>
                (each.endedAtMs ?? 0) > after.endedAtMs ||
                ((each.endedAtMs ?? 0) === after.endedAtMs && each.id > after.id),
            );
      return { ok: true as const, value: rest.slice(0, limit) };
    },
  };
  const reads: string[] = [];
  const committed: string[][] = [];
  const evicted: string[] = [];
  const storage = {
    archivedCount: () => 0,
    listArchivedSessions: () => [],
    findSession: () => undefined,
    listSessions: () => {
      throw new Error('a pass must not walk the sessions');
    },
    readState: async () => {
      throw new Error('a pass must not read a session state');
    },
    readConfig: async (ferret: string) => {
      reads.push(ferret);
      return {
        teammate: `name-${ferret}`,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      };
    },
    archiveSessions: async (ids: readonly string[], verify: (ferret: string) => Promise<unknown>) => {
      beforeVerify(index);
      const left: string[] = [];
      for (const each of ids) if ((await verify(each)) !== undefined) left.push(each);
      committed.push(left);
      return left;
    },
    retainSession: async () => undefined,
  };
  const archive = createSessionArchive({
    directory: ferret => `sessions/${ferret}`,
    storage: storage as never,
    lineage: { index, store },
    archived: async ids => {
      for (const each of ids) {
        index.setArchived(each as FerretId, true);
        evicted.push(each);
      }
      return ids;
    },
    clock: { nowMs: () => NOW },
    afterMs: 72 * HOUR,
    passLimit: 200,
    sources: {
      pinned: async () => new Map((keeps.pinned ?? []).map(each => [each, 'x'])),
      board: async () => [],
      hasOpenAgendaItem: async each => (keeps.openAgenda ?? []).includes(each),
    },
    yieldToLoop: async () => undefined,
    ...archiveDeadline(),
  });
  return { archive, index, dueCalls, reads, committed, evicted };
}

describe('the archive pass is picked from the lineage index', () => {
  test('only autonomous ferrets that ended long enough ago go; an interactive one, a running one and a recent one never do', async () => {
    const w = world([
      row('old-auto'),
      row('old-interactive', { mode: 'interactive' }),
      row('recent', { endedAtMs: ago(10) }),
      row('running', { state: 'working', endedAtMs: undefined }),
    ]);
    const result = await w.archive.subsystem.run?.();
    expect(result?.archived).toBe(1);
    expect(w.evicted).toEqual(['old-auto']);
    expect(w.index.isArchived(id('old-interactive'))).toBe(false);
  });

  test('M: 10,000 ended ferrets, 3 due — the pass reads ONLY the due ones (never a walk, never a document of the rest)', async () => {
    const history = Array.from({ length: 10_000 }, (_, at) =>
      row(`done-${String(at).padStart(5, '0')}`, { archived: true, endedAtMs: ago(500 + at) }),
    );
    const w = world([
      ...history,
      row('due-a'),
      row('due-b', { endedAtMs: ago(90) }),
      row('due-c', { endedAtMs: ago(80) }),
    ]);
    const result = await w.archive.subsystem.run?.();
    expect(result?.archived).toBe(3);
    // The documents read are the three that left, for their registry entry: not one of the 10,000 archived ones.
    expect([...w.reads].sort()).toEqual(['due-a', 'due-b', 'due-c']);
    expect(w.dueCalls.length).toBeLessThanOrEqual(5);
    expect(w.evicted).toHaveLength(3);
  });

  test('a lead leaves only after its helpers; a lead with a LIVE helper stays', async () => {
    const w = world([
      row('lead'),
      row('kid', { parent: id('lead') }),
      row('busy-lead', { endedAtMs: ago(101) }),
      row('busy-kid', { parent: id('busy-lead'), state: 'working', endedAtMs: undefined }),
    ]);
    await w.archive.subsystem.run?.();
    expect(w.evicted).toEqual(['kid', 'lead']);
    expect(w.index.isArchived(id('busy-lead'))).toBe(false);
  });

  test('a lead whose helper is archived already is archivable on its own', async () => {
    const w = world([row('lead'), row('kid', { parent: id('lead'), archived: true })]);
    await w.archive.subsystem.run?.();
    expect(w.evicted).toEqual(['lead']);
  });

  test('a pinned ferret and one with an open agenda item stay; they do not starve the ones behind them', async () => {
    const pinned = Array.from({ length: 300 }, (_, at) => `pin-${String(at).padStart(3, '0')}`);
    const w = world(
      [
        ...pinned.map((name, at) => row(name, { endedAtMs: ago(1_000 - at) })),
        row('free', { endedAtMs: ago(80) }),
        row('agenda', { endedAtMs: ago(81) }),
      ],
      { pinned, openAgenda: ['agenda'] },
    );
    const result = await w.archive.subsystem.run?.();
    expect(w.evicted).toEqual(['free']);
    expect(result?.archived).toBe(1);
  });

  test('an index that cannot answer archives nothing and does not throw', async () => {
    const w = world([row('old')]);
    const broken = createSessionArchive({
      directory: ferret => `sessions/${ferret}`,
      storage: { archivedCount: () => 0, listArchivedSessions: () => [] } as never,
      lineage: {
        index: w.index,
        store: { due: async () => ({ ok: false as const, error: { kind: 'timeout' as const } }) },
      },
      archived: async () => {
        throw new Error('nothing should be evicted');
      },
      clock: { nowMs: () => NOW },
      afterMs: 72 * HOUR,
      passLimit: 200,
      sources: { pinned: async () => new Map(), board: async () => [], hasOpenAgendaItem: async () => false },
      yieldToLoop: async () => undefined,
      ...archiveDeadline(),
    });
    expect((await broken.subsystem.run?.())?.archived).toBe(0);
  });

  test('a ferret that started again between the decision and the commit stays, and so does its lead', async () => {
    const w = world(
      [row('wakes'), row('lead-of-waker'), row('waker-kid', { parent: id('lead-of-waker') })],
      {},
      index => {
        const woke = index.get(id('wakes')) as LineageRow;
        index.set({ ...woke, state: 'working', endedAtMs: undefined });
        const kid = index.get(id('waker-kid')) as LineageRow;
        index.set({ ...kid, state: 'working', endedAtMs: undefined });
      },
    );
    const result = await w.archive.subsystem.run?.();
    expect(result?.archived).toBe(0);
    expect(w.evicted).toEqual([]);
  });

  test('archiveOne takes one ferret through the same checks', async () => {
    const w = world([row('one'), row('pinned-one')], { pinned: ['pinned-one'] });
    expect(await w.archive.archiveOne?.('one')).toBe(true);
    expect(await w.archive.archiveOne?.('pinned-one')).toBe(false);
    expect(w.evicted).toEqual(['one']);
  });
});
