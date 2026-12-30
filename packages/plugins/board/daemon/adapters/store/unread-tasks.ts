/**
 * The tasks with something the owner has not read (`contract/work-blocks.ts`), found by the row each of them has for it, never by a walk over the board. The
 * one that waits longest is first.
 */
import type { TaskId } from '../../../contract/index.ts';
import type { LaneRef } from '../../lib/board/index.ts';
import { UNREAD_LINK } from './card-rows.ts';
import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

/** More than anybody has at once; what is over it is on its lane's further pages. */
const MOST = 200;
const FROM = 'card_links l INDEXED BY card_links_state CROSS JOIN tasks k ON k.id = l.card_id';
const ORDER = `ORDER BY l.state_at, l.card_id LIMIT ${String(MOST)}`;
export const UNREAD_SQL = `SELECT k.id FROM ${FROM} WHERE l.kind = '${UNREAD_LINK}' ${ORDER}`;
export const UNREAD_IN_LANE_SQL = `SELECT k.id FROM ${FROM} WHERE l.kind = '${UNREAD_LINK}' AND k.project = ? AND k.lane = ? AND k.visibility = ? AND k.archived_at IS NULL ${ORDER}`;

export class UnreadTasks {
  constructor(private readonly db: Pick<BoardDb, 'read'>) {}

  /** All of them, on every board. */
  async all(): Promise<readonly TaskId[]> {
    return await this.ids(UNREAD_SQL, []);
  }

  async in(lane: LaneRef): Promise<readonly TaskId[]> {
    return await this.ids(UNREAD_IN_LANE_SQL, [lane.project, lane.lane, lane.visibility]);
  }

  private async ids(sql: string, params: readonly unknown[]): Promise<readonly TaskId[]> {
    const rows = await this.db.read<{ id: TaskId }>(sql, params);
    if (!rows.ok) throw refusalOf(rows.error);
    return rows.value.map(row => row.id);
  }
}
