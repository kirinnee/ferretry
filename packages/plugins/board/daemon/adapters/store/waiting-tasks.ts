/**
 * THE TASKS THAT WAIT ON THE OWNER IN A PROJECT'S TO-TEST LANES: how many stand in each, which one when there is one, and
 * which of some named tasks are among them. ONE rule for all three, so the number and where it leads never disagree: public,
 * not archived, not dropped, stored in one of the lanes, and not snoozed there (a snoozed old task reads as Parked).
 *
 * The count is one statement over two covering indexes with no cap on either side (`tasks_lane_count` less the snoozes of
 * `tasks_snoozed` that still hold), so it counts a damaged row as the board's own lane header does. The other two read ids only: never a task's body, its history or its links.
 */
import type { DbResult } from '@ferretry/kernel/worker-db';
import type { BoardProjectId, TaskId } from '../../../contract/index.ts';
import { SNOOZED_FILTER_SQL, SNOOZED_UNTIL_SQL } from './board-db-schema.ts';
import type { BoardDb } from './lazy-db.ts';

const LANES = 'lane IN (SELECT value FROM json_each(?))';

const COUNTS_SQL = `SELECT held.lane AS lane, held.n - coalesce(parked.n, 0) AS n
  FROM (SELECT lane, count(*) AS n FROM tasks WHERE project = ? AND visibility = 'public' AND archived_at IS NULL AND dropped = 0 GROUP BY lane) held
  LEFT JOIN (SELECT lane, count(*) AS n FROM tasks INDEXED BY tasks_snoozed WHERE project = ? AND ${SNOOZED_FILTER_SQL} AND ${SNOOZED_UNTIL_SQL} > ? GROUP BY lane) parked
    ON parked.lane = held.lane
  WHERE held.lane IN (SELECT value FROM json_each(?)) LIMIT 500`;

/** Snoozed where it stands, by the count's own filter; and a damaged body (a quarantined task, which cannot be opened) is never named. */
const WAITS_SQL = `project = ? AND ${LANES} AND visibility = 'public' AND archived_at IS NULL AND dropped = 0 AND json_valid(body) AND NOT (${SNOOZED_FILTER_SQL} AND ${SNOOZED_UNTIL_SQL} > ?)`;
const ONE_SQL = `SELECT id FROM tasks WHERE ${WAITS_SQL} LIMIT 1`;
/** Ids asked about in one statement: the answer is at most these ids, far under the worker's read cap. */
const AMONG_CHUNK = 5_000;
const AMONG_SQL = `SELECT id FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND ${WAITS_SQL} LIMIT ${String(AMONG_CHUNK)}`;

const unwrap = <T>(answer: DbResult<T>): T => {
  if (answer.ok) return answer.value;
  throw new Error(`the tasks that wait could not be read: ${answer.error.kind}`);
};

export class WaitingTasks {
  constructor(
    private readonly db: Pick<BoardDb, 'read'>,
    private readonly nowMs: () => number,
  ) {}

  /** A stored instant is normalised UTC text, so it compares as text. */
  private now(): string {
    return new Date(this.nowMs()).toISOString();
  }

  /** How many wait in each of these lanes; a lane with none may be left out. */
  async counts(project: BoardProjectId, lanes: readonly string[]): Promise<Readonly<Record<string, number>>> {
    const rows = unwrap(
      await this.db.read<{ lane: string; n: number }>(COUNTS_SQL, [
        project,
        project,
        this.now(),
        JSON.stringify(lanes),
      ]),
    );
    return Object.fromEntries(rows.map(row => [row.lane, row.n]));
  }

  /** One of them: THE one, when the count is one. */
  async one(project: BoardProjectId, lanes: readonly string[]): Promise<TaskId | undefined> {
    const rows = unwrap(await this.db.read<{ id: TaskId }>(ONE_SQL, [project, JSON.stringify(lanes), this.now()]));
    return rows[0]?.id;
  }

  /** Which of these tasks are among them. */
  async among(project: BoardProjectId, lanes: readonly string[], ids: readonly TaskId[]): Promise<ReadonlySet<TaskId>> {
    const found = new Set<TaskId>();
    for (let at = 0; at < ids.length; at += AMONG_CHUNK) {
      const asked = JSON.stringify(ids.slice(at, at + AMONG_CHUNK));
      const params = [asked, project, JSON.stringify(lanes), this.now()];
      for (const row of unwrap(await this.db.read<{ id: TaskId }>(AMONG_SQL, params))) found.add(row.id);
    }
    return found;
  }
}
