import { expect, test } from 'bun:test';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { FerretHistoryFiles, FerretConfigFile, FerretStateFile } from '../../../contract/index.ts';
import { DaemonStorage } from '../../../daemon/adapters/storage/session-storage.ts';
import { KeyedSerialExecutor } from '../../../daemon/adapters/storage/keyed-serial-executor.ts';
import type { FerretId } from '../../../contract/index.ts';
import { lineageArchive } from '../../../daemon/lib/registry/archive-membership.ts';
import { LineageIndex, type LineageRow } from '../../../daemon/lib/registry/lineage-index.ts';
import type { LineageCursor } from '../../../daemon/lib/registry/lineage-store.ts';
import { createSessionArchive } from '../../../daemon/adapters/session/archive/session-archive.ts';
import { createFoundationPaths, createSessionPaths } from './state-paths.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { RecordingLog } from './storage.ts';
import { archiveDeadline } from './archive-deadline.ts';

const NOW = '2026-11-06T12:00:00.000Z';
const OLD = '2026-11-01T00:00:00.000Z';
const paths = createFoundationPaths('/tmp/review-only-no-io' as never);
type Doc = { config?: Record<string, unknown>; state: Record<string, unknown> };
export const ended = (parent?: string): Doc => ({
  config: { mode: 'auto', ...(parent ? { parent } : {}) },
  state: { status: 'completed', finishedAt: OLD },
});

/**
 * A state port over the fixture's documents: the session files are `docs` and the journal is always empty.
 */
function documentsPort(docs: Map<string, Doc>): StatePort {
  const kindOf = (file: StateFileDef): 'config' | 'state' | undefined =>
    file === FerretConfigFile ? 'config' : file === FerretStateFile ? 'state' : undefined;
  return {
    read: async (file, name) => {
      const kind = kindOf(file);
      return ok((kind === undefined || name === undefined ? undefined : docs.get(name)?.[kind]) as never);
    },
    write: async (file, value, name) => {
      const kind = kindOf(file);
      if (kind === undefined || name === undefined) throw new Error(`the fixture does not hold ${file.path}`);
      const doc = docs.get(name) ?? { state: {} };
      doc[kind] = value as Record<string, unknown>;
      docs.set(name, doc);
    },
    update: async () => {
      throw new Error('the fixture holds no update');
    },
    append: async () => {
      throw new Error('the fixture holds no journal');
    },
    appendAll: async () => {
      throw new Error('the fixture holds no journal');
    },
    encodedBytes: () => {
      throw new Error('the fixture holds no journal');
    },
    makeDurable: async () => {
      throw new Error('the fixture performs no filesystem durability calls');
    },
    lines: () => (async function* () {})(),
    range: async () => undefined,
    list: async file =>
      file === FerretHistoryFiles
        ? []
        : [...docs.entries()].filter(([, doc]) => doc[kindOf(file) ?? 'state'] !== undefined).map(([id]) => id),
    remove: async (file, name) => {
      const kind = kindOf(file);
      if (kind !== undefined && name !== undefined) docs.delete(name);
    },
    sqlite: () => {
      throw new Error('the fixture injects its index');
    },
    version: async () => undefined,
    records: async () => ({ records: [], unreadable: 0 }),
    checkedRecords: async () => ok(undefined),
    tail: async () => ({ records: [], unreadable: 0 }),
    stat: async () => undefined,
    entries: async () => [],
    removeEmptyDirectory: async () => {
      throw new Error('the fixture holds no folders');
    },
    createPrivateDirectory: async () => {
      throw new Error('the fixture holds no folders');
    },
    pathOf: () => {
      throw new Error('the fixture holds no paths');
    },
    pinMade: async () => {
      throw new Error('the fixture holds no paths');
    },
    damaged: () => [],
  };
}

/**
 * The lineage index as the fixture's documents say it is RIGHT NOW (a test rewrites a document between the decision and the
 * commit, so the view is derived on every ask, never cached), and the store whose `due` is the index's own order.
 */
