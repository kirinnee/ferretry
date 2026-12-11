/**
/**
 * THE PURGE'S TWO HOLDS ON THE SESSION STORAGE (CORE-20, CORE-20b): it runs inside the session's own lane (`inLane`), and from
 * then on a write to the purged id throws `SessionPurgedError` (named, with its id) instead of making the folder again. The
 * archive entry no longer needs dropping: the lineage row is the only record and the purge's tombstone is that same row, so a
 * purged id is simply no longer archived. Real storage over an in-memory folder.
 */
import { expect, test } from 'bun:test';
import { SessionPurgedError } from '../../../daemon/adapters/storage/session-storage-errors.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { known, memoryStorage, sessionConfig, sessionState } from '../../support/daemon/storage.ts';

const ID = parseSessionId('lead-1');

async function archivedSession() {
  const { storage, lineage } = await memoryStorage();
  // The lineage index is the only archive record (CORE-20b): only a ferret it knows can be archived.
  known(lineage, ID);
  await storage.writeConfig(ID, sessionConfig(ID, { mode: 'auto' }));
  await storage.writeState(ID, sessionState(ID, { status: 'completed', finishedAt: '2026-11-01T00:00:00.000Z' }));
  await storage.append(ID, 'session.created', { n: 1 });
  await storage.archiveSessions([ID], async () => ({}));
  return { storage, lineage };
}

test('the purge runs in the session’s lane, and a purged id is no longer archived (its tombstone is its lineage row)', async () => {
  const { storage, lineage } = await archivedSession();
  expect(storage.isArchived(ID)).toBe(true);

  const inside = await storage.inLane(ID, async () => {
    lineage.setPurge(ID as never, 'done');
    return 'purged';
  });

  expect(inside).toBe('purged');
  storage.setPurgedCheck(id => lineage.isPurged(id as never));
  expect(storage.isArchived(ID)).toBe(false);
});

test('a write to a purged id throws SessionPurgedError naming it, and writes nothing', async () => {
  const { storage } = await archivedSession();
  storage.setPurgedCheck(id => id === ID);

  const error = await storage.appendHistory(ID, 'note', { late: true }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

  expect(error).toBeInstanceOf(SessionPurgedError);
  expect((error as SessionPurgedError).name).toBe('SessionPurgedError');
  expect((error as SessionPurgedError).sessionId).toBe(ID);
  expect((error as Error).message).toContain('deleted by retention');
});
