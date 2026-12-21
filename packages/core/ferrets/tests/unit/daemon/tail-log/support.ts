import { Database } from 'bun:sqlite';
import {
  STANDARD_SCHEMA,
  type DbFailure,
  type DbResult,
  type Mutation,
  type MutationAnswer,
  type WorkerDb,
} from '@ferretry/kernel/worker-db';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretId } from '../../../../contract/index.ts';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { OpFailure } from '../../../../../kernel/worker-db/protocol.ts';
import { mutate as mutateKernel } from '../../../../../kernel/worker-db/ops.ts';
import { TAIL_LOG_SCHEMA } from '../../../../daemon/lib/tail-log/schema.ts';
import type { TailEntry } from '../../../../daemon/lib/tail-log/writer.ts';

export const ferret = (name: string): FerretId => name as FerretId;

export const entry = (over: Partial<TailEntry> & { readonly n?: number } = {}): TailEntry => {
  const { n = 1, ...rest } = over;
  return {
    ferret: ferret('oak'),
    recordId: `r${n}`,
    kind: 'assistant-text',
    body: JSON.stringify({ n }),
    atMs: 1_000 + n,
    sourceOffset: n * 100,
    ...rest,
  };
};

export interface Double extends Pick<WorkerDb, 'page' | 'read' | 'mutate'> {
  readonly raw: Database;
  /** Mutations posted, in order. */
  readonly posted: Mutation[];
  /** The next mutations answer these failures, one each (their effect, if any, is the test's to arrange). */
  readonly fail: DbFailure[];
  /** The next mutation is killed after this many statements: its transaction never commits, and the caller hears `timeout`. */
  killAfter: number | undefined;
  /** Pages asked, with their SQL. */
  readonly asked: string[];
  /** The same reads and pages, each with its parameters. */
  readonly askedWith: { readonly sql: string; readonly params: readonly unknown[] }[];
}

/** The worker-db surface the Tail log uses, over a real sqlite built from the real schema (a thread-free double). Driven by the kernel's own `mutate` (worker-db/ops.ts). */
export function sqliteDouble(): Double {
  const raw = new Database(':memory:');
  for (const statement of [...STANDARD_SCHEMA, ...TAIL_LOG_SCHEMA]) raw.run(statement);
  const posted: Mutation[] = [];
  const fail: DbFailure[] = [];
  const asked: string[] = [];
  const askedWith: { readonly sql: string; readonly params: readonly unknown[] }[] = [];
  const double: Double = {
    raw,
    posted,
    fail,
    asked,
    askedWith,
    killAfter: undefined,
    read: async <Row>(sql: string, params: readonly unknown[] = []) => {
      asked.push(sql);
      askedWith.push({ sql, params });
      return { ok: true, value: raw.query(sql).all(...(params as never[])) as Row[] } as DbResult<readonly Row[]>;
    },
    page: async <Row>(sql: string, params: readonly unknown[] = []) => {
      asked.push(sql);
      askedWith.push({ sql, params });
      return { ok: true, value: raw.query(sql).all(...(params as never[])) as Row[] } as DbResult<readonly Row[]>;
    },
    mutate: async (mutation): Promise<DbResult<MutationAnswer>> => {
      posted.push(mutation);
      const failure = fail.shift();
      if (failure !== undefined) return { ok: false, error: failure };
      const kill = double.killAfter;
      double.killAfter = undefined;
      // The kernel's own `mutate`, unchanged: the receipt, the digest check and the guards are the worker's. A kill throws
      // once `kill` statements of the batch have run, so the transaction rolls back like a crashed worker's.
      let ran = 0;
      const guard = (): void => {
        if (kill !== undefined && ran++ >= kill) throw new Error('killed');
      };
      const handle: SqliteHandle = {
        query: <Row>(sql: string, params: readonly unknown[] = []) => {
          if (!sql.includes('FROM requests')) guard();
          return raw.query(sql).all(...(params as never[])) as Row[];
        },
        run: (sql, params = []) => {
          guard();
          return { changes: raw.run(sql, params as never[]).changes };
        },
        transaction: fn => raw.transaction(fn)(),
        close: () => raw.close(),
      };
      try {
        return { ok: true, value: mutateKernel(handle, 0, mutation) };
      } catch (error) {
        if (error instanceof OpFailure) return { ok: false, error: error.failure };
        if (error instanceof Error && error.message === 'killed') return { ok: false, error: { kind: 'timeout' } };
        throw error;
      }
    },
  };
  return double;
}

export const clock = () => fixedClock();

export const logRows = (db: Double) =>
  db.raw.query('SELECT ferret, epoch, v, record_id, size FROM tail_log ORDER BY g').all() as {
    ferret: string;
    epoch: number;
    v: number;
    record_id: string;
    size: number;
  }[];

/** Winds the driven clock until `work` settles (a retry waits on it), never longer than `rounds` steps. */
export async function until<T>(time: ReturnType<typeof clock>, work: Promise<T>, rounds = 20): Promise<T> {
  let done = false;
  void work.then(
    () => (done = true),
    () => (done = true),
  );
  for (let round = 0; round < rounds && !done; round += 1) {
    await Promise.resolve();
    await time.advance(100);
  }
  return await work;
}
