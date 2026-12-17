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
import { LINEAGE_SCHEMA } from '../../../../daemon/lib/registry/lineage-schema.ts';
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
}

/** The worker-db surface the Tail log uses, over a real sqlite built from the real schema (a thread-free double). Same transaction, replay and guard rules as the worker's `mutate`. */
export function sqliteDouble(): Double {
  const raw = new Database(':memory:');
  for (const statement of [...STANDARD_SCHEMA, ...LINEAGE_SCHEMA]) raw.run(statement);
  const posted: Mutation[] = [];
  const fail: DbFailure[] = [];
  const asked: string[] = [];
  const double: Double = {
    raw,
    posted,
    fail,
    asked,
    killAfter: undefined,
    read: async <Row>(sql: string, params: readonly unknown[] = []) => {
      asked.push(sql);
      return { ok: true, value: raw.query(sql).all(...(params as never[])) as Row[] } as DbResult<readonly Row[]>;
    },
    page: async <Row>(sql: string, params: readonly unknown[] = []) => {
      asked.push(sql);
      return { ok: true, value: raw.query(sql).all(...(params as never[])) as Row[] } as DbResult<readonly Row[]>;
    },
    mutate: async (mutation): Promise<DbResult<MutationAnswer>> => {
      posted.push(mutation);
      const failure = fail.shift();
      if (failure !== undefined) return { ok: false, error: failure };
      const kill = double.killAfter;
      double.killAfter = undefined;
      try {
        return {
          ok: true,
          value: raw.transaction((): MutationAnswer => {
            const { request } = mutation;
            const seen = raw
              .query('SELECT digest, result, version FROM requests WHERE caller = ? AND request_id = ?')
              .get(request.caller, request.requestId) as { digest: string; result: string; version: number } | null;
            if (seen !== null) return { replayed: true, result: seen.result, version: seen.version, statements: [] };
            const statements = mutation.statements.map((statement, index) => {
              if (kill !== undefined && index >= kill) throw new Error('killed');
              const query = raw.query(statement.sql);
              const params = (statement.params ?? []) as never[];
              if (statement.returning === true) {
                const rows = query.all(...params);
                return { changes: rows.length, rows };
              }
              const changes = query.run(...params).changes;
              if (statement.expectChanges !== undefined && changes !== statement.expectChanges)
                throw new Error('stale');
              return { changes };
            });
            if (kill !== undefined) throw new Error('killed');
            raw
              .query('INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES (?, ?, ?, ?, 0, 0)')
              .run(request.caller, request.requestId, request.digest, request.result);
            return { replayed: false, result: request.result, version: 0, statements };
          })(),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === 'killed') return { ok: false, error: { kind: 'timeout' } };
        if (message === 'stale') return { ok: false, error: { kind: 'stale', statement: 0, expected: 0, changes: 0 } };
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
