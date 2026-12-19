/**
 * THE ARCHIVE RECORD IS CHANGED ONE TURN AT A TIME.
 *
 * Writers on different session lanes (a revival of one session, an archive pass over others) all change the one record
 * (the lineage index's archived flags, CORE-20b). Each change must be computed from the record as it is when ITS turn
 * comes; one derived before queueing is a lost update that archives a live session again (docs/session-archive.md).
 *
 * Over the kernel test host's state: each session is a state document, so a revival re-indexes it for real.
 */
import { describe, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { FerretStateFile } from '../../../contract/index.ts';
import { DaemonStorage } from '../../../daemon/adapters/storage/session-storage.ts';
import { lineageArchive } from '../../../daemon/lib/registry/archive-membership.ts';
import { LineageIndex } from '../../../daemon/lib/registry/lineage-index.ts';
import { parseSessionId, type SessionId } from '../../../daemon/lib/session-id.ts';
import { known, RecordingLog, SESSION_STORE_FILES, sessionState } from '../../support/daemon/storage.ts';

const NOW = '2026-11-06T12:00:00.000Z';

/** A storage over a lineage index that already lists `archivedIds`, with `live` sessions indexed. */
async function archivedStorage(
  archivedIds: readonly string[],
  live: readonly string[] = [],
  flush: () => Promise<boolean> = async () => true,
) {
  const folder = new MemoryStateFolder();
  const state = folder.port(SESSION_STORE_FILES);
  const lineage = new LineageIndex();
  for (const name of [...archivedIds, ...live]) {
    known(lineage, name);
    await state.write(FerretStateFile, sessionState(name, { status: 'completed' }) as never, name);
  }
  for (const name of archivedIds)
    lineage.setArchived(name as never, true, { archivedAtMs: Date.parse(NOW), lastSequence: 0 });
  const storage = new DaemonStorage(
    state,
    { now: () => NOW },
    new RecordingLog(),
    undefined,
    undefined,
    undefined,
    lineageArchive(lineage, async () => await flush()),
  );
  for (const name of live) await storage.syncSession(parseSessionId(name));
  storage.dropArchivedRows();
  const registered = (): string[] => storage.listArchivedSessions().map(row => row.id);
  const revive = async (id: string): Promise<void> =>
    await (storage as unknown as { reviveIfArchived(id: SessionId): Promise<void> }).reviveIfArchived(
      parseSessionId(id),
    );
  return { storage, lineage, registered, revive };
}

describe('the archive record under concurrent writers', () => {
  it('should leave both sessions out of the archive when two archived sessions are revived at once', async () => {
    const { storage, registered, revive } = await archivedStorage(['a-1', 'b-1']);

    await Promise.all([revive('a-1'), revive('b-1')]);

    should(storage.listArchivedSessions().map(row => row.id)).deepEqual([]);
    should(registered()).deepEqual([]);
  });

  it('should keep a session archived by a pass when an unrelated archived session is revived meanwhile', async () => {
    const { storage, registered, revive } = await archivedStorage(['a-1'], ['c-1']);

    const [, left] = await Promise.all([
      revive('a-1'),
      storage.archiveSessions([parseSessionId('c-1')], async () => ({})),
    ]);

    should(left).deepEqual(['c-1']);
    should(storage.listArchivedSessions().map(row => row.id)).deepEqual(['c-1']);
    should(registered()).deepEqual(['c-1']);
  });

  it('should not bring a revived session back when an archive pass publishes after it', async () => {
    const { storage, registered, revive } = await archivedStorage(['a-1'], ['c-1', 'd-1']);

    await Promise.all([
      storage.archiveSessions([parseSessionId('c-1')], async () => ({})),
      revive('a-1'),
      storage.archiveSessions([parseSessionId('d-1')], async () => ({})),
    ]);

    should(storage.isArchived(parseSessionId('a-1'))).be.false();
    should(registered().sort()).deepEqual(['c-1', 'd-1']);
  });

  it('should publish nothing in memory when the commit fails, and keep working after', async () => {
    let failing = false;
    const { storage } = await archivedStorage([], ['c-1'], async () => !failing);
    const id = parseSessionId('c-1');
    failing = true;

    should(await storage.archiveSessions([id], async () => ({}))).deepEqual([]);
    should(storage.isArchived(id)).be.false();
    should(storage.findSession(id)).not.be.undefined();
    should(storage.listSessions().map(row => row.id)).deepEqual([id]);

    failing = false;
    should(await storage.archiveSessions([id], async () => ({}))).deepEqual([id]);
    should(storage.isArchived(id)).be.true();
  });
});
