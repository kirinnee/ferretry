/**
 * A SESSION THAT LEFT THE LIVE SET IS STILL THERE — AND COMES BACK WHEN SOMETHING WRITES TO IT.
 *
 * Archiving takes a session out of the index, the sessions-directory walks and the survey, and records it in the lineage
 * index (CORE-20b: the only archive record, no `archive.json`). No file moves. These pin what that promises: the live set shrinks, an archived session
 * stays readable, replayable and findable, the record survives a reopen, a write brings the session back, and a
 * session that changed since the decision is not archived (docs/session-archive.md).
 */
import { describe, it } from 'bun:test';
import type { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { FerretConfigFile, FerretStateFile } from '../../../contract/index.ts';
import { LineageIndex } from '../../../daemon/lib/registry/lineage-index.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { known, memoryStorage, sessionConfig, sessionState } from '../../support/daemon/storage.ts';

async function open(existing?: MemoryStateFolder, lineage = new LineageIndex()) {
  const { storage, folder } = await memoryStorage({ folder: existing, lineage });
  return { folder, storage, lineage };
}

const OLD = parseSessionId('old-1');
const LIVE = parseSessionId('live-1');

async function seeded() {
  const opened = await open();
  for (const [id, status] of [
    [OLD, 'completed'],
    [LIVE, 'running'],
  ] as const) {
    known(opened.lineage, id);
    await opened.storage.writeConfig(id, sessionConfig(id, { mode: 'auto' }));
    await opened.storage.writeState(id, sessionState(id, { status, finishedAt: '2026-11-01T00:00:00.000Z' }));
    await opened.storage.append(id, 'session.created', { n: 1 });
    await opened.storage.append(id, 'session.note', { n: 2 });
  }
  return opened;
}

const always = async (): Promise<{ name?: string }> => ({});

describe('archiving a session in storage', () => {
  it('should take the session out of the live list and the survey, and leave its files where they were', async () => {
    const { storage, folder } = await seeded();

    const left = await storage.archiveSessions([OLD], always);

    should(left).deepEqual([OLD]);
    should(storage.listSessions().map(session => session.id)).deepEqual([LIVE]);
    should((await storage.surveySessionDirectories()).map(session => session.id)).deepEqual([LIVE]);
    should(storage.archivedCount()).equal(1);
    should(storage.isArchived(OLD)).be.true();
    should(folder.raw(FerretConfigFile, OLD)).not.be.undefined();
    should(folder.raw(FerretStateFile, OLD)).not.be.undefined();
  });

  it('should still find the session, read its documents and replay its journal', async () => {
    const { storage } = await seeded();
    await storage.archiveSessions([OLD], always);

    const found = storage.findSession(OLD);
    const state = await storage.readState(OLD);
    const config = await storage.readConfig(OLD);
    const page = await storage.replay(OLD);

    should(found?.id).equal(OLD);
    should(found?.lastSequence).equal(2);
    should((state as Record<string, unknown>).status).equal('completed');
    should((config as Record<string, unknown>).mode).equal('auto');
    should(page.events.map(event => event.type)).deepEqual(['session.created', 'session.note']);
    should(page.hasMore).be.false();
    should((await storage.replay(OLD, 1)).events.map(event => event.sequence)).deepEqual([2]);
  });

  it('should list the archived sessions with the instant each left', async () => {
    const { storage } = await seeded();
    await storage.archiveSessions([OLD], always);

    const [only] = storage.listArchivedSessions();

    should(only?.id).equal(OLD);
    should(typeof only?.archivedAt).equal('string');
    should(only?.name).be.undefined();
    should(only?.lastSequence).equal(2);
  });

  it('should not archive a session the check no longer vouches for', async () => {
    const { storage } = await seeded();

    const left = await storage.archiveSessions([OLD, LIVE], async id => (id === OLD ? { name: 'mika' } : undefined));

    should(left).deepEqual([OLD]);
    should(storage.listArchivedSessions()[0]?.name).equal('mika');
    should(storage.listSessions().map(session => session.id)).deepEqual([LIVE]);
    should(await storage.archiveSessions([LIVE], async () => undefined)).deepEqual([]);
    should(storage.archivedCount()).equal(1);
  });

  it('should archive nothing for an id the index does not hold, and nothing twice', async () => {
    const { storage } = await seeded();

    should(await storage.archiveSessions([parseSessionId('ghost-1')], always)).deepEqual([]);
    should(await storage.archiveSessions([OLD], always)).deepEqual([OLD]);
    should(await storage.archiveSessions([OLD], always)).deepEqual([]);
    should(storage.archivedCount()).equal(1);
  });

  it('should not bring an archived session back by rebuilding or reconciling the index', async () => {
    const { storage } = await seeded();
    await storage.archiveSessions([OLD], always);

    await storage.rebuildIndex();
    await storage.reconcile();

    should(storage.listSessions().map(session => session.id)).deepEqual([LIVE]);
    should(storage.isArchived(OLD)).be.true();
  });

  it('should bring the session back when something appends to it', async () => {
    const { storage } = await seeded();
    await storage.archiveSessions([OLD], always);

    await storage.append(OLD, 'session.note', { n: 3 });

    should(storage.isArchived(OLD)).be.false();
    should(storage.archivedCount()).equal(0);
    should(
      storage
        .listSessions()
        .map(session => session.id)
        .sort(),
    ).deepEqual([LIVE, OLD]);
    should(storage.findSession(OLD)?.lastSequence).equal(3);
    should((await storage.replay(OLD)).events).have.length(3);
  });

  it('should bring the session back when its state or config is written', async () => {
    const { storage } = await seeded();
    await storage.archiveSessions([OLD], always);
    await storage.updateState(OLD, current => ({ ...(current as Record<string, unknown>), status: 'running' }));
    should(storage.isArchived(OLD)).be.false();
    should(storage.listSessions().map(session => session.id)).containEql(OLD);

    await storage.archiveSessions([OLD], always);
    await storage.updateConfig(OLD, current => ({ ...(current as Record<string, unknown>), mode: 'interactive' }));
    should(storage.isArchived(OLD)).be.false();

    await storage.archiveSessions([OLD], always);
    await storage.writeState(OLD, sessionState(OLD));
    should(storage.isArchived(OLD)).be.false();
  });

  it('should not bring the session back by reading it', async () => {
    const { storage } = await seeded();
    await storage.archiveSessions([OLD], always);

    await storage.readState(OLD);
    await storage.readConfig(OLD);
    await storage.replay(OLD);

    should(storage.isArchived(OLD)).be.true();
  });

  it('should remember the archive across a reopen, and keep its sessions out of the index', async () => {
    const first = await seeded();
    await first.storage.archiveSessions([OLD], always);
    await first.storage.close();

    // The lineage index is what survives (its database is what the daemon reads back at boot).
    const second = await open(first.folder, first.lineage);

    should(second.storage.archivedCount()).equal(1);
    should(second.storage.listSessions().map(session => session.id)).deepEqual([LIVE]);
    should((await second.storage.replay(OLD)).events).have.length(2);
    await second.storage.append(OLD, 'session.note', { n: 3 });
    should(second.storage.isArchived(OLD)).be.false();
  });

  it('should keep what an archive keeps in the lineage row', async () => {
    const { storage, lineage } = await seeded();
    const times = { createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z' };
    await storage.archiveSessions([OLD], async () => ({ name: 'mika', configTimes: times }));

    const row = lineage.get(OLD as never);
    should(row?.archived).be.true();
    should(row?.archive?.name).equal('mika');
    should(row?.archive?.configTimes).deepEqual(times);
    should(row?.archive?.lastSequence).equal(2);
    should(storage.archivedAddressed('MIKA').map(entry => entry.id)).deepEqual([OLD]);
    should(storage.archivedAddressed(OLD).map(entry => entry.name)).deepEqual(['mika']);
    should(storage.archivedAddressed('nobody')).deepEqual([]);
  });

  it('should drop what the archive kept when the session comes back', async () => {
    const { storage, lineage } = await seeded();
    await storage.archiveSessions([OLD], async () => ({ name: 'mika' }));

    await storage.append(OLD, 'session.note', { n: 3 });

    should(lineage.get(OLD as never)?.archived).be.false();
    should(lineage.get(OLD as never)?.archive).be.undefined();
    should(storage.archivedAddressed('mika')).deepEqual([]);
  });

  it('should archive nothing, and keep every session live, when the lineage database cannot commit', async () => {
    const lineage = new LineageIndex();
    const { storage } = await memoryStorage({ lineage, flush: async () => false });
    for (const id of [OLD, LIVE]) {
      known(lineage, id);
      await storage.writeConfig(id, sessionConfig(id, { mode: 'auto' }));
      await storage.writeState(id, sessionState(id, { status: 'completed' }));
      await storage.append(id, 'session.created', { n: 1 });
    }

    should(await storage.archiveSessions([OLD], always)).deepEqual([]);

    should(storage.archivedCount()).equal(0);
    should(lineage.get(OLD as never)?.archived).be.false();
    should(
      storage
        .listSessions()
        .map(session => session.id)
        .sort(),
    ).deepEqual([LIVE, OLD]);
  });

  it('should start with every session live when the lineage index could not be read', async () => {
    const first = await seeded();
    await first.storage.archiveSessions([OLD], always);
    await first.storage.close();

    // An index that cannot be read is an empty one: nothing is archived this run.
    const second = await open(first.folder, new LineageIndex());
    await second.storage.reconcile();

    should(second.storage.archivedCount()).equal(0);
    should(
      second.storage
        .listSessions()
        .map(session => session.id)
        .sort(),
    ).deepEqual([LIVE, OLD]);
  });

  it('should let go of an index row a crash left behind an archive', async () => {
    const first = await seeded();
    // The archived row was committed; the process died before the index row went.
    first.lineage.setArchived(OLD as never, true, {
      archivedAtMs: Date.parse('2026-11-06T00:00:00.000Z'),
      lastSequence: 2,
    });
    await first.storage.close();

    const second = await open(first.folder, first.lineage);

    should(second.storage.listSessions().map(session => session.id)).deepEqual([LIVE]);
    should(second.storage.isArchived(OLD)).be.true();
  });
});
