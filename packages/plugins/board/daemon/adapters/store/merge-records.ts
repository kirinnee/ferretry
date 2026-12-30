/**
 * WHERE A MERGE IS KEPT (`lib/board/merge/record.ts`): one row of `card_links`, under a key that is no task's (`joined:F8`), so that no write of a task,
 * which replaces the rows of its own id, ever takes it away. It is no table of its own on purpose: an older build calls a file with a table it
 * does not know a newer one and opens none of it, and the way back would be shut. That build reads only the kinds of rows it knows, so the row
 * lies still there, and the merge stands again under the newer build.
 *
 *   card_id `joined:F8` · kind `joined-into` · ref `F2` · state `stands` or `undone` · state_at the record as JSON (no index holds that column)
 */
import type { TaskId } from '../../../contract/index.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { BoardUnavailableError } from '../../lib/board/errors.ts';
import type { MergedBranch, MergeRecords, MergeWay } from '../../lib/board/merge/ports.ts';
import { type MergeRecord, MergeRecordSchema } from '../../lib/board/merge/record.ts';
import type { BoardDb } from './lazy-db.ts';

const KEY = 'joined:';
const KIND = 'joined-into';
const STANDS = 'stands';
const UNDONE = 'undone';
/** Rows one read takes. */
const PAGE = 200;

/** The old task as it is now still has the drop the record was made with. */
const DROP_COUNTS = "json_extract(t.body, '$.dropped.at') = json_extract(l.state_at, '$.droppedAt')";
const FROM = `FROM card_links l JOIN tasks t ON t.id = substr(l.card_id, ${KEY.length + 1})`;

export const MERGE_OF_SQL = `SELECT l.state, l.state_at AS record, ${DROP_COUNTS} AS counts ${FROM} WHERE l.card_id = ? AND l.kind = '${KIND}' LIMIT 1`;
export const MERGED_INTO_SQL = `SELECT l.state_at AS record ${FROM} WHERE l.kind = '${KIND}' AND l.ref = ? AND l.state = '${STANDS}' AND ${DROP_COUNTS} AND l.card_id > ? ORDER BY l.card_id LIMIT ${PAGE}`;
export const MERGE_WAYS_SQL = `SELECT l.card_id AS key, l.ref AS into_id, json_extract(l.state_at, '$.branch') AS branch ${FROM} WHERE l.kind = '${KIND}' AND l.state = '${STANDS}' AND ${DROP_COUNTS} AND l.card_id > ? ORDER BY l.card_id LIMIT ${PAGE}`;

export const MERGES_SINCE_SQL = `SELECT l.state, l.state_at AS record, ${DROP_COUNTS} AS counts ${FROM} WHERE l.kind = '${KIND}' AND (json_extract(l.state_at, '$.at') > ?1 OR json_extract(l.state_at, '$.undoneAt') > ?1) ORDER BY json_extract(l.state_at, '$.at') DESC LIMIT ${PAGE}`;

/**
 * Whoever stood on the one task stands on the other, in the same write: a ferret's "done" is about the task it stands on, so there is no moment, and
 * no restart, in which it stands on the wrong one. One that took another task since keeps that.
 */
const FOLLOWS_SQL = `UPDATE focus_rows SET
  task = CASE WHEN json_valid(task) = 0 THEN task WHEN json_extract(task, '$.id') = ?1 THEN json_set(task, '$.id', ?2) ELSE task END,
  anchor = CASE WHEN json_valid(anchor) = 0 OR ?3 = 0 THEN anchor WHEN json_extract(anchor, '$.id') = ?1 THEN json_set(anchor, '$.id', ?2) ELSE anchor END
  WHERE ferret = ?4`;
const follows = ({ on, anchored }: MergeRecord, from: string, to: string): readonly Statement[] =>
  on.map(ferret => ({ sql: FOLLOWS_SQL, params: [from, to, anchored.includes(ferret) ? 1 : 0, ferret] }));

