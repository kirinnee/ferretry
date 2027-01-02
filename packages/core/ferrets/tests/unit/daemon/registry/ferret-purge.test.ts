import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  FerretCauseFiles,
  FerretDetailsFile,
  FerretFiles,
  FerretLaunchEnvironmentFiles,
  FerretLaunchSecretFiles,
  FerretLaunchBasisFiles,
  FerretLaunchRecordFiles,
  FerretRulesReadFiles,
  FerretOwnerStopFiles,
  FerretPinsFile,
  FerretSummaryFiles,
  FerretWaitFiles,
  MoveInflightFiles,
  type FerretId,
  type FerretRecord,
} from '../../../../contract/index.ts';
import { SessionPurgedError } from '../../../../daemon/adapters/storage/session-storage-errors.ts';
import { DaemonStorage } from '../../../../daemon/adapters/storage/session-storage.ts';
import { lineageArchive } from '../../../../daemon/lib/registry/archive-membership.ts';
import { archivedAccess } from '../../../../daemon/lib/registry/archived-access.ts';
import {
  archivedRecordReader,
  archivedSummaryReader,
  ferretReviver,
} from '../../../../daemon/lib/registry/ferret-disk.ts';
import { ferretRemover } from '../../../../daemon/lib/registry/ferret-purge.ts';
import { loadRoster } from '../../../../daemon/lib/registry/roster-load.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { LineageIndex, type LineageRow } from '../../../../daemon/lib/registry/lineage-index.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { ferretFileRemover } from '../../../../daemon/modules/purge.ts';
import { lineagePage } from '../../../support/daemon/lineage-fakes.ts';
import { RecordingLog, SESSION_STORE_FILES, sessionConfig, sessionState } from '../../../support/daemon/storage.ts';

