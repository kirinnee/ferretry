/**
 * THE REGULAR CHECK WRITES ONLY THE ROWS THAT CHANGED.
 *
 * `reconcile` runs once a minute over every session in the list. It wrote each row again, changed or not, each in its own
 * commit and without handing the loop back, so the whole daemon stood still for a second or two every minute. The writes
 * are counted on the index's own database (`total_changes`); what somebody else does is done behind the storage's back,
 * on the state files and on the index file.
 */
import { describe, it } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import type { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { FerretIndexFile, FerretStateFile } from '../../../contract/index.ts';
import { ListedSessionIndex } from '../../../daemon/adapters/storage/listed-session-index.ts';
import { REFRESH_BUNDLE } from '../../../daemon/adapters/storage/refresh-changed-rows.ts';
import { StateSqliteIndex } from '../../../daemon/adapters/storage/sqlite-index.ts';
import type { SessionIndex } from '../../../daemon/lib/ports.ts';
import { parseSessionId, type SessionId } from '../../../daemon/lib/session-id.ts';
import { memoryStorage, SESSION_STORE_FILES, sessionConfig, sessionState } from '../../support/daemon/storage.ts';

const id = (n: number): SessionId => parseSessionId(`row-${String(n).padStart(3, '0')}`);

function database(folder: MemoryStateFolder) {
  const opened = folder.databases.get(FerretIndexFile.path);
  if (opened === undefined) throw new Error('the index opened no database');
  return opened;
}

const written = (folder: MemoryStateFolder): number =>
  database(folder).query<{ changes: number }, []>('SELECT total_changes() AS changes').get()?.changes ?? 0;

const statusInFile = (folder: MemoryStateFolder, session: SessionId): string | undefined =>
  database(folder).query<{ status: string }, [string]>('SELECT status FROM sessions WHERE id = ?').get(session)?.status;

/** The row changed in the index file by somebody who is not this daemon's index. */
function changeRow(folder: MemoryStateFolder, session: SessionId, status: string): void {
  database(folder).query('UPDATE sessions SET status = ? WHERE id = ?').run(status, session);
}

/** `count` sessions with a row each, and one check already done: from here on nothing has changed. */
async function settled(count: number, wrapState?: (port: StatePort) => StatePort) {
  const bundles: number[] = [];
  const world = await memoryStorage({
    wrapState,
    index: folder => {
      const real = new ListedSessionIndex(
        new StateSqliteIndex(folder.port(SESSION_STORE_FILES).sqlite(FerretIndexFile)),
      );
      return new Proxy<SessionIndex>(real, {
        get: (target, property) => {
          const value = Reflect.get(target, property, target);
          if (typeof value !== 'function') return value;
          if (property !== 'refreshChanged') return value.bind(target);
          return (rows: Parameters<SessionIndex['refreshChanged']>[0]) => {
            bundles.push(rows.length);
            return target.refreshChanged(rows);
          };
        },
      });
    },
  });
  const port = world.folder.port(SESSION_STORE_FILES);
  for (let n = 0; n < count; n++) {
    await world.storage.writeConfig(id(n), sessionConfig(id(n)));
    await world.storage.writeState(id(n), sessionState(id(n)));
  }
  await world.storage.reconcile();
  bundles.length = 0;
  /** The session's state document, changed on the disk without the storage. */
  const changeState = async (n: number, status: string): Promise<void> => {
    await port.write(FerretStateFile, sessionState(id(n), { status }) as never, id(n));
  };
  return { ...world, bundles, changeState };
}

describe('the regular check of the session index', () => {
  it('should write nothing at all when nothing has changed', async () => {
    // Arrange
    const { storage, folder } = await settled(300);
    const before = written(folder);

    // Act
    const result = await storage.reconcile();

    // Assert
    should(written(folder) - before).equal(0);
    should(result.sessionCount).equal(300);
    should(result.problems).eql([]);
  });

  it('should write the one row of 300 whose document changed on the disk', async () => {
    // Arrange
    const { storage, folder, changeState } = await settled(300);
    await changeState(170, 'waiting');
    const before = written(folder);

    // Act
    await storage.reconcile();

    // Assert
    should(written(folder) - before).equal(1);
    should(statusInFile(folder, id(170))).equal('waiting');
    should(storage.findSession(id(170))?.status).equal('waiting');
  });

  it('should find a row that was changed in the index file itself, and put it right', async () => {
    // Arrange — the copy in memory still says `running`: only the file tells.
    const { storage, folder } = await settled(3);
    changeRow(folder, id(1), 'changed by hand');
    should(storage.findSession(id(1))?.status).equal('running');

    // Act
    await storage.reconcile();

    // Assert
    should(statusInFile(folder, id(1))).equal('running');
    should(storage.findSession(id(1))?.status).equal('running');
  });

  it('should let the program go on between two bundles', async () => {
    // Arrange
    const count = REFRESH_BUNDLE * 2 + 1;
    const { storage, folder, bundles, changeState } = await settled(count);
    for (let n = 0; n < count; n++) await changeState(n, 'waiting');
    const before = written(folder);
    const seenByOthers = new Set<number>();
    let on = true;
    const look = (): void => {
      seenByOthers.add(bundles.length);
      if (on) setImmediate(look);
    };
    setImmediate(look);

    // Act
    await storage.reconcile();
    on = false;

    // Assert — somebody else had a turn after the first bundle and after the second.
    should(bundles).eql([REFRESH_BUNDLE, REFRESH_BUNDLE, 1]);
    should(seenByOthers.has(1)).equal(true);
    should(seenByOthers.has(2)).equal(true);
    should(written(folder) - before).equal(count);
  });

  it('should keep the old row whole when its write fails, name it, write the others, and try again', async () => {
    // Arrange
    const { storage, folder, changeState } = await settled(5);
    for (const n of [1, 2, 3]) await changeState(n, 'waiting');
    database(folder).run(
      `CREATE TRIGGER refuse BEFORE UPDATE ON sessions WHEN NEW.id = '${id(2)}' BEGIN SELECT RAISE(ABORT, 'made up'); END`,
    );

    // Act
    const failed = await storage.reconcile();
    const between = [1, 2, 3].map(n => statusInFile(folder, id(n)));
    database(folder).run('DROP TRIGGER refuse');
    const next = await storage.reconcile();

    // Assert
    should(failed.failedSessionIds).eql([id(2)]);
    should(failed.sessionCount).equal(4);
    should(failed.problems.map(problem => problem.message)).eql([
      `session ${id(2)} failed to reconcile and was skipped: made up`,
    ]);
    should(between).eql(['waiting', 'running', 'waiting']);
    should(next.failedSessionIds).equal(undefined);
    should(statusInFile(folder, id(2))).equal('waiting');
  });

  it('should leave a row that somebody changed while the documents were read, and settle it at the next check', async () => {
    // Arrange — the row moves in the moment its state document is read.
    let whileRead: (() => void) | undefined;
    const { storage, folder, changeState } = await settled(
      3,
      port =>
        ({
          ...port,
          read: async (...args: Parameters<StatePort['read']>) => {
            const document = await port.read(...args);
            if (args[0] === FerretStateFile && args[1] === id(1)) {
              whileRead?.();
              whileRead = undefined;
            }
            return document;
          },
        }) as StatePort,
    );
    await changeState(1, 'waiting');
    whileRead = () => changeRow(folder, id(1), 'newer');

    // Act
    await storage.reconcile();
    const between = statusInFile(folder, id(1));
    await storage.reconcile();

    // Assert
    should(whileRead).equal(undefined);
    should(between).equal('newer');
    should(statusInFile(folder, id(1))).equal('waiting');
  });
});