/** The record of a new merge; one that was taken back before gives its place to it. */
export const madeStatements = (record: MergeRecord): readonly Statement[] => [
  { sql: 'DELETE FROM card_links WHERE card_id = ?', params: [`${KEY}${record.old}`] },
  {
    sql: 'INSERT INTO card_links (card_id, kind, ref, state, state_at) VALUES (?, ?, ?, ?, ?)',
    params: [`${KEY}${record.old}`, KIND, record.into, STANDS, JSON.stringify(record)],
    expectChanges: 1,
  },
  ...follows(record, record.old, record.into),
];

/** The end of a merge that stood: a second one at the same moment finds none and stores nothing. */
export const undoneStatements = (record: MergeRecord, at: string): readonly Statement[] => [
  {
    sql: `UPDATE card_links SET state = '${UNDONE}', state_at = json_set(state_at, '$.undoneAt', ?) WHERE card_id = ? AND kind = '${KIND}' AND ref = ? AND state = '${STANDS}'`,
    params: [at, `${KEY}${record.old}`, record.into],
    expectChanges: 1,
  },
  ...follows(record, record.into, record.old),
];

const recordOf = (text: string): MergeRecord => {
  const parsed = MergeRecordSchema.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new BoardUnavailableError(`a merge record does not parse: ${parsed.error.issues[0]?.message ?? ''}`);
  return parsed.data;
};

export class SqliteMergeRecords implements MergeRecords {
  constructor(private readonly db: Pick<BoardDb, 'read'>) {}

  async of(old: TaskId) {
    const [row] = await this.read<{ state: string; record: string; counts: number }>(MERGE_OF_SQL, [`${KEY}${old}`]);
    return row === undefined
      ? undefined
      : { record: recordOf(row.record), stands: row.state === STANDS && row.counts === 1 };
  }

  async into(id: TaskId): Promise<readonly MergeRecord[]> {
    const found: MergeRecord[] = [];
    for (let after = ''; ; ) {
      const rows = await this.read<{ record: string }>(MERGED_INTO_SQL, [id, after]);
      found.push(...rows.map(row => recordOf(row.record)));
      const last = found.at(-1);
      if (rows.length < PAGE || last === undefined) break;
      after = `${KEY}${last.old}`;
    }
    return found.sort((left, right) => left.at.localeCompare(right.at));
  }

  async ways(): Promise<readonly MergeWay[]> {
    return await this.standing();
  }

  async branches(): Promise<readonly MergedBranch[]> {
    return (await this.standing()).flatMap(({ old, into, branch }) =>
      branch === undefined ? [] : [{ old, into, branch }],
    );
  }

  async recent(since: string) {
    const rows = await this.read<{ state: string; record: string; counts: number }>(MERGES_SINCE_SQL, [since]);
    return rows.map(row => ({ record: recordOf(row.record), stands: row.state === STANDS && row.counts === 1 }));
  }

  private async standing(): Promise<readonly (MergeWay & { readonly branch?: string })[]> {
    const found: (MergeWay & { readonly branch?: string })[] = [];
    for (let after = ''; ; ) {
      const rows = await this.read<{ key: string; into_id: string; branch: string | null }>(MERGE_WAYS_SQL, [after]);
      for (const row of rows) {
        const branch = row.branch === null ? undefined : (JSON.parse(row.branch) as MergeRecord['branch']);
        found.push({
          old: row.key.slice(KEY.length) as TaskId,
          into: row.into_id as TaskId,
          ...(branch === undefined || branch.carried ? {} : { branch: branch.name }),
        });
      }
      const last = rows.at(-1);
      if (rows.length < PAGE || last === undefined) return found;
      after = last.key;
    }
  }

  private async read<T>(sql: string, params: readonly unknown[]): Promise<readonly T[]> {
    const rows = await this.db.read<T>(sql, params);
    if (!rows.ok) throw BoardUnavailableError.fromFailure(rows.error, 'the merges of tasks could not be read');
    return rows.value;
  }
}
