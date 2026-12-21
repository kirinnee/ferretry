/**
 * HOW MANY CLOSED TASKS A BOARD READ LEAVES OUT (closed, not dropped, not archived), as the query scopes them. One
 * statement answered by `tasks_closed_count` alone: that index holds only those tasks, with every column a scope
 * narrows on, so the read costs the live closed tasks' index entries and never fetches a row (measured at 1.1M rows:
 * 650 ms through `tasks_archive`, which holds none of those columns).
 */
import type { DbResult } from '@ferretry/kernel/worker-db';
import { TASK_KIND_PREFIX } from '../../../contract/index.ts';
import type { ClosedCountScope } from '../../lib/board/index.ts';
import type { BoardDb } from './lazy-db.ts';

export const closedCountQuery = (
  scope: ClosedCountScope,
): { readonly sql: string; readonly params: readonly unknown[] } => {
  const where = [
    "category = 'closed'",
    'dropped = 0',
    'archived_at IS NULL',
    ...(scope.project === undefined ? [] : ['project = ?']),
    ...(scope.visibility === undefined ? [] : ['visibility = ?']),
    ...(scope.ferret === undefined ? [] : ['(owner = ? OR assignee = ?)']),
    ...(scope.kind === undefined ? [] : ['substr(id, 1, 1) = ?']),
  ];
  return {
    sql: `SELECT count(*) AS n FROM tasks INDEXED BY tasks_closed_count WHERE ${where.join(' AND ')} LIMIT 1`,
    params: [
      ...(scope.project === undefined ? [] : [scope.project]),
      ...(scope.visibility === undefined ? [] : [scope.visibility]),
      ...(scope.ferret === undefined ? [] : [scope.ferret, scope.ferret]),
      ...(scope.kind === undefined ? [] : [TASK_KIND_PREFIX[scope.kind]]),
    ],
  };
};

export const readClosedCount = async (
  db: Pick<BoardDb, 'read'>,
  scope: ClosedCountScope,
): Promise<DbResult<number>> => {
  const { sql, params } = closedCountQuery(scope);
  const rows = await db.read<{ n: number }>(sql, params);
  return rows.ok ? { ok: true, value: rows.value[0]?.n ?? 0 } : rows;
};
