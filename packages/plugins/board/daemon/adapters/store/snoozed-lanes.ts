/**
 * HOW MANY OF A LANE'S TASKS ARE SNOOZED: the number the lane headers need to tell Parked from the lane a snoozed old
 * task is stored in. A snoozed task with no Work block stays stored under its old lane but reads as `parked`
 * (`snoozeHolds`, the rule `TaskView.lane` uses), so a stored lane's count is two numbers: those still open and those
 * snoozed. The snooze lives in the card body; `tasks_snoozed` is an expression index of only the cards that carry one (no backfill, nothing
 * written), per project: the read walks one project's snoozed cards through that index alone, never the open set of the
 * whole machine and never a card row.
 */
import type { DbResult } from '@ferretry/kernel/worker-db';
import type { BoardProjectId } from '../../../contract/index.ts';
import { snoozeHolds } from '../../lib/work/view-facts.ts';
import { DROPPED_FILTER_SQL, SNOOZED_FILTER_SQL, SNOOZED_UNTIL_SQL } from './board-db-schema.ts';
import type { BoardDb } from './lazy-db.ts';

/** One project's snoozed cards: the stored lane and the instant each snooze ends, from `tasks_snoozed` alone. */
export const SNOOZED_LANES_SQL = `SELECT lane, ${SNOOZED_UNTIL_SQL} AS until FROM tasks INDEXED BY tasks_snoozed WHERE project = ? AND ${SNOOZED_FILTER_SQL} LIMIT 5000`;

/** One project's dropped cards per stored lane (a dropped card reads as Done wherever it is stored), from `tasks_dropped` alone. */
export const DROPPED_LANES_SQL = `SELECT lane, count(*) AS n FROM tasks INDEXED BY tasks_dropped WHERE project = ? AND ${DROPPED_FILTER_SQL} GROUP BY lane LIMIT 500`;

export interface SnoozedLaneRow {
  readonly lane: string;
  readonly until: string | null;
}

/** Each stored lane's snoozed tasks as of `nowMs`: a snooze past its deadline counts as open again. */
export const snoozedLaneCounts = (rows: readonly SnoozedLaneRow[], nowMs: number): Readonly<Record<string, number>> => {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (row.until === null || !snoozeHolds(row.until, nowMs)) continue;
    counts[row.lane] = (counts[row.lane] ?? 0) + 1;
  }
  return counts;
};

/** The project's snoozed share of each stored lane's count as of `nowMs`, read from the index in one statement. */
export const readSnoozed = async (
  db: Pick<BoardDb, 'page'>,
  project: BoardProjectId,
  nowMs: number,
): Promise<DbResult<Readonly<Record<string, number>>>> => {
  const rows = await db.page<SnoozedLaneRow>(SNOOZED_LANES_SQL, [project]);
  return rows.ok ? { ok: true, value: snoozedLaneCounts(rows.value, nowMs) } : rows;
};

/** The project's dropped cards in each stored lane, from the index in one statement: Done's share of an unread lane. */
export const readDropped = async (
  db: Pick<BoardDb, 'page'>,
  project: BoardProjectId,
): Promise<DbResult<Readonly<Record<string, number>>>> => {
  const rows = await db.page<{ lane: string; n: number }>(DROPPED_LANES_SQL, [project]);
  return rows.ok ? { ok: true, value: Object.fromEntries(rows.value.map(row => [row.lane, row.n])) } : rows;
};
