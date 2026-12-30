/**
 * The board's database as the daemon runs it: a real worker thread on a real sqlite file in a temp home, granted the
 * way the kernel grants it. Tests read the file through the same worker (`db.read`), so what they see is what is stored.
 */
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bunWorkers, systemClock, workersFor, state } from '@ferretry/kernel/host';
import type { StateFileDef, WorkersPort } from '@ferretry/kernel/contract';
import type { CallOptions } from '@ferretry/kernel/worker-db';
import { BoardDbFile } from '../../contract/board-db.ts';
import { DesignPartsState, DesignsDbFile } from '../../contract/designs-db.ts';
import { type BoardDb, type LazyBoardDb, lazyBoardDb } from '../../daemon/adapters/store/lazy-db.ts';
import { SqliteTaskStore } from '../../daemon/adapters/store/sqlite-task-store.ts';
import { KeyedSerial } from '../../daemon/lib/projects/index.ts';
import type { BoardDiagnostics } from '../../daemon/lib/board/index.ts';
import { MACHINE } from './board.ts';
import { threadTime } from './thread-time.ts';

export interface BoardDbRig {
  readonly home: string;
  /** Every `read` and `mutate` that reached the worker, in order: the statement's SQL. */
  readonly calls: string[];
  readonly db: BoardDb;
  readonly store: SqliteTaskStore;
  readonly warnings: string[];
  /** A test's hook: runs after each `read` has answered and before its caller sees the answer (a commit that races it). */
  readonly hooks: { afterRead?: (sql: string) => Promise<void> };
  /** Sets the clock the store stamps a restarted archive with (epoch ms); the real time until set. */
  setNow(epochMs: number): void;
  /** A store over the same file with its own counters: what a restarted daemon builds. */
  reopen(): { readonly store: SqliteTaskStore; readonly db: LazyBoardDb };
  dispose(): Promise<void>;
}

export async function boardDbRig(
  existingHome?: string,
  options: {
    readonly attached?: (topicAskId: string) => Promise<void>;
    /** Only for rows that measure how fast the database is: the store's own limits run by the computer's clock, as in the daemon. */
    readonly realTime?: boolean;
  } = {},
): Promise<BoardDbRig> {
  const home = existingHome ?? (await mkdtemp(`${tmpdir()}/fy-board-db-`));
  const port = state.createStatePort({
    home,
    pluginId: 'board',
    fs: state.createMemoryHostFs(),
    files: [BoardDbFile, DesignsDbFile, DesignPartsState] as unknown as StateFileDef[],
  });
  const threads = workersFor(bunWorkers(), () => (def, name) => port.sqliteGrant(def, name));
  // The store's own limits (2 s for a call, 15 s in all) stand still while the thread works: a computer that is full refuses nothing.
  const time = threadTime(new Date().toISOString());
  const [workers, clock] = options.realTime === true ? [threads, systemClock()] : [time.over(threads), time.clock];
  const calls: string[] = [];
  const warnings: string[] = [];
  let nowMs: number | undefined;
  const hooks: BoardDbRig['hooks'] = {};
  const opened: LazyBoardDb[] = [];
  const build = () => {
    const lazy = lazyBoardDb({ workers, clock });
    opened.push(lazy);
    const db: BoardDb = {
      read: async <Row>(sql: string, params?: readonly unknown[], options?: CallOptions) => {
        calls.push(sql);
        const answer = await lazy.read<Row>(sql, params, options);
        await hooks.afterRead?.(sql);
        return answer;
      },
      page: (sql, params, options) => {
        calls.push(sql);
        return lazy.page(sql, params, options);
      },
      mutate: (mutation, options) => {
        calls.push(mutation.statements.map(statement => statement.sql).join(' ; '));
        return lazy.mutate(mutation, options);
      },
      changesSince: (since, limit, options) => lazy.changesSince(since, limit, options),
      claim: (limit, leaseMs, options) => lazy.claim(limit, leaseMs, options),
      complete: (effectId, token, options) => lazy.complete(effectId, token, options),
      release: (effectId, token, retryAt, options) => lazy.release(effectId, token, retryAt, options),
    };
    const diagnostics: BoardDiagnostics = { warn: message => void warnings.push(message) };
    const store = new SqliteTaskStore({
      db,
      serial: new KeyedSerial(),
      diagnostics,
      machineId: () => MACHINE,
      ...(options.attached === undefined ? {} : { attached: options.attached }),
      now: () => new Date(nowMs ?? Date.now()).toISOString(),
    });
    return { store, db, lazy };
  };
  const first = build();
  return {
    home,
    calls,
    db: first.db,
    store: first.store,
    warnings,
    hooks,
    setNow: (epochMs: number) => {
      nowMs = epochMs;
    },
    reopen: () => {
      const next = build();
      return { store: next.store, db: next.lazy };
    },
    dispose: async () => {
      for (const lazy of opened) await lazy.close();
      time.end();
      if (existingHome === undefined) await rm(home, { recursive: true, force: true });
    },
  };
}

/**
 * Real worker threads over a fresh temp home, for a test that boots the whole daemon half (the test host starts no
 * workers), and a store over the SAME file for the test to seed and read through. The threads are never stopped:
 * `bun test` ends the process, and the temp folder is the OS's to sweep.
 *
 * The test's store is a SECOND writer on that file, which no daemon has: while the half still writes, sqlite may refuse a write of the test as
 * locked. Nothing was written then, so it is tried again, a few times. Every other failure is answered as it is.
 */
export function boardTestDb(): {
  readonly workers: WorkersPort;
  readonly store: SqliteTaskStore;
  readonly db: BoardDb;
} {
  const home = mkdtempSync(`${tmpdir()}/fy-board-daemon-`);
  const port = state.createStatePort({
    home,
    pluginId: 'board',
    fs: state.createMemoryHostFs(),
    files: [BoardDbFile, DesignsDbFile, DesignPartsState] as unknown as StateFileDef[],
  });
  const workers = workersFor(bunWorkers(), () => (def, name) => port.sqliteGrant(def, name));
  // Only the test's own store waits by this clock. The daemon half gets the threads as they are and brings its own.
  const time = threadTime(new Date().toISOString());
  const lazy = lazyBoardDb({ workers: time.over(workers), clock: time.clock });
  const db: BoardDb = {
    ...lazy,
    mutate: async (mutation, options) => {
      for (let tries = 1; ; tries += 1) {
        const answer = await lazy.mutate(mutation, options);
        const locked = !answer.ok && answer.error.kind === 'failed' && answer.error.message === 'database is locked';
        if (!locked || tries === 20) return answer;
        await Bun.sleep(10);
      }
    },
  };
  const store = new SqliteTaskStore({
    db,
    serial: new KeyedSerial(),
    diagnostics: { warn: () => undefined },
    machineId: () => MACHINE,
    now: () => new Date().toISOString(),
  });
  return { workers, store, db };
}
