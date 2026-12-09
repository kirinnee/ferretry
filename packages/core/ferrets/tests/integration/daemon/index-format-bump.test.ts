/**
 * A DAEMON BOOTING ON A FORMAT-2 INDEX (CORE-5b): the session index is a `sqlite-cache`, so a release that changes what
 * its pointers mean (format 3: an event pointer is the BYTE offset and length of its line, where format 2 held a line
 * number) finds the old file, drops it and rebuilds it from the journals, which stay the truth. Nothing is migrated and
 * nothing may be lost. The home is the CORE-8 scale home (`scripts/test/scale-home`), whose ferret folders each get the
 * three session files; `FY_SCALE_FERRETS` raises the count (10,000 is the owner's size and what the PR body measures).
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state as hostState } from '@ferretry/kernel/host';
import { FerretIndexFile } from '../../../contract/index.ts';
import { DaemonStorage } from '../../../daemon/adapters/storage/session-storage.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { seedScaleHome } from '../../../../../../scripts/test/scale-home/seed.ts';
import { RecordingLog, SESSION_STORE_FILES, sessionConfig, sessionState, T0 } from '../../support/daemon/storage.ts';

const FERRETS = Number(process.env.FY_SCALE_FERRETS ?? 300);
const EVENTS = 6;
const SLICE = 50;
const scratch: string[] = [];
afterAll(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { force: true, recursive: true });
});

const stamped = (value: unknown): string => `${JSON.stringify({ format: 1, ...(value as object) })}\n`;
const eventLine = (id: string, sequence: number): string =>
  stamped({ schemaVersion: 1, sequence, sessionId: id, time: T0, type: 'tick', data: { n: sequence } });

/** The format-2 file an older release left: line numbers where the pointers now hold bytes, and the cache's own version. */
function writeFormatTwoIndex(path: string, ids: readonly string[]): void {
  const database = new Database(path, { create: true });
  database.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, status TEXT, created_at TEXT, updated_at TEXT,
    last_sequence INTEGER NOT NULL, journal_line INTEGER NOT NULL, journal_device TEXT, journal_inode TEXT,
    journal_size INTEGER, journal_mtime_ms INTEGER, journal_version TEXT)`);
  database.exec(`CREATE TABLE events (session_id TEXT NOT NULL, sequence INTEGER NOT NULL, time TEXT NOT NULL,
    type TEXT NOT NULL, byte_offset INTEGER NOT NULL, byte_length INTEGER NOT NULL, PRIMARY KEY (session_id, sequence))`);
  const session = database.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const event = database.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)');
  database.transaction(() => {
    for (const id of ids) {
      session.run(id, 'running', T0, T0, EVENTS, EVENTS + 1, 'state', 'history', EVENTS, 0, 'etag-from-before');
      for (let sequence = 1; sequence <= EVENTS; sequence += 1) event.run(id, sequence, T0, 'tick', sequence - 1, 1);
    }
  })();
  database.exec('PRAGMA user_version = 2');
  database.close();
}

describe('a boot on a format-2 index', () => {
  it('should rebuild the cache from the journals, losing no ferret and no event', async () => {
    // Arrange — the scale home's ferret folders, each holding its session files, and an index in the old format.
    const home = await mkdtemp(join(tmpdir(), 'fy-index-format-'));
    scratch.push(home);
    const seeded = await seedScaleHome({ home: join(home, 'h'), ferrets: FERRETS, cards: 0, transcripts: 0 });
    const ids = (await readdir(seeded.ferretsDir)).filter(name => name.startsWith('fer-')).sort();
    expect(ids).toHaveLength(FERRETS);
    for (let at = 0; at < ids.length; at += 64) {
      await Promise.all(
        ids.slice(at, at + 64).map(async id => {
          const dir = join(seeded.ferretsDir, id);
          await writeFile(join(dir, 'config.json'), stamped(sessionConfig(id)));
          await writeFile(join(dir, 'state.json'), stamped(sessionState(id)));
          await writeFile(
            join(dir, 'history.jsonl'),
            Array.from({ length: EVENTS }, (_, n) => eventLine(id, n + 1)).join(''),
          );
        }),
      );
    }
    const stateRoot = hostState.pluginStateRoot(join(home, 'h'), 'ferrets');
    await mkdir(stateRoot, { recursive: true });
    writeFormatTwoIndex(join(stateRoot, 'index.sqlite'), ids);
    const port = hostState.createStatePort({
      home: join(home, 'h'),
      pluginId: 'ferrets',
      files: SESSION_STORE_FILES,
      fs: hostState.createNodeHostFs(),
    });

    // Act — the boot: the kernel opens the index at format 3 (dropping the old file), the boot job gives it its rows.
    const storage = new DaemonStorage(port, { now: () => T0 }, new RecordingLog());
    await storage.loadArchive();
    expect(storage.listSessions()).toHaveLength(0);
    const started = performance.now();
    const rebuilt = await storage.rebuildIndexYielding({
      sliceSize: SLICE,
      yieldToLoop: () => new Promise<void>(resolve => setImmediate(resolve)),
    });
    const seconds = (performance.now() - started) / 1000;
    console.log(`MEASURE format-2 boot rebuild: ${FERRETS} ferrets x ${EVENTS} events in ${seconds.toFixed(2)} s`);

    // Assert — every ferret has a row from its journal, and every event reads back by its pointer.
    expect(rebuilt).toMatchObject({ surveyed: FERRETS, missing: FERRETS, rebuilt: FERRETS, complete: true });
    expect(rebuilt.failedSessionIds).toEqual([]);
    expect(
      storage
        .listSessions()
        .map(row => row.id)
        .sort(),
    ).toEqual(ids.map(id => parseSessionId(id)));
    for (const row of storage.listSessions()) {
      expect([row.lastSequence, row.journal?.size]).toEqual([EVENTS, EVENTS]);
      expect(row.journalVersion).not.toBe('etag-from-before');
    }
    for (const id of [ids[0], ids[Math.floor(FERRETS / 2)], ids.at(-1)] as string[]) {
      const page = await storage.replay(parseSessionId(id), 0, 100);
      expect(page.events.map(event => event.sequence)).toEqual(Array.from({ length: EVENTS }, (_, n) => n + 1));
      expect(page.events.map(event => event.data)).toEqual(Array.from({ length: EVENTS }, (_, n) => ({ n: n + 1 })));
    }
    expect((await storage.tailEvents(50)).length).toBe(Math.min(50, FERRETS * EVENTS));
    expect(
      new Database(join(stateRoot, 'index.sqlite'), { readonly: true }).query('PRAGMA user_version').get(),
    ).toEqual({ user_version: FerretIndexFile.format });
  });
});
