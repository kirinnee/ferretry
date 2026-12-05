/**
 * A NOTE ABOUT A SESSION THAT IS GONE MUST NOT BRING IT BACK.
 *
 * Live incident 2026-12-05: the memory watcher noted every pane the pane ledger still listed, and
 * `append` created a folder and an index row (a journal, no config, no state) for each session that
 * was already gone; every later start then tripped over those rows. `appendIfPresent` is the writer
 * the annotating paths use instead.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import {
  BunSqliteIndexFactory,
  type DaemonStorage,
  DaemonStorageFactory,
  KeyedSerialExecutor,
  RuntimeEnvironment,
  SqliteHomeLockFactory,
  StateFileSystem,
  StateHomeLayout,
  SystemClock,
} from '../../src/adapters/index.ts';
import { createSessionPaths, type FoundationPaths, parseSessionId } from '../../src/lib/index.ts';

const homes: string[] = [];
const stores: DaemonStorage[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close().catch(() => undefined);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function open() {
  const home = await mkdtemp(join(tmpdir(), 'fy-append-if-present-'));
  homes.push(home);
  const factory = new DaemonStorageFactory(
    new RuntimeEnvironment({ FY_HOME: home }, () => '/home-must-not-be-used'),
    { create: (paths: FoundationPaths) => new StateFileSystem(paths) },
    new StateHomeLayout(),
    new SqliteHomeLockFactory(),
    new BunSqliteIndexFactory(),
    new SystemClock(),
    () => new KeyedSerialExecutor(),
  );
  const opened = await factory.open();
  stores.push(opened.storage);
  return opened;
}

describe('appendIfPresent', () => {
  it('should create no folder and no index row for a session that does not exist', async () => {
    // Arrange
    const { storage, paths } = await open();
    const gone = parseSessionId('gone-1');

    // Act
    const written = await storage.appendIfPresent(gone, 'session.memory_throttled', { shared: true });

    // Assert
    should(written).be.undefined();
    should(storage.findSession(gone)).be.undefined();
    should(storage.listSessions()).deepEqual([]);
    await stat(createSessionPaths(paths, gone).directory).should.be.rejected();
  });

  it('should append to a session that has its documents', async () => {
    // Arrange
    const { storage } = await open();
    const live = parseSessionId('live-1');
    await storage.writeConfig(live, { id: live, mode: 'auto' });
    await storage.writeState(live, { id: live, status: 'running' });
    await storage.append(live, 'session.created', { n: 1 });

    // Act
    const written = await storage.appendIfPresent(live, 'session.memory_throttled', { shared: true });

    // Assert
    should(written?.type).equal('session.memory_throttled');
    should(storage.findSession(live)?.lastSequence).equal(written?.sequence);
  });
});