export function lineageOf(docs: Map<string, Doc>, archived: (id: string) => boolean) {
  const rowOf = (id: string): LineageRow | undefined => {
    const doc = docs.get(id);
    if (doc === undefined) return undefined;
    const status = doc.state.status;
    const ended = status === 'completed' || status === 'failed' || status === 'stalled' || status === 'stopped';
    const finished = typeof doc.state.finishedAt === 'string' ? Date.parse(doc.state.finishedAt) : Number.NaN;
    const mode = doc.config?.mode;
    const parent = doc.config?.parent;
    return {
      id: id as FerretId,
      ...(typeof parent === 'string' ? { parent: parent as FerretId } : {}),
      ...(mode === 'auto' || mode === 'interactive' ? { mode } : {}),
      state: ended ? 'stopped' : 'working',
      createdAtMs: 0,
      ...(ended && !Number.isNaN(finished) ? { endedAtMs: finished } : {}),
      archived: archived(id),
    };
  };
  const index = {
    get: (id: string) => rowOf(id),
    leadOf: (id: string) => rowOf(id)?.parent,
    liveChildren: (id: string) => [...docs.keys()].filter(child => rowOf(child)?.parent === id && !archived(child)),
    setArchived: () => true,
    isPurged: () => false,
  } as unknown as LineageIndex;
  const store = {
    due: async (cutoffMs: number, limit: number, after?: LineageCursor) => {
      const due = [...docs.keys()]
        .map(rowOf)
        .filter(
          (row): row is LineageRow =>
            row !== undefined &&
            !row.archived &&
            row.mode === 'auto' &&
            row.state === 'stopped' &&
            row.endedAtMs !== undefined &&
            row.endedAtMs <= cutoffMs,
        )
        .sort((a, b) => (a.endedAtMs ?? 0) - (b.endedAtMs ?? 0) || a.id.localeCompare(b.id))
        .filter(
          row =>
            after === undefined ||
            (row.endedAtMs ?? 0) > after.endedAtMs ||
            ((row.endedAtMs ?? 0) === after.endedAtMs && row.id > after.id),
        );
      return { ok: true as const, value: due.slice(0, limit) };
    },
  };
  return { index, store };
}

