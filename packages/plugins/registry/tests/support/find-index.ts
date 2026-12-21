/** Find's real index over an in-memory database, and timers that fire only when a test says so. */
import { Database } from 'bun:sqlite';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { openFindStore } from '../../daemon/adapters/find/index-store.ts';
import type { FindIndex, FindStore } from '../../daemon/lib/find/port.ts';

const handle = (): SqliteHandle => {
  const database = new Database(':memory:', { strict: true });
  return {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
};

export function memoryIndex(): { readonly index: FindIndex; readonly store: FindStore } {
  const store = openFindStore(handle());
  const index = Object.fromEntries(
    Object.entries(store).map(([op, run]) => [
      op,
      async (...args: readonly unknown[]) => (run as (...given: readonly unknown[]) => unknown)(...args),
    ]),
  ) as unknown as FindIndex;
  return { index, store };
}

export function handTimers() {
  const timers = new Map<number, { readonly ms: number; readonly run: () => void }>();
  let next = 0;
  return {
    after: (ms: number, run: () => void) => {
      const id = next++;
      timers.set(id, { ms, run });
      return () => {
        timers.delete(id);
      };
    },
    /** Fires every timer waiting now, or only those of one length. */
    fire: (ms?: number) => {
      for (const [id, timer] of [...timers]) {
        if (ms !== undefined && timer.ms !== ms) continue;
        timers.delete(id);
        timer.run();
      }
    },
    pending: () => timers.size,
  };
}
