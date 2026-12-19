/**
 * An IN-PROCESS double of the kernel's `WorkerDb` (the test host starts no worker thread), over an in-memory `bun:sqlite`
 * built from the SAME schema the worker builds (`STANDARD_SCHEMA` + `LOOPS_SCHEMA`). It keeps the contract the store relies
 * on: a request stamp answers a replay with the stored result (another digest is a conflict), a guarded statement that
 * changes another number of rows rolls the whole mutation back (`stale`), `RETURNING` rows come back, and a page read must carry
 * a LIMIT. The real worker, deadline, cap and queue behaviour is the kernel's own and is tested there (W1).
 */
import { Database } from 'bun:sqlite';
import {
  type DbFailure,
  type DbResult,
  type Mutation,
  type MutationAnswer,
  STANDARD_SCHEMA,
  type WorkerDb,
} from '@ferretry/kernel/worker-db';
import { err, ok } from '@ferretry/std';
import { LOOPS_SCHEMA } from '../../daemon/lib/schema.ts';

class Rollback extends Error {
  constructor(readonly failure: DbFailure) {
    super(failure.kind);
  }
}

export interface MemoryDb extends WorkerDb {
  /** Reads for assertions: any SELECT. */
  rows<Row>(sql: string, params?: readonly unknown[]): readonly Row[];
  /** A row planted straight into the database, as a runner or a hand-made file's sync would have left it. */
  exec(sql: string, params?: readonly unknown[]): void;
}

export function memoryDb(nowMs: () => number = () => 0): MemoryDb {
  const db = new Database(':memory:');
  for (const statement of [...STANDARD_SCHEMA, ...LOOPS_SCHEMA]) db.run(statement);
  const select = <Row>(sql: string, params: readonly unknown[] = []): readonly Row[] =>
    db.query(sql).all(...(params as never[])) as Row[];
  const unsupported = async (): Promise<never> => {
    throw new Error('the loops test double does not serve the outbox');
  };

  const mutate = (mutation: Mutation): DbResult<MutationAnswer> => {
    const { request } = mutation;
    try {
      return db.transaction(() => {
        const seen = select<{ digest: string; result: string; version: number }>(
          'SELECT digest, result, version FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
          [request.caller, request.requestId],
        )[0];
        if (seen !== undefined) {
          if (seen.digest !== request.digest)
            throw new Rollback({ kind: 'conflict', caller: request.caller, requestId: request.requestId });
          return ok({ replayed: true, result: seen.result, version: seen.version, statements: [] });
        }
        const answers = mutation.statements.map((statement, index) => {
          const params = (statement.params ?? []) as never[];
          const rows = statement.returning === true ? (db.query(statement.sql).all(...params) as unknown[]) : undefined;
          const changes = rows === undefined ? db.query(statement.sql).run(...params).changes : rows.length;
          if (statement.expectChanges !== undefined && statement.expectChanges !== changes)
            throw new Rollback({ kind: 'stale', statement: index, expected: statement.expectChanges, changes });
          return rows === undefined ? { changes } : { changes, rows };
        });
        let version = select<{ v: number }>('SELECT coalesce(max(version), 0) AS v FROM changes LIMIT 1')[0]?.v ?? 0;
        for (const mark of mutation.changes ?? []) {
          db.query('INSERT INTO changes (entity, id, tombstone, at) VALUES (?, ?, ?, ?)').run(
            mark.entity,
            mark.id,
            mark.tombstone ? 1 : 0,
            nowMs(),
          );
          version += 1;
        }
        db.query(
          'INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(request.caller, request.requestId, request.digest, request.result, version, nowMs());
        return ok({ replayed: false, result: request.result, version, statements: answers });
      })();
    } catch (error) {
      if (error instanceof Rollback) return err(error.failure);
      return err({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    rows: select,
    exec: (sql, params = []) => {
      db.query(sql).run(...(params as never[]));
    },
    // The real worker refuses a point read over 1 MiB of JSON (`too-large`); the double keeps that rule too.
    read: async (sql, params) => {
      const rows = select(sql, params);
      const bytes = Buffer.byteLength(JSON.stringify(rows), 'utf8');
      return (bytes > 1024 * 1024 ? err({ kind: 'too-large', bytes, cap: 1024 * 1024 }) : ok(rows)) as never;
    },
    // The real worker refuses a page over 256 KiB of JSON (`too-large`); the double keeps that rule.
    page: async (sql, params) => {
      if (!/\blimit\s+(\d+|\?)/iu.test(sql))
        return err({ kind: 'failed', message: 'a page read must carry a LIMIT' }) as never;
      const rows = select(sql, params);
      const bytes = Buffer.byteLength(JSON.stringify(rows), 'utf8');
      return (bytes > 256 * 1024 ? err({ kind: 'too-large', bytes, cap: 256 * 1024 }) : ok(rows)) as never;
    },
    mutate: async mutation => mutate(mutation),
    claim: unsupported,
    complete: unsupported,
    release: unsupported,
    changesSince: unsupported,
    sweep: unsupported,
    inflight: () => 0,
    health: () => ({ state: 'up', restarts: 0, deadEffects: 0 }),
    close: async () => db.close(),
  };
}