export function fixture(
  options: {
    docs?: Map<string, Doc>;
    beforeLocks?: (docs: Map<string, Doc>) => void;
    duringBoundary?: (docs: Map<string, Doc>) => void;
    beforePersist?: (docs: Map<string, Doc>, pins: Map<string, string>) => void | Promise<void>;
    openCard?: () => boolean;
    openAgenda?: () => boolean;
  } = {},
) {
  const docs = options.docs ?? new Map([['lead-1', ended()]]);
  const rows = new Map(
    [...docs.keys()].map(id => [
      id,
      {
        id: parseSessionId(id),
        status: 'completed',
        lastSequence: 0,
        journalLine: 1,
        journal: null,
      },
    ]),
  );
  const pins = new Map<string, string>();
  const serial = new KeyedSerialExecutor();
  let keepReads = 0;
  // The archive record is the lineage index (CORE-20b). Its commit is the registry IO a test interleaves with
  // (`beforePersist`); a session created after the fixture was built (a scripted child) gets its row when it is first asked for.
  const recorded = new LineageIndex();
  const seed = (): void => {
    for (const id of docs.keys())
      if (!recorded.has(id as FerretId))
        recorded.set({
          id: id as FerretId,
          mode: 'auto',
          state: 'stopped',
          createdAtMs: 0,
          endedAtMs: 1,
          archived: false,
        });
  };
  const committing = lineageArchive(recorded, async () => {
    await options.beforePersist?.(docs, pins);
    return true;
  });
  const storage = new DaemonStorage(
    documentsPort(docs),
    { now: () => NOW },
    new RecordingLog(),
    {
      findSession: (id: string) => rows.get(id),
      removeSession: (id: string) => rows.delete(id),
      // Publish new sessions in the index as soon as the scripted creation lands.
      listSessions: () => [...docs.keys()].filter(id => !storage.isArchived(parseSessionId(id))).map(id => ({ id })),
    } as never,
    {
      run: async (key: string, work: () => Promise<unknown>) => await serial.run(key, work),
      runAcross: async (ids: string[], work: () => Promise<unknown>) =>
        serial.runAcross(ids, async () => {
          options.beforeLocks?.(docs);
          return await work();
        }),
    } as never,
    undefined,
    {
      ...committing,
      archive: async records => {
        seed();
        return await committing.archive(records);
      },
    },
  );
  storage.readConfig = async id => {
    const config = docs.get(id)?.config;
    if (config === undefined) throw new Error('unreadable config');
    return config as never;
  };
  storage.readState = async id => docs.get(id)?.state as never;
  // The fixture's index has no real journal backend: reindexing restores the corresponding in-memory row.
  (storage as unknown as { syncSessionUnlocked(id: string): Promise<void> }).syncSessionUnlocked = async id => {
    rows.set(id, { id: parseSessionId(id), status: 'completed', lastSequence: 0, journalLine: 1, journal: null });
  };
  const archive = createSessionArchive({
    directory: id => createSessionPaths(paths, id).directory,
    storage,
    lineage: lineageOf(docs, id => storage.isArchived(parseSessionId(id))),
    archived: async ids => ids,
    clock: { nowMs: () => Date.parse(NOW) },
    afterMs: 24 * 3600000,
    passLimit: 200,
    yieldToLoop: async () => {},
    ...archiveDeadline(),
    sources: {
      pinned: async () => {
        keepReads++;
        if (keepReads === 2) options.duringBoundary?.(docs);
        return new Map(pins);
      },
      board: async () =>
        options.openCard?.() ? [{ dropped: null, owner: 'lead-1', assignee: null, category: 'active' as const }] : [],
      hasOpenAgendaItem: async () => options.openAgenda?.() ?? false,
    },
  });
  return { archive, storage, docs, rows, pins, serial };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

export function sessionArchiveCommitContract(): void {
  test('a child created during boundary keep reads keeps its lead live', async () => {
    const world = fixture({
      duringBoundary: docs => {
        docs.set('kid-1', { config: { mode: 'auto', parent: 'lead-1' }, state: { status: 'running' } });
      },
    });
    await world.archive.subsystem.run?.();
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
  });

  test('a known running session whose parent changes before the locks keeps its new lead', async () => {
    const world = fixture({
      docs: new Map([
        ['lead-1', ended()],
        [
          'kid-1',
          {
            config: { mode: 'auto' },
            state: { status: 'running' },
          },
        ],
      ]),
      beforeLocks: docs => {
        const kid = docs.get('kid-1');
        if (kid) kid.config = { mode: 'auto', parent: 'lead-1' };
      },
    });
    await world.archive.subsystem.run?.();
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
  });

  test('lifecycle child publication during registry IO retains its lead before publishing', async () => {
    let creation: Promise<void> | undefined;
    let once = false;
    const world = fixture({
      beforePersist: () => {
        if (once) return;
        once = true;
        creation = repository.write(
          {
            config: { id: 'kid-1', parent: 'lead-1', mode: 'auto', agent: '/fleet/claude-auto' },
            state: { id: 'kid-1', status: 'created' },
          } as never,
          { type: 'session.created', data: {} },
        );
      },
    });
    const repository = childWriter(world.storage);
    world.storage.upsertConfig = async (id, transform) => {
      expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
      const config = transform(undefined) as Record<string, unknown>;
      world.docs.set(id, { config, state: { status: 'created' } });
      return config as never;
    };
    world.storage.upsertState = async () => ({}) as never;
    world.storage.append = async () => ({}) as never;
    await world.archive.subsystem.run?.();
    expect(creation).toBeDefined();
    await creation;
    expect(world.docs.has('kid-1')).toBe(true);
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
    expect(world.rows.has('lead-1')).toBe(true);
  });

  test('a keep publication during registry IO cancels that commit without a stale index removal', async () => {
    let retaining: Promise<void> | undefined;
    let once = false;
    const world = fixture({
      beforePersist: () => {
        if (once) return;
        once = true;
        retaining = world.storage.retainSession(parseSessionId('lead-1'));
      },
    });
    await world.archive.subsystem.run?.();
    await retaining;
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
    expect(world.rows.has('lead-1')).toBe(true);
  });

  test('retaining an archived child restores the child, its lead and both live index rows idempotently', async () => {
    const world = fixture({
      docs: new Map([
        ['lead-1', ended()],
        ['kid-1', ended('lead-1')],
      ]),
    });
    await world.archive.subsystem.run?.();
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(true);
    await world.storage.retainSession(parseSessionId('kid-1'));
    await world.storage.retainSession(parseSessionId('kid-1'));
    expect(world.storage.archivedCount()).toBe(0);
    expect([...world.rows.keys()].sort()).toEqual(['kid-1', 'lead-1']);
  });

  test('a config writer queued during registry IO completes and restores membership after the gates are released', async () => {
    let written: Promise<void> | undefined;
    let once = false;
    const world = fixture({
      beforePersist: () => {
        if (once) return;
        once = true;
        written = world.storage.writeConfig(parseSessionId('lead-1'), { mode: 'auto' });
      },
    });
    const documents = world.storage as unknown as {
      assertJournalKept(id: string): Promise<void>;
      writeDocument(kind: string, id: string, value: unknown): Promise<void>;
    };
    documents.assertJournalKept = async () => {};
    documents.writeDocument = async () => {};
    await world.archive.subsystem.run?.();
    await written;
    expect(written).toBeDefined();
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
    expect(world.rows.has('lead-1')).toBe(true);
  });

  test('simultaneous retentions of unrelated archived sessions preserve both registry removals', async () => {
    const world = fixture({
      docs: new Map([
        ['lead-1', ended()],
        ['other-1', ended()],
      ]),
    });
    await world.archive.subsystem.run?.();
    await Promise.all(['lead-1', 'other-1'].map(async id => await world.storage.retainSession(parseSessionId(id))));
    expect(world.storage.archivedCount()).toBe(0);
    expect([...world.rows.keys()].sort()).toEqual(['lead-1', 'other-1']);
  });

  test('a pin added while registry IO is pending keeps its session live', async () => {
    const world = fixture({
      beforePersist: (_docs, pins) => {
        pins.set('lead-1', NOW);
      },
    });
    await world.archive.subsystem.run?.();
    expect(world.pins.has('lead-1')).toBe(true);
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
  });

  for (const signal of ['card', 'agenda'] as const) {
    test(`an already open ${signal} keeps its session live (control)`, async () => {
      const world = fixture(signal === 'card' ? { openCard: () => true } : { openAgenda: () => true });
      await world.archive.subsystem.run?.();
      expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
    });

    test(`a late open ${signal} keeps its session live`, async () => {
      let open = false;
      const world = fixture({
        beforePersist: () => {
          open = true;
        },
        ...(signal === 'card' ? { openCard: () => open } : { openAgenda: () => open }),
      });
      await world.archive.subsystem.run?.();
      expect(open).toBe(true);
      expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
    });
  }

  test('an archive remains recoverable by the normal write revival primitive', async () => {
    const world = fixture();
    await world.archive.subsystem.run?.();
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(true);
    const internal = world.storage as unknown as { reviveIfArchived(id: string): Promise<void> };
    await internal.reviveIfArchived('lead-1');
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
  });

  test('a revival queued on a held lane completes after the finite archive pass', async () => {
    let queued: Promise<void> | undefined;
    let once = false;
    const world = fixture({
      beforePersist: () => {
        if (once) return;
        once = true;
        const internal = world.storage as unknown as { reviveIfArchived(id: string): Promise<void> };
        queued = world.serial.run('lead-1', () => internal.reviveIfArchived('lead-1'));
      },
    });
    await world.archive.subsystem.run?.();
    expect(queued).toBeDefined();
    await queued;
    expect(world.storage.isArchived(parseSessionId('lead-1'))).toBe(false);
  });
  for (const sweep of ['reconcile', 'rebuildIndex'] as const) {
    for (const held of [false, true]) {
      test(`successful retention ${held ? 'inside a board hold' : 'without document lanes'} keeps its row during ${sweep}`, async () => {
        // Arrange: the fixture's state port holds only the documents; no real IO occurs.
        const persisting = deferred();
        const finish = deferred();
        let pause = false;
        const world = fixture({
          beforePersist: async () => {
            if (!pause) return;
            persisting.resolve();
            await finish.promise;
          },
        });
        const id = parseSessionId('lead-1');
        await world.archive.subsystem.run?.();
        const internal = world.storage as unknown as {
          index: {
            listSessions(): readonly unknown[];
            storedSessions(): readonly unknown[];
            refreshChanged(
              rows: readonly { readonly session: Parameters<typeof world.rows.set>[1] }[],
            ): readonly string[];
            countEvents(): number;
            replaceAll(plan: { sessions: readonly Parameters<typeof world.rows.set>[1][] }): void;
          };
          serial: { runExclusive<T>(work: () => Promise<T>): Promise<T> };
        };
        // Use the actual index semantics: restored rows are visible immediately, even while archive membership remains.
        internal.index.listSessions = () => [...world.rows.values()];
        internal.index.storedSessions = () => [...world.rows.values()];
        internal.index.refreshChanged = rows => {
          for (const { session } of rows) world.rows.set(session.id, session);
          return rows.map(({ session }) => session.id);
        };
        internal.index.countEvents = () => 0;
        internal.index.replaceAll = plan => {
          world.rows.clear();
          for (const session of plan.sessions) world.rows.set(session.id, session);
        };
        internal.serial.runExclusive = world.serial.runExclusive.bind(world.serial);
        pause = true;
        // Act: retention has built the live row and is now persisting removal of archive membership.
        const retaining = held
          ? world.storage.holdSessions([id], () => world.storage.retainSession(id))
          : world.storage.retainSession(id);
        await persisting.promise;
        expect(world.rows.has(id)).toBe(true);
        // The flag goes first (it is what the database commits), so the sweep sees a live session, never a half-archived one.
        expect(world.storage.isArchived(id)).toBe(false);
        try {
          // Actual collectObservations skips archived dirs; actual reconciliation forgets the apparent stale live row.
          const reconciling = world.storage[sweep]();
          await new Promise<void>(resolve => setImmediate(resolve));
          finish.resolve();
          const [, reconciled] = await Promise.all([retaining, reconciling]);
          expect(reconciled.problems).toEqual([]);
        } finally {
          finish.resolve();
          await retaining;
        }
        // Assert: a successful keep must leave the session live after both operations settle.
        expect(world.storage.isArchived(id)).toBe(false);
        expect(world.rows.has(id)).toBe(true);
      });
    }
  }
}

interface ChildRecord {
  readonly config: { readonly id: string; readonly parent?: string } & Readonly<Record<string, unknown>>;
  readonly state: Readonly<Record<string, unknown>>;
}

/**
 * A child's documents written the way the live create path does (SessionFiles): under its parent's archive gate
 * (`publishChild`), config first, then state, then the creation event.
 */
export const childWriter = (
  storage: Pick<DaemonStorage, 'upsertConfig' | 'upsertState' | 'append' | 'publishChild'>,
) => ({
  write: async (record: ChildRecord, event: { readonly type: string; readonly data: unknown }): Promise<void> => {
    const id = parseSessionId(record.config.id);
    const work = async (): Promise<void> => {
      await storage.upsertConfig(id, () => record.config);
      await storage.upsertState(id, () => record.state);
      await storage.append(id, event.type, event.data);
    };
    if (record.config.parent === undefined) return await work();
    await storage.publishChild(parseSessionId(record.config.parent), work);
  },
});
