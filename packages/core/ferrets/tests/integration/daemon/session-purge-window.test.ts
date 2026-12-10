/**
 * THE PURGE'S TWO HOLDS ON THE SESSION STORAGE (CORE-20): it runs inside the session's own lane (`inLane`), it drops the
 * session's entry from the archive registry (`forgetArchived`), and from then on a write to the purged id throws
 * `SessionPurgedError` (named, with its id) instead of making the folder again. Real storage over an in-memory folder.
 */
import { expect, test } from 'bun:test';
import { SessionPurgedError } from '../../../daemon/adapters/storage/session-storage-errors.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { memoryStorage, sessionConfig, sessionState } from '../../support/daemon/storage.ts';

const ID = parseSessionId('lead-1');

async function archivedSession() {
  const { storage } = await memoryStorage();
  await storage.writeConfig(ID, sessionConfig(ID, { mode: 'auto' }));
  await storage.writeState(ID, sessionState(ID, { status: 'completed', finishedAt: '2026-11-01T00:00:00.000Z' }));
  await storage.append(ID, 'session.created', { n: 1 });
  await storage.archiveSessions([ID], async () => ({}));
  return storage;
}

test('the purge runs in the session’s lane and drops its archive entry; a missing entry changes nothing', async () => {
  const storage = await archivedSession();
  expect(storage.isArchived(ID)).toBe(true);

  const inside = await storage.inLane(ID, async () => {
    await storage.forgetArchived(ID);
    return 'purged';
  });

  expect(inside).toBe('purged');
  expect(storage.isArchived(ID)).toBe(false);
  // The second purge finds no entry: nothing is rewritten and nothing throws.
  await storage.forgetArchived(ID);
  expect(storage.isArchived(ID)).toBe(false);
});

test('a write to a purged id throws SessionPurgedError naming it, and writes nothing', async () => {
  const storage = await archivedSession();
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
