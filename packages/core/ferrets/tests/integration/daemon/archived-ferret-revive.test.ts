/**
 * AN ARCHIVED FERRET'S RECORD IS READ BY ID, AND A WRITE BRINGS IT BACK (CORE-21).
 *
 * Real session storage (its archive record is the registry's lineage index, its `retainSession`), the real registry, the real reviver and archived-summary
 * reader, over an in-memory state folder: the pieces `index.ts` wires together.
 */
import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import {
  FerretDetailsFile,
  FerretFiles,
  type FerretId,
  type FerretRecord,
  FerretLoopRunFiles,
  FerretWaitFiles,
} from '../../../contract/index.ts';
import { T0 as CONTRACT_T0 } from '../../../contract/testing/index.ts';
import { archivedSummaryReader, ferretReviver } from '../../../daemon/lib/registry/ferret-disk.ts';
import { ferretsAgendaContext } from '../../../daemon/modules/agenda-context.ts';
import { FerretRegistry } from '../../../daemon/lib/registry/registry.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { memoryStorage, sessionConfig, sessionState } from '../../support/daemon/storage.ts';

const LEAD = 'lead-1' as FerretId;
const KID = 'kid-1' as FerretId;

const record = (id: FerretId, parent?: FerretId): FerretRecord => ({
  format: 1,
  id,
  name: id,
  ...(parent === undefined ? {} : { parent }),
  role: parent === undefined ? 'lead' : 'helper',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'stopped',
  createdAt: CONTRACT_T0,
  stateAt: instantFromEpochMs(Date.parse('2026-11-01T00:00:00.000Z')),
});

async function world() {
  const registry = new FerretRegistry();
  const { storage, folder } = await memoryStorage({ folder: new MemoryStateFolder(), lineage: registry.lineage });
  const files = folder.port([FerretFiles, FerretDetailsFile, FerretWaitFiles, FerretLoopRunFiles]);
  for (const each of [record(LEAD), record(KID, LEAD)]) {
    await files.write(FerretFiles, each, each.id);
    await files.write(FerretDetailsFile, { title: `title of ${each.id}` } as never, each.id);
    registry.put(each);
    const id = parseSessionId(each.id);
    await storage.writeConfig(
      id,
      sessionConfig(id, { mode: 'auto', ...(each.parent === undefined ? {} : { parent: each.parent }) }),
    );
    await storage.writeState(id, sessionState(id, { status: 'completed', finishedAt: '2026-11-01T00:00:00.000Z' }));
    await storage.append(id, 'session.created', { n: 1 });
  }
  const revive = ferretReviver(files, registry);
  const revived: string[] = [];
  storage.onRetained(async ids => {
    for (const each of ids) {
      revived.push(each);
      await revive(each as unknown as FerretId);
    }
  });
  return { storage, registry, files, revive, revived, read: archivedSummaryReader(files, registry) };
}

/** What `archive.feature.ts` does once the storage and the index committed. */
const archive = async (w: Awaited<ReturnType<typeof world>>, ids: readonly FerretId[]) => {
  await w.storage.archiveSessions(ids.map(parseSessionId), async () => ({}));
  for (const id of ids) w.registry.evict(id);
};

