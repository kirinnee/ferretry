/**
 * THE IDS OF THE TASKS A FERRET HOLDS OR WORKS ON, closed ones included, archived ones not, and never a card: asked at every
 * `fy agenda all`, by a lead that may hold hundreds. Two index ranges (`tasks_owner`, `tasks_assignee`), each in id order, merged
 * without a sort; no document is read and no history is joined.
 */
import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

export const FERRET_TASK_IDS_SQL =
  'SELECT id FROM tasks WHERE owner = ?1 AND archived_at IS NULL UNION SELECT id FROM tasks WHERE assignee = ?1 AND archived_at IS NULL';

export async function readFerretTaskIds(db: Pick<BoardDb, 'read'>, ferret: string): Promise<readonly string[]> {
  const rows = await db.read<{ id: string }>(FERRET_TASK_IDS_SQL, [ferret]);
  if (!rows.ok) throw refusalOf(rows.error);
  return rows.value.map(row => row.id);
}