const T0 = Date.parse('2026-11-06T12:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const fid = (id: string) => id as FerretId;

const ALL_FILES = [
  ...SESSION_STORE_FILES,
  FerretFiles,
  FerretCauseFiles,
  FerretOwnerStopFiles,
  FerretPinsFile,
  FerretDetailsFile,
  FerretSummaryFiles,
  FerretLaunchEnvironmentFiles,
  FerretLaunchBasisFiles,
  FerretLaunchRecordFiles,
  FerretRulesReadFiles,
  FerretLaunchSecretFiles,
  FerretWaitFiles,
  MoveInflightFiles,
] as const;

/** A sessions root that records what it was asked to remove and holds the ferrets' session folders. */
function fakeRoots(folders: Set<string>, removed: string[]) {
  return {
    // One handle per ferret, as the kernel hands it out: its own folder is `resolve('.')`.
    root: (_name: string, scope?: { readonly subfolder?: string }) =>
      ({
        resolve: (relative: string) => ({
          ok: true as const,
          value: relative === '.' ? (scope?.subfolder ?? '') : relative,
        }),
        ensurePrivateDirectory: async (path: string) => void folders.add(path),
        remove: async (path: string) => {
          removed.push(path);
          folders.delete(path);
        },
      }) as never,
  };
}

async function world(ids: readonly string[]) {
  const folder = new MemoryStateFolder();
  const state: StatePort = folder.port(ALL_FILES);
  const lineage = new LineageIndex();
  const flushes = { ok: true, count: 0 };
  const storage = new DaemonStorage(
    state,
    { now: () => iso(T0) },
    new RecordingLog(),
    undefined,
    undefined,
    undefined,
    lineageArchive(lineage, async () => true),
  );
  const folders = new Set<string>();
  const removedFolders: string[] = [];
  const ended = iso(T0 - 100 * HOUR);
  for (const id of ids) {
    await storage.writeConfig(
      parseSessionId(id),
      sessionConfig(id, { mode: 'auto', createdAt: ended, updatedAt: ended }),
    );
    await storage.writeState(parseSessionId(id), sessionState(id, { status: 'stopped', finishedAt: ended }));
    await storage.appendHistory(parseSessionId(id), 'note', { text: 'hello' });
    lineage.set({
      id: fid(id),
      mode: 'auto',
      state: 'stopped',
      createdAtMs: 0,
      endedAtMs: T0 - 100 * HOUR,
      archived: true,
    });
    folders.add(id);
  }
  storage.setPurgedCheck(id => lineage.isPurged(String(id) as FerretId));
  const remover = (
    inUse: (id: FerretId) => Promise<string | undefined> = async () => undefined,
    held = (_id: FerretId) => false,
    kept = (_id: FerretId) => false,
    openItem?: (id: FerretId) => Promise<boolean>,
  ) =>
    ferretRemover({
      lineage,
      flush: async () => {
        flushes.count += 1;
        return flushes.ok;
      },
      inLane: async (id, work) => await storage.inLane(parseSessionId(id), work),
      held,
      inUse,
      kept,
      ...(openItem === undefined ? {} : { openItem }),
      removeFiles: ferretFileRemover({
        state,
        roots: fakeRoots(folders, removedFolders),
      }),
      warn: () => undefined,
    });
  const filesOf = (id: string) => [...folder.files.keys()].filter(path => path.includes(id));
  return { storage, folder, lineage, folders, removedFolders, flushes, remover, filesOf };
}

describe('the ferret purge: checks first, tombstone before any file, then the files', () => {
  test('an archived, idle ferret is removed: its documents and its session folder are gone, the lineage row stays', async () => {
    const w = await world(['aa-1']);
    expect(w.filesOf('aa-1').length).toBeGreaterThan(0);
    expect(await w.remover()('aa-1')).toEqual({ done: true });
    expect(w.filesOf('aa-1')).toEqual([]);
    expect(w.removedFolders).toEqual(['aa-1']);
    expect(w.lineage.get(fid('aa-1'))).toMatchObject({ archived: true, purge: 'done' });
    // Asked again, it is already gone: it is NOT counted as deleted a second time, and nothing more is removed.
    expect(await w.remover()('aa-1')).toMatchObject({ done: false, why: 'gone' });
    expect(w.removedFolders).toEqual(['aa-1']);
  });

  test('a ferret that is not archived is refused not_archived and nothing is touched', async () => {
    const w = await world(['aa-1']);
    w.lineage.setArchived(fid('aa-1'), false);
    const before = w.filesOf('aa-1');
    expect(await w.remover()('aa-1')).toMatchObject({ done: false, why: 'not_archived' });
    expect(w.filesOf('aa-1')).toEqual(before);
    expect(w.lineage.get(fid('aa-1'))?.purge).toBeUndefined();
  });

  test('a record held in memory (a revived ferret) is refused not_archived, even if the row still says archived', async () => {
    const w = await world(['aa-1']);
    expect(
      await w.remover(
        async () => undefined,
        () => true,
      )('aa-1'),
    ).toMatchObject({ done: false, why: 'not_archived' });
    expect(w.filesOf('aa-1').length).toBeGreaterThan(0);
  });

  test('a ferret with an unfinished send is refused in_use with the sentence, and nothing is touched', async () => {
    const w = await world(['aa-1']);
    const outcome = await w.remover(async () => 'a send into its terminal was begun and never settled')('aa-1');
    expect(outcome).toMatchObject({ done: false, why: 'in_use' });
    expect((outcome as { sentence: string }).sentence).toContain('never settled');
    expect(w.filesOf('aa-1').length).toBeGreaterThan(0);
    expect(w.lineage.get(fid('aa-1'))?.purge).toBeUndefined();
  });

  test('with an item that waits for the owner it is not deleted by itself; by hand it is, and a list that cannot be read deletes nothing', async () => {
    const w = await world(['aa-1']);
    const withItem = (openItem: () => Promise<boolean>) => w.remover(undefined, undefined, undefined, openItem);
    expect(await withItem(async () => true)('aa-1', true)).toEqual({
      done: false,
      why: 'in_use',
      sentence: 'ferret aa-1 is kept: an item of it waits for you',
    });
    await expect(withItem(async () => await Promise.reject(new Error('unread')))('aa-1', true)).rejects.toThrow(
      'unread',
    );
    expect(w.lineage.get(fid('aa-1'))?.purge).toBeUndefined();
    expect(w.filesOf('aa-1').length).toBeGreaterThan(0);
    expect(await withItem(async () => true)('aa-1')).toEqual({ done: true });
    const answered = await world(['aa-2']);
    expect(await answered.remover(undefined, undefined, undefined, async () => false)('aa-2', true)).toEqual({
      done: true,
    });
  });

  test('an unknown ferret is gone', async () => {
    const w = await world([]);
    expect(await w.remover()('ghost')).toMatchObject({ done: false, why: 'gone' });
  });

  test('a tombstone that cannot be committed is un-written and refused: no file is removed', async () => {
    const w = await world(['aa-1']);
    w.flushes.ok = false;
    expect(await w.remover()('aa-1')).toMatchObject({ done: false, why: 'refused' });
    expect(w.lineage.get(fid('aa-1'))?.purge).toBeUndefined();
    expect(w.filesOf('aa-1').length).toBeGreaterThan(0);
    expect(w.removedFolders).toEqual([]);
  });

  test('a Keep pressed while the last checks run still saves it; once its deletion has begun, Keep no longer holds it', async () => {
    const w = await world(['aa-1', 'aa-2']);
    let kept = false;
    const pressed = w.remover(
      async () => {
        kept = true;
        return undefined;
      },
      undefined,
      () => kept,
    );
    expect(await pressed('aa-1')).toMatchObject({
      done: false,
      why: 'in_use',
      sentence: expect.stringContaining('you chose to keep it'),
    });
    expect(w.lineage.get(fid('aa-1'))?.purge).toBeUndefined();
    expect(w.filesOf('aa-1').length).toBeGreaterThan(0);
    w.lineage.setPurge(fid('aa-2'), 'started');
    expect(await w.remover(undefined, undefined, () => true)('aa-2')).toEqual({ done: true });
  });

  test('the tombstone is committed BEFORE the first file goes', async () => {
    const w = await world(['aa-1']);
    const order: string[] = [];
    const base = w.remover;
    let committedAt = -1;
    const remover = ferretRemover({
      lineage: w.lineage,
      flush: async () => {
        order.push(`flush:${String(w.lineage.get(fid('aa-1'))?.purge)}`);
        committedAt = order.length;
        return true;
      },
      inLane: async (id, work) => await w.storage.inLane(parseSessionId(id), work),
      held: () => false,
      inUse: async () => undefined,
      kept: () => false,
      removeFiles: async () => {
        order.push('files');
      },
      warn: () => undefined,
    });
    void base;
    await remover('aa-1');
    expect(order).toEqual(['flush:started', 'files', 'flush:done']);
    expect(committedAt).toBe(3);
  });

  test('a crash after the tombstone leaves `started`, and the next removal finishes it without the first checks', async () => {
    const w = await world(['aa-1']);
    let broken = true;
    const flaky = ferretRemover({
      lineage: w.lineage,
      flush: async () => true,
      inLane: async (id, work) => await w.storage.inLane(parseSessionId(id), work),
      held: () => false,
      inUse: async () => undefined,
      kept: () => false,
      removeFiles: async id => {
        if (broken) throw new Error('disk fault');
        await ferretFileRemover({
          state: w.folder.port(ALL_FILES),
          roots: fakeRoots(w.folders, w.removedFolders),
        })(id);
      },
      warn: () => undefined,
    });
    expect(await flaky('aa-1')).toMatchObject({ done: false, why: 'refused' });
    expect(w.lineage.get(fid('aa-1'))?.purge).toBe('started');
    // `in_use` is not asked again once the tombstone stands: the ferret is already gone for every caller.
    broken = false;
    const retry = ferretRemover({
      lineage: w.lineage,
      flush: async () => true,
      inLane: async (id, work) => await w.storage.inLane(parseSessionId(id), work),
      held: () => false,
      inUse: async () => 'must not be asked',
      kept: () => true,
      removeFiles: ferretFileRemover({
        state: w.folder.port(ALL_FILES),
        roots: fakeRoots(w.folders, w.removedFolders),
      }),
      warn: () => undefined,
    });
    expect(await retry('aa-1')).toEqual({ done: true });
    expect(w.filesOf('aa-1')).toEqual([]);
    expect(w.lineage.get(fid('aa-1'))?.purge).toBe('done');
  });

  test('a `started` tombstone whose ferret is HELD (resumed during a lineage outage) removes nothing: in_use, the tombstone stays for a later pass (CORE-79)', async () => {
    const w = await world(['aa-1']);
    w.lineage.setPurge(fid('aa-1'), 'started');
    let held = true;
    const removed: string[] = [];
    const remover = ferretRemover({
      lineage: w.lineage,
      flush: async () => true,
      inLane: async (id, work) => await w.storage.inLane(parseSessionId(id), work),
      held: () => held,
      inUse: async () => 'must not be asked',
      kept: () => true,
      removeFiles: async id => void removed.push(id),
      warn: () => undefined,
    });
    expect(await remover('aa-1')).toMatchObject({ done: false, why: 'in_use' });
    expect(removed).toEqual([]);
    expect(w.lineage.get(fid('aa-1'))?.purge).toBe('started');
    // Once the ferret is no longer held, the same tombstone is finished.
    held = false;
    expect(await remover('aa-1')).toEqual({ done: true });
    expect(removed).toEqual(['aa-1']);
    expect(w.lineage.get(fid('aa-1'))?.purge).toBe('done');
  });
});

describe('N4: a purge whose done-commit fails is not counted as deleted', () => {
  test('the files are gone, the outcome is gone (not done), and the next pass commits it again', async () => {
    const w = await world(['aa-1']);
    let fail = false;
    const remover = ferretRemover({
      lineage: w.lineage,
      flush: async () => {
        // the tombstone commits; the done-commit does not
        fail = w.lineage.get(fid('aa-1'))?.purge === 'done';
        return !fail;
      },
      inLane: async (id, work) => await w.storage.inLane(parseSessionId(id), work),
      held: () => false,
      inUse: async () => undefined,
      kept: () => false,
      removeFiles: ferretFileRemover({
        state: w.folder.port(ALL_FILES),
        roots: fakeRoots(w.folders, w.removedFolders),
      }),
      warn: () => undefined,
    });
    expect(await remover('aa-1')).toMatchObject({ done: false, why: 'gone' });
    expect(w.filesOf('aa-1')).toEqual([]);
    expect(await remover('aa-1')).toMatchObject({ done: false, why: 'gone' });
  });
});

describe('N5: a ferret a purge began on is not offered', () => {
  test('the archived summary reader answers nothing for it, and the archive address does not resolve it', async () => {
    const w = await raceWorld({ wireRetained: false });
    const reader = archivedSummaryReader(w.state, w.registry);
    expect(await reader(fid(w.id))).toBeDefined();
    w.registry.lineage.setPurge(fid(w.id), 'started');
    expect(await reader(fid(w.id))).toBeUndefined();
    const access = archivedAccess({
      registry: w.registry,
      archive: { addressed: () => [{ id: w.id, name: 'aa-1' }] },
      retain: async () => undefined,
      revive: async () => false,
    });
    expect(access.resolve('aa-1')).toEqual({ kind: 'unknown' });
  });
});

describe('an archived ferret’s record is read by id for a read of its transcript', () => {
  test('answers the record of an archived ferret; nothing for one that is not archived or whose purge began', async () => {
    const w = await raceWorld({ wireRetained: false });
    const reader = archivedRecordReader(w.state, w.registry);
    expect((await reader(fid(w.id)))?.id).toBe(fid(w.id));
    w.registry.lineage.setArchived(fid(w.id), false);
    expect(await reader(fid(w.id))).toBeUndefined();
    w.registry.lineage.setArchived(fid(w.id), true);
    w.registry.lineage.setPurge(fid(w.id), 'started');
    expect(await reader(fid(w.id))).toBeUndefined();
  });
});

describe('M3: it removes a ferret’s own documents and its own session folder, and nothing else', () => {
  test('every state document it removes is one of the ferret’s own, by id; no config, secret or transcript file is named', async () => {
    const w = await world(['aa-1', 'bb-1']);
    // Things that must survive: another ferret, a config file, a vault secret and a harness transcript.
    w.folder.files.set('config/host.yaml', 'name: box');
    w.folder.files.set('vault/secrets/TOKEN', 'x');
    w.folder.files.set('harness/claude/projects/p/aa-1.jsonl', '{}');
    await w.remover()('aa-1');
    expect(w.folder.files.get('config/host.yaml')).toBe('name: box');
    expect(w.folder.files.get('vault/secrets/TOKEN')).toBe('x');
    expect(w.folder.files.get('harness/claude/projects/p/aa-1.jsonl')).toBe('{}');
    expect(w.filesOf('bb-1').length).toBeGreaterThan(0);
    expect(w.removedFolders).toEqual(['aa-1']);
  });
});

describe('M4: a purge racing 100 writes leaves no partial folder, and every late write fails loudly', () => {
  test('each id is either wholly present or wholly gone; writes after the tombstone throw SessionPurgedError', async () => {
    const w = await world(['aa-1']);
    const id = parseSessionId('aa-1');
    const outcomes: string[] = [];
    // The purge asks first. A write that came first would revive the archived ferret (and the purge would then answer
    // not_archived: B1 below); here the purge holds the lane, so the 100 writes meet the tombstone.
    const removal = w.remover()('aa-1');
    const writes = Array.from({ length: 100 }, (_, index) =>
      (index % 2 === 0
        ? w.storage.writeState(id, sessionState('aa-1', { status: 'stopped', finishedAt: iso(T0 + index) }))
        : w.storage.appendHistory(id, 'note', { n: index })
      ).then(
        () => outcomes.push('ok'),
        error => outcomes.push(error instanceof SessionPurgedError ? 'purged' : `other:${String(error)}`),
      ),
    );
    await Promise.all([removal, ...writes]);
    expect((await removal).done).toBe(true);
    // Whatever order the lane gave them, no write failed any other way, and none re-made a file.
    expect(outcomes.filter(outcome => outcome.startsWith('other'))).toEqual([]);
    expect(outcomes).toHaveLength(100);
    expect(w.filesOf('aa-1')).toEqual([]);
    // Every write after the tombstone fails loudly, now and later.
    await expect(w.storage.appendHistory(id, 'note', { late: true })).rejects.toBeInstanceOf(SessionPurgedError);
    await expect(w.storage.writeState(id, sessionState('aa-1', { status: 'working' }))).rejects.toBeInstanceOf(
      SessionPurgedError,
    );
    expect(w.filesOf('aa-1')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// CORE-20 r1: the purge against a revive that races it (B1), and against a crash part way through the files (B2).
// ---------------------------------------------------------------------------------------------------------------------

const ferretRecord = (id: string): FerretRecord => ({
  format: 1,
  id: fid(id),
  name: id,
  role: 'lead',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/w/${id}`,
  state: 'stopped',
  createdAt: iso(T0 - 100 * HOUR) as never,
  stateAt: iso(T0 - 100 * HOUR) as never,
});

/** The lineage database as a map: the durable half the boot reads back, and what the sink writes through. */
function fakeDatabase() {
  const rows = new Map<string, LineageRow>();
  return {
    rows,
    sink: {
      upsert: (row: LineageRow) => void rows.set(row.id, row),
      remove: (id: FerretId) => void rows.delete(id),
    },
    store: {
      page: async (after: string | undefined, limit: number) =>
        lineagePage(
          [...rows.values()]
            .filter(row => after === undefined || row.id > after)
            .sort((a, b) => a.id.localeCompare(b.id))
            .slice(0, limit),
        ),
    },
  };
}

/** One ferret archived in BOTH halves, with its documents on disk, and every door the revive and the purge use. */
async function raceWorld(options: { wireRetained: boolean; failRemoveAt?: number }) {
  const folder = new MemoryStateFolder();
  const base: StatePort = folder.port(ALL_FILES);
  const gate = { held: false, release: () => undefined as void, reached: Promise.withResolvers<void>() };
  let removes = 0;
  const state: StatePort = {
    ...base,
    read: (async (file: never, name?: string) => {
      if (file === (FerretFiles as never) && gate.held) {
        gate.reached.resolve();
        await new Promise<void>(resolve => (gate.release = resolve as never));
      }
      return await (base.read as (f: unknown, n?: string) => Promise<unknown>)(file, name);
    }) as never,
    remove: (async (file: never, name?: string) => {
      removes += 1;
      if (options.failRemoveAt !== undefined && removes === options.failRemoveAt) throw new Error('disk fault');
      return await (base.remove as (f: unknown, n?: string) => Promise<unknown>)(file, name);
    }) as never,
  };
  const database = fakeDatabase();
  const registry = new FerretRegistry();
  registry.lineage.attach(database.sink);
  const storage = new DaemonStorage(
    base,
    { now: () => iso(T0) },
    new RecordingLog(),
    undefined,
    undefined,
    undefined,
    lineageArchive(registry.lineage, async () => true),
  );
  const id = 'aa-1';
  const ended = iso(T0 - 100 * HOUR);
  await storage.writeConfig(
    parseSessionId(id),
    sessionConfig(id, { mode: 'auto', createdAt: ended, updatedAt: ended }),
  );
  await storage.writeState(parseSessionId(id), sessionState(id, { status: 'stopped', finishedAt: ended }));
  await storage.appendHistory(parseSessionId(id), 'note', { text: 'hello' });
  await base.write(FerretFiles, ferretRecord(id), id);
  await base.write(FerretDetailsFile, { title: 'x' } as never, id);
  registry.put(ferretRecord(id));
  registry.evict(fid(id));
  registry.lineage.setArchived(fid(id), true);
  storage.dropArchivedRows();
  storage.setPurgedCheck(each => registry.lineage.isPurged(String(each) as FerretId));
  const revive = ferretReviver(state, registry);
  if (options.wireRetained)
    storage.onRetained(async ids => {
      for (const each of ids) await revive(each as unknown as FerretId);
    });
  const access = archivedAccess({
    registry,
    archive: { addressed: () => [] },
    retain: async ferret => await storage.retainSession(parseSessionId(ferret)),
    revive,
  });
  const folders = new Set<string>([id]);
  const removedFolders: string[] = [];
  const remove = ferretRemover({
    lineage: registry.lineage,
    flush: async () => true,
    inLane: async (ferret, work) => await storage.inLane(parseSessionId(ferret), work),
    held: ferret => registry.get(ferret) !== undefined,
    inUse: async () => undefined,
    kept: () => false,
    removeFiles: ferretFileRemover({
      state,
      roots: fakeRoots(folders, removedFolders),
    }),
    warn: () => undefined,
  });
  const files = () => [...folder.files.keys()].filter(path => path.includes(id));
  return { folder, state, storage, registry, database, gate, access, remove, files, folders, removedFolders, id };
}

describe('B1: a write that revives an archived ferret and a purge never mix', () => {
  for (const wireRetained of [true, false]) {
    test(`reviveForWrite racing remove (retained hook ${wireRetained ? 'wired' : 'not wired'}): either not_archived with the ferret held and its files whole, or 410 with nothing held`, async () => {
      const w = await raceWorld({ wireRetained });
      w.gate.held = true;
      const writing = w.access.reviveForWrite(fid(w.id), 'POST').then(
        () => 'revived' as const,
        (error: { status?: number }) => `error:${String(error.status)}`,
      );
      await w.gate.reached.promise;
      const outcome = await w.remove(w.id);
      w.gate.held = false;
      w.gate.release();
      const written = await writing;
      if (outcome.done === false) {
        expect(outcome).toMatchObject({ why: 'not_archived' });
        expect(written).toBe('revived');
        expect(w.registry.get(fid(w.id))).toBeDefined();
        expect(w.files().length).toBeGreaterThan(0);
        expect(w.registry.lineage.isPurged(fid(w.id))).toBe(false);
      } else {
        expect(written).toBe('error:410');
        expect(w.registry.get(fid(w.id))).toBeUndefined();
        expect(w.registry.lineage.isPurged(fid(w.id))).toBe(true);
        expect(w.database.rows.get(w.id)?.purge).toBeDefined();
      }
    });
  }

  test('a put of the same ferret never clears the tombstone, in memory or in the database', async () => {
    const w = await raceWorld({ wireRetained: false });
    expect((await w.remove(w.id)).done).toBe(true);
    w.registry.put(ferretRecord(w.id));
    expect(w.registry.lineage.isPurged(fid(w.id))).toBe(true);
    expect(w.database.rows.get(w.id)).toMatchObject({ archived: true, purge: 'done' });
  });
});

describe('B2: a crash part way through the files is finished after a reboot, and a tombstone survives it', () => {
  const reboot = async (w: Awaited<ReturnType<typeof raceWorld>>) => {
    const registry = new FerretRegistry();
    const roster = await loadRoster({
      state: w.state as never,
      registry,
      store: w.database.store,
      attach: index => index.attach(w.database.sink),
      hold: () => undefined,
      log: { warn: () => undefined },
    });
    return { registry, roster };
  };

  test('state.remove throws on the 2nd document: the reboot holds nothing, the next pass finishes it', async () => {
    const w = await raceWorld({ wireRetained: false, failRemoveAt: 2 });
    expect(await w.remove(w.id)).toMatchObject({ done: false, why: 'refused' });
    expect(w.database.rows.get(w.id)?.purge).toBe('started');
    const { registry } = await reboot(w);
    expect(registry.get(fid(w.id))).toBeUndefined();
    expect(registry.lineage.isPurged(fid(w.id))).toBe(true);
    expect(w.database.rows.get(w.id)?.purge).toBe('started');
    const again = ferretRemover({
      lineage: registry.lineage,
      flush: async () => true,
      inLane: async (ferret, work) => await w.storage.inLane(parseSessionId(ferret), work),
      held: ferret => registry.get(ferret) !== undefined,
      inUse: async () => 'must not be asked',
      kept: () => true,
      removeFiles: ferretFileRemover({
        state: w.state,
        roots: fakeRoots(w.folders, w.removedFolders),
      }),
      warn: () => undefined,
    });
    expect(await again(w.id)).toEqual({ done: true });
    expect(w.files()).toEqual([]);
    expect(registry.lineage.get(fid(w.id))?.purge).toBe('done');
    expect(w.database.rows.get(w.id)?.purge).toBe('done');
  });

  test('a reboot after a clean purge still knows the id is purged (410), and the row is not forgotten', async () => {
    const w = await raceWorld({ wireRetained: false });
    expect((await w.remove(w.id)).done).toBe(true);
    // A purged ferret is no longer archived (its tombstone shares the row): the DATABASE says there is a row.
    expect(w.storage.archivedCount()).toBe(0);
    const { registry } = await reboot(w);
    expect(registry.lineage.isPurged(fid(w.id))).toBe(true);
    expect(w.database.rows.get(w.id)?.purge).toBe('done');
  });
});
