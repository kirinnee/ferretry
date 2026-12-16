/**
 * HOW MANY OF A LANE'S TASKS ARE SNOOZED: the number the lane headers need to tell Parked from the lane a snoozed old
 * task is stored in. A snoozed task with no Work block stays stored under its old lane but reads as `parked`
 * (`snoozeHolds`, the rule `TaskView.lane` uses), so a stored lane's count is two numbers: those still open and those
 * snoozed. The snooze lives in the card body, so this reads only the cards that carry one (the open-set index, the
 * board's own bound of 5,000 open public cards), never every card's body.
 */
import { snoozeHolds } from '../../lib/work/view-facts.ts';

/** Public open cards whose body says they are snoozed in the lane they are stored in, and are not Work tasks. */
export const SNOOZED_LANES_SQL =
  `SELECT lane, json_extract(body, '$.snoozed.until') AS until FROM tasks INDEXED BY tasks_open ` +
  `WHERE project = ? AND visibility = 'public' AND archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed') ` +
  `AND json_extract(body, '$.snoozed.laneId') = lane AND json_extract(body, '$.work') IS NULL LIMIT 5000`;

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