describe('an archived ferret', () => {
  test('is read by id from its own documents; the read does not bring it back', async () => {
    const w = await world();
    await archive(w, [KID, LEAD]);
    expect(w.registry.get(LEAD)).toBeUndefined();

    const summary = await w.read(LEAD);

    expect(summary?.id).toBe(LEAD);
    expect(summary?.title).toBe(`title of ${LEAD}`);
    expect(summary?.state).toBe('stopped');
    expect(w.registry.get(LEAD)).toBeUndefined();
    expect(w.storage.isArchived(parseSessionId(LEAD))).toBe(true);
    expect(w.revived).toEqual([]);
  });

  test('a ferret that is not archived is the registry’s to answer, not the disk reader’s', async () => {
    const w = await world();
    expect(await w.read(LEAD)).toBeUndefined();
  });

  test('is addressed by its id or its agent name while it is out of memory', async () => {
    const w = await world();
    await w.storage.archiveSessions([parseSessionId(KID)], async () => ({ name: 'Mika' }));
    expect(w.storage.archivedAddressed(KID)).toEqual([{ id: parseSessionId(KID), name: 'Mika' }]);
    expect(w.storage.archivedAddressed('mika')).toEqual([{ id: parseSessionId(KID), name: 'Mika' }]);
    expect(w.storage.archivedAddressed('nobody')).toEqual([]);
  });

  test('a WRITE brings its record back, and the lead it needs comes with it', async () => {
    const w = await world();
    await archive(w, [KID, LEAD]);

    // A write to the helper: storage retains its whole lineage and tells Ferrets which ferrets came back.
    await w.storage.append(parseSessionId(KID), 'session.note', { n: 2 });

    expect(w.revived.sort()).toEqual([KID, LEAD].sort());
    expect(w.registry.get(KID)?.state).toBe('stopped');
    expect(w.registry.get(LEAD)).toBeDefined();
    expect(w.registry.lineage.isArchived(LEAD)).toBe(false);
    expect(w.storage.isArchived(parseSessionId(KID))).toBe(false);
    // Its details came back with it.
    expect(w.registry.detailsOf(KID)?.title).toBe(`title of ${KID}`);
  });

  test('two writers racing to bring one back read it once', async () => {
    const w = await world();
    await archive(w, [KID]);
    let reads = 0;
    const counting = {
      read: async (...args: Parameters<typeof w.files.read>) => {
        if (args[0] === FerretFiles) reads += 1;
        return await w.files.read(...args);
      },
    };
    const revive = ferretReviver(counting as never, w.registry);
    expect(await Promise.all([revive(KID), revive(KID), revive(KID)])).toEqual([true, true, true]);
    expect(reads).toBe(1);
  });

  test('an id nobody ever started is not revived', async () => {
    const w = await world();
    expect(await w.revive('ghost' as FerretId)).toBe(false);
  });
});

describe('a retain that lands in the purge window (CORE-20 R1)', () => {
  test('a purged id is not put back in the live index, and its archive membership is still dropped', async () => {
    const w = await world();
    await archive(w, [KID, LEAD]);
    w.storage.setPurgedCheck(id => id === parseSessionId(LEAD));
    await w.storage.retainSession(parseSessionId(KID));
    const listed = w.storage.listSessions().map(row => String(row.id));
    expect(listed).toContain(KID);
    expect(listed).not.toContain(LEAD);
    expect(w.storage.isArchived(parseSessionId(LEAD))).toBe(false);
    expect(w.revived).not.toContain(LEAD);
  });

  test('a purged id alone: nothing is listed and the membership still goes', async () => {
    const w = await world();
    await archive(w, [LEAD]);
    w.storage.setPurgedCheck(() => true);
    await w.storage.retainSession(parseSessionId(LEAD));
    expect(w.storage.listSessions().map(row => String(row.id))).not.toContain(LEAD);
    expect(w.storage.isArchived(parseSessionId(LEAD))).toBe(false);
  });
});

describe('an archived ferret in the agenda context (Asks reads who started it from get)', () => {
  const stamp = (origin: 'warden' | 'human') =>
    ({
      v: 1,
      at: '2026-11-01T00:00:00.000Z',
      origin,
      ...(origin === 'warden'
        ? { warden: 'warden-1', wardenLineage: true, lineageSource: 'self_label' }
        : { wardenLineage: false, lineageSource: 'none' }),
    }) as never;

  test('is still found by get with its recorded origin, so a Warden ferret stays the Warden’s and an owner ferret is read plain', async () => {
    const w = await world();
    for (const [id, origin] of [
      [LEAD, 'human'],
      [KID, 'warden'],
    ] as const) {
      const stamped = { ...record(id), provenance: stamp(origin) };
      await w.files.write(FerretFiles, stamped, id);
      w.registry.put(stamped);
    }
    await archive(w, [KID, LEAD]);
    expect(w.registry.get(KID)).toBeUndefined();

    const ctx = ferretsAgendaContext(w.registry, async () => undefined, w.read);

    expect((await ctx.get(LEAD))?.origin).toBe('human');
    expect((await ctx.get(KID))?.origin).toBe('warden');
    expect(await ctx.has(KID)).toBe(true);
    // A read does not bring either back.
    expect(w.registry.get(KID)).toBeUndefined();
    expect(w.revived).toEqual([]);
  });
});
