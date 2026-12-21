import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { RowsDescriptor } from '../../../../contract/index.ts';
import { sqliteRows } from '../../../../daemon/adapters/tail-rows-sqlite.ts';
import { createRowsServer } from '../../../../daemon/lib/tail-rows/serve.ts';
import type { PollRequest } from '../../../../daemon/lib/tail-rows/read.ts';

const DESCRIPTOR: RowsDescriptor = {
  session: { table: 'session_v2', key: 'id', columns: ['time_busy', 'time_idle', 'idle_outcome', 'time_updated'] },
  messages: {
    table: 'session_message',
    session: 'session_id',
    time: 'time_updated',
    key: ['id'],
    parent: 'id',
    columns: ['id', 'type', 'time_updated', 'data'],
  },
  parts: {
    table: 'session_part',
    session: 'session_id',
    time: 'time_updated',
    key: ['message_id', 'ordinal'],
    parent: 'message_id',
    columns: ['message_id', 'ordinal', 'type', 'call_id', 'time_updated', 'data'],
  },
};
const REQUEST: PollRequest = {
  session: 'ses',
  scan: {},
  overlapRows: 2000,
  overlapMs: 5000,
  openMessages: [],
  pageRows: 500,
  capRows: 20000,
};

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A WAL database the way OpenCode keeps one, written by a connection of its own (the "owner"). */
function owner() {
  const folder = mkdtempSync(join(tmpdir(), 'ferretry-rows-'));
  folders.push(folder);
  const file = join(folder, 'opencode.db');
  const make = (): Database => {
    const db = new Database(file, { create: true });
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_v2 (id TEXT PRIMARY KEY, time_busy INTEGER, time_idle INTEGER, idle_outcome TEXT, time_updated INTEGER);
      CREATE TABLE IF NOT EXISTS session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE IF NOT EXISTS session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT, PRIMARY KEY (message_id, ordinal));
      CREATE TABLE IF NOT EXISTS credential (id TEXT, token TEXT);
    `);
    db.run("INSERT OR IGNORE INTO session_v2 VALUES ('ses', 1, NULL, NULL, 1)");
    return db;
  };
  return { folder, file, db: make(), make };
}

const server = () => createRowsServer(sqliteRows);
/** What the Tail host's fence says the name means: here, the file's own device and inode (the test gives another to say "replaced"). */
const identityOf = (file: string): string => {
  const info = lstatSync(file);
  return `${info.dev}:${info.ino}`;
};
const ask = (
  s: ReturnType<typeof server>,
  file: string,
  op: 'version' | 'poll',
  id = 1,
  identity = identityOf(file),
) =>
  op === 'version'
    ? s.handle({ id, key: 'k', op, file, identity })
    : s.handle({ id, key: 'k', op, file, identity, descriptor: DESCRIPTOR, request: REQUEST });

describe('the serving end over a real WAL database', () => {
  test('answers the data_version, which moves on every commit by the owner, and reads the rows', () => {
    const w = owner();
    const s = server();
    const first = ask(s, w.file, 'version');
    expect(first.ok && typeof first.value).toBe('number');
    const before = first.ok ? first.value : undefined;
    w.db.run("INSERT INTO session_message VALUES ('m1', 'ses', 'user', 1, 5, 5, '{}')");
    const after = ask(s, w.file, 'version');
    expect(after.ok && after.value).not.toBe(before);
    const read = ask(s, w.file, 'poll');
    expect(read.ok && read.value && typeof read.value === 'object' && read.value.rows.map(row => row.table)).toEqual([
      'session',
      'message',
    ]);
    w.db.close();
  });

  test('never writes: the main file is byte-identical, the owner keeps writing, and the owner’s own run after is unharmed', () => {
    const w = owner();
    w.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    w.db.close();
    const sha = () => createHash('sha256').update(readFileSync(w.file)).digest('hex');
    const before = sha();
    const s = server();
    expect(ask(s, w.file, 'version').ok).toBe(true);
    expect(ask(s, w.file, 'poll').ok).toBe(true);
    s.handle({ id: 9, key: 'k', op: 'close' });
    expect(sha()).toBe(before);
    const again = owner();
    again.db.run("INSERT INTO session_message VALUES ('m2', 'ses', 'user', 1, 6, 6, '{}')");
    expect(again.db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    again.db.close();
  });

  test('a file replaced under the same name answers replaced ONCE, then reads the new one', () => {
    const w = owner();
    const s = server();
    const before = identityOf(w.file);
    expect(ask(s, w.file, 'version', 1, before).ok).toBe(true);
    w.db.close();
    rmSync(w.file);
    rmSync(`${w.file}-wal`, { force: true });
    rmSync(`${w.file}-shm`, { force: true });
    const next = w.make();
    next.run("INSERT INTO session_message VALUES ('new', 'ses', 'user', 1, 5, 5, '{}')");
    // The old file is still held open by the server, so the new one is another object.
    const after = identityOf(w.file);
    expect(after).not.toBe(before);
    expect(ask(s, w.file, 'version', 1, after)).toEqual({ id: 1, ok: false, error: 'replaced' });
    const read = ask(s, w.file, 'poll', 1, after);
    expect(
      read.ok && read.value && typeof read.value === 'object' && read.value.rows.some(row => row.columns.id === 'new'),
    ).toBe(true);
    next.close();
  });

  test('a symbolic link at the path is never opened, even when the proof is the target’s own identity', () => {
    const w = owner();
    const link = join(w.folder, 'link.db');
    symlinkSync(w.file, link);
    const s = server();
    expect(ask(s, link, 'version', 1, identityOf(w.file))).toEqual({ id: 1, ok: false, error: 'unreadable' });
    expect(ask(s, link, 'poll', 1, identityOf(link))).toEqual({ id: 1, ok: false, error: 'unreadable' });
    w.db.close();
  });

  test('a missing column or a file that is not a database is unreadable, and a later look can still work', () => {
    const w = owner();
    w.db.exec('ALTER TABLE session_message RENAME COLUMN data TO payload');
    const s = server();
    expect(ask(s, w.file, 'poll')).toEqual({ id: 1, ok: false, error: 'unreadable' });
    w.db.exec('ALTER TABLE session_message RENAME COLUMN payload TO data');
    expect(ask(s, w.file, 'poll').ok).toBe(true);
    const text = join(w.folder, 'text.db');
    writeFileSync(text, 'this is not a database, only invented words'.repeat(40));
    expect(ask(server(), text, 'version')).toEqual({ id: 1, ok: false, error: 'unreadable' });
    w.db.close();
  });

  test('a file the reader may not open is unreadable, not a throw', () => {
    const w = owner();
    w.db.close();
    chmodSync(w.file, 0o000);
    const s = server();
    const reply = ask(s, w.file, 'version');
    chmodSync(w.file, 0o600);
    // Running as root can read anything: the answer is then simply ok. Either way, no throw.
    expect(reply.ok || reply.error === 'unreadable').toBe(true);
  });

  test('the owner’s credential table is never named by anything the server prepared', () => {
    const w = owner();
    w.db.run("INSERT INTO credential VALUES ('c', 'TOKEN-NOT-READ')");
    const s = server();
    const read = ask(s, w.file, 'poll');
    expect(JSON.stringify(read)).not.toContain('TOKEN-NOT-READ');
    expect(readdirSync(w.folder).filter(name => name.includes('credential'))).toEqual([]);
    w.db.close();
  });

  test('the identity of a name is its device and inode with no link followed, and a name that is not there has none', () => {
    const w = owner();
    const info = lstatSync(w.file, { bigint: true });
    expect(sqliteRows.identityOf(w.file)).toBe(`${info.dev}:${info.ino}`);
    expect(sqliteRows.identityOf(join(w.folder, 'not-there.db'))).toBeUndefined();
    w.db.close();
  });

  test('a handle whose first statement fails is closed before the failure reaches the caller', () => {
    const w = owner();
    const closes = spyOn(Database.prototype, 'close');
    const exec = spyOn(Database.prototype, 'exec').mockImplementationOnce(() => {
      throw new Error('the pragma was refused');
    });
    try {
      expect(() => sqliteRows.open(w.file)).toThrow('the pragma was refused');
      expect(closes).toHaveBeenCalledTimes(1);
    } finally {
      exec.mockRestore();
      closes.mockRestore();
    }
    // The file is not held: a later open works.
    const again = sqliteRows.open(w.file);
    expect(typeof again.dataVersion()).toBe('number');
    again.close();
    w.db.close();
  });

  test('close lets the file go and a later request reopens it', () => {
    const w = owner();
    const s = server();
    expect(ask(s, w.file, 'version').ok).toBe(true);
    expect(s.handle({ id: 5, key: 'k', op: 'close' })).toEqual({ id: 5, ok: true, value: null });
    expect(ask(s, w.file, 'version').ok).toBe(true);
    w.db.close();
  });
});
