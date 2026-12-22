/**
 * THE WORKER DATABASE OF A PROCESS THAT HAS NO KERNEL AROUND IT: a Tail host (docs/process-bus.md). The daemon opens a
 * plugin's database on a worker thread through the state port; a hosted process has neither, so this opens one named file on
 * its own main thread, builds the same standard tables and the caller's schema, and answers `read`, `page` and `mutate`
 * through the worker's own `answerRequest`: the same replay check, guards and caps, never a second copy.
 *
 * The one difference from a worker is what it costs: a statement runs on the thread that asked, so a hosted process keeps its
 * statements few and short (the Tail log batches a whole group into one `mutate`). A call is answered once its statement ends,
 * so the deadline here only guards a caller that asked for one already past.
 */
import { Database } from 'bun:sqlite';
import { dirname } from 'node:path';
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { damageOf } from '../host/state/format.ts';
import type { Clock } from '../contract/ports/clock.ts';
import type { SqliteHandle } from '../contract/ports/state.ts';
import { answerRequest } from './answer.ts';
import type { CallOptions, WorkerDb } from './client.ts';
import { installSchema } from './ops.ts';
import { DB_LIMITS, type DbFailure, type DbRequest, type DbResult, type WireReply } from './protocol.ts';

/** The calls a Tail host makes: the rest of a worker's surface (claim, changes, sweep) is the daemon's. */
export type LocalWorkerDb = Pick<WorkerDb, 'read' | 'page' | 'mutate'> & { close(): void };

export interface OpenLocalWorkerDbOptions {
  /** The database file; its folder is the caller's to have made (`0700`). */
  readonly file: string;
  /**
   * The caller's tables and indexes, appended to the standard ones; append-only like a worker's. A file an older build made is
   * brought up to the list at open: an appended CREATE, and (this store has no format step) an appended `ALTER TABLE … ADD COLUMN`.
   */
  readonly schema: readonly string[];
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly deadlineMs?: number;
  /** A seam for a test: runs for each file between its claim and SQLite's open of it (to swap the name, as an attacker would). */
  readonly betweenClaimAndOpen?: (file: string) => void;
}

const failure = (message: string): DbFailure => ({ kind: 'failed', message });

/** The format number this store stamps (`PRAGMA user_version`) on a file it builds, and accepts exactly. */
const LOCAL_FORMAT = 1;

/** Opens a folder or file by descriptor, never through a link; the caller closes it. */
const openNoFollow = (path: string, flags: number, mode?: number): number =>
  openSync(path, flags | constants.O_NOFOLLOW, mode);

/**
 * The folder must be a real directory (not a link), owned by this process's user and private (`0700`): checked on the
 * DESCRIPTOR the open returned, so what was checked is what is used. Nothing is made in it before this holds.
 */
function requirePrivateFolder(folder: string): void {
  const fd = openNoFollow(folder, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    const info = fstatSync(fd);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o700)
      throw new Error(
        `${folder} is not a private folder (owned by this user, mode 0700), so the store is not opened in it`,
      );
  } finally {
    closeSync(fd);
  }
}

/** A file that is made or held 0600 BEFORE SQLite sees it: a regular file, one name, ours; by descriptor, a link is refused. */
function claimPrivateFile(file: string): { readonly device: number; readonly inode: number } {
  const fd = openNoFollow(file, constants.O_RDWR | constants.O_CREAT, 0o600);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid?.())
      throw new Error(`${file} is not a plain file of this user, so it is not used`);
    if (info.nlink !== 1) throw new Error(`${file} has more than one name (a hard link), so it is not used`);
    fchmodSync(fd, 0o600);
    return { device: info.dev, inode: info.ino };
  } finally {
    closeSync(fd);
  }
}

/** What SQLite opened must still be what was claimed: a name swapped in between is refused. */
function requireSame(file: string, claimed: { readonly device: number; readonly inode: number }): void {
  const now = lstatSync(file);
  if (!now.isFile() || now.dev !== claimed.device || now.ino !== claimed.inode)
    throw new Error(`${file} changed while it was being opened, so it is not used`);
}

