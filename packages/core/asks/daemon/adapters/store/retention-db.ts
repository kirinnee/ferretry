import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import type { AsksRetentionStore } from '../../lib/retention/ports.ts';
import { unwrap } from '../../lib/store/ports.ts';
import { keepWords } from '../../lib/topics/keep-words.ts';
import type { AsksStore } from './asks-store.ts';

/**
 * The closed asks of one state due for archive: `asks_sweep (state, closed_at)` is the range, and the row id (the rowid) is
 * the tie-break the index already carries, so it is one ordered index walk with no sort. One statement per closed state; the
 * adapter merges the two oldest-first pages.
 */
export const DUE_ARCHIVE_SQL = `SELECT id, closed_at AS at, version FROM asks WHERE state = ? AND closed_at <= ? ORDER BY closed_at, id LIMIT ?`;

/** One archive: the state guard (only a closed ask moves), then every version but the last goes. */
const ARCHIVE_STATEMENTS = (id: number, version: number, kind: string) =>
  [
    {
      // The version the job listed it at: an ask that moved on since (an agenda whose thread went on and was answered again) changes nothing.
      sql: "UPDATE asks SET state = 'archived', version = version + 1 WHERE id = ? AND state IN ('answered', 'dismissed') AND version = ?",
      params: [id, version],
      expectChanges: 1,
    },
    // An agenda keeps what was said on it (History), every other ask its last words alone.
    ...(kind === 'agenda'
      ? keepWords(id, 1)
      : [
          {
            sql: 'DELETE FROM ask_versions WHERE ask_id = ? AND v < (SELECT MAX(v) FROM ask_versions WHERE ask_id = ?)',
            params: [id, id],
          },
        ]),
  ] as const;

const numberOf = (id: string): number | undefined =>
  /^A[1-9][0-9]{0,14}$/u.test(id) ? Number(id.slice(1)) : undefined;

/** Asks' retention queries over the asks worker. Every call is one deadline-bound message; every list is one index range. */
export class AsksRetentionDb implements AsksRetentionStore {
  constructor(private readonly store: AsksStore) {}

  async dueToArchive(
    closedBy: string,
    limit: number,
  ): Promise<readonly { readonly id: string; readonly at: string; readonly version: number }[]> {
    const pages = await Promise.all(
      (['answered', 'dismissed'] as const).map(async state =>
        unwrap(
          await this.store.db.page<{ id: number; at: string; version: number }>(DUE_ARCHIVE_SQL, [
            state,
            closedBy,
            limit,
          ]),
        ),
      ),
    );
    return pages
      .flat()
      .sort((a, b) => (a.at === b.at ? a.id - b.id : a.at < b.at ? -1 : 1))
      .slice(0, limit)
      .map(row => ({ id: `A${row.id}`, at: row.at, version: row.version }));
  }

  async archive(input: { readonly id: string; readonly version?: number }): ReturnType<AsksRetentionStore['archive']> {
    const id = numberOf(input.id);
    if (id === undefined) return { result: 'gone' };
    const row = await this.store.ask(id);
    if (row === undefined) return { result: 'gone' };
    if (row.state === 'archived') return { result: 'already' };
    if (row.state === 'open') return { result: 'open' };
    const done = await this.store.commit({
      request: {
        caller: SELF_CALLER,
        requestId: `archive:A${id}`,
        digest: requestDigest('archive'),
        result: '{}',
      },
      statements: [...ARCHIVE_STATEMENTS(id, input.version ?? row.version, row.kind)],
      changes: [{ entity: 'ask', id: `A${id}`, tombstone: false }],
    });
    // The guard missed: somebody archived it first, it moved on since the job listed it, or it is open after all. Read again to say which.
    if (!done.ok && done.error.kind === 'stale') {
      const now = await this.store.ask(id);
      if (now?.state === 'archived') return { result: 'already' };
      if (now === undefined) return { result: 'gone' };
      return { result: now.state === 'open' ? 'open' : 'moved' };
    }
    // The same archive twice (one request id): the first did it, this one changed nothing.
    if (unwrap(done).replayed) return { result: 'already' };
    return { result: 'archived', ...(row.from_ferret === null ? {} : { ferret: row.from_ferret }) };
  }
}