/**
 * THE OWNERSHIP LEASE: one process holds a store at a time, for as long as it lives. An OS-backed lock in a sidecar file (a
 * lifetime exclusive transaction, as the home lock is), so a process that dies lets go of it by itself and there is no pid file
 * to go stale. WAL serialises writers but names no owner; this does.
 */
function takeLease(file: string, between: (file: string) => void): Database {
  const lockFile = `${file}.lock`;
  const claimed = claimPrivateFile(lockFile);
  between(lockFile);
  const lock = new Database(lockFile, { create: true, strict: true });
  try {
    requireSame(lockFile, claimed);
    lock.exec('PRAGMA journal_mode = MEMORY');
    lock.exec('PRAGMA busy_timeout = 0');
    lock.exec('BEGIN EXCLUSIVE');
    return lock;
  } catch (error) {
    lock.close();
    if (String(error).toLowerCase().includes('locked'))
      throw new Error(`${file} is already in use by another process, so this one does not open it`);
    throw error;
  }
}

/** The format gate: an empty file is stamped; anything else must be exactly this store's format, or it is refused untouched. */
function requireFormat(handle: SqliteHandle, file: string): void {
  const version = handle.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0;
  const tables = handle.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")[0]?.n ?? 0;
  if (version === LOCAL_FORMAT) return;
  if (version === 0 && tables === 0) {
    handle.run(`PRAGMA user_version = ${LOCAL_FORMAT}`);
    return;
  }
  const label = file;
  if (version === 0) throw new Error(damageOf(label, 'no_format').sentence);
  throw new Error(damageOf(label, version > LOCAL_FORMAT ? 'higher_format' : 'lower_format', String(version)).sentence);
}

export function openLocalWorkerDb(options: OpenLocalWorkerDbOptions): DbResult<LocalWorkerDb> {
  let raw: Database | undefined;
  let lease: Database | undefined;
  let handle: SqliteHandle;
  try {
    requirePrivateFolder(dirname(options.file));
    const between = options.betweenClaimAndOpen ?? (() => undefined);
    lease = takeLease(options.file, between);
    const claimed = claimPrivateFile(options.file);
    between(options.file);
    raw = new Database(options.file, { create: true });
    const database = raw;
    requireSame(options.file, claimed);
    handle = {
      query: <Row>(sql: string, params: readonly unknown[] = []) =>
        database.query(sql).all(...(params as never[])) as Row[],
      run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
      transaction: fn => database.transaction(fn)(),
      close: () => database.close(),
    };
    requireFormat(handle, options.file);
    raw.run('PRAGMA journal_mode = WAL');
    raw.run('PRAGMA synchronous = NORMAL');
    installSchema(handle, options.schema, options.file, undefined, 'creates-and-columns');
  } catch (error) {
    // A setup that fails lets go of everything it took: the handle and the lease.
    raw?.close();
    lease?.close();
    return { ok: false, error: failure(error instanceof Error ? error.message : String(error)) };
  }
  const held = lease as Database;
  const deadlineMs = options.deadlineMs ?? DB_LIMITS.deadlineMs;
  let ids = 0;
  const nextId = (): number => {
    ids += 1;
    return ids;
  };
  const ask = <T>(request: DbRequest, call?: CallOptions): DbResult<T> => {
    const now = options.clock.nowMs();
    const reply: WireReply = answerRequest(
      handle,
      { ...request, id: nextId(), at: now, startedAt: now, deadlineMs: call?.deadlineMs ?? deadlineMs },
      now,
    );
    if (reply.kind !== 'answer') return { ok: false, error: failure('the database gave no answer') };
    return reply.ok ? { ok: true, value: reply.value as T } : { ok: false, error: reply.failure };
  };
  return {
    ok: true,
    value: {
      read: async (sql, params = [], call) => ask({ op: 'read', sql, params, shape: 'point' }, call),
      page: async (sql, params = [], call) => ask({ op: 'read', sql, params, shape: 'page' }, call),
      mutate: async (mutation, call) => ask({ op: 'mutate', mutation }, call),
      close: () => {
        handle.close();
        held.close();
      },
    },
  };
}
