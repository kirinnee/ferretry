import { ONE_OFF_COUNT, oneOffKey, REQUEST_ROW_SQL } from '../../../contract/v2/index.ts';
import { HUNG_ROW_SQL } from '../../lib/hung/statements.ts';
import { unwrap } from '../../lib/store/ports.ts';
import type { AgendaCountRow } from '../../lib/sync/agenda-summary.ts';
import type { AsksStore } from './asks-store.ts';

/**
 * The open asks grouped by what they wait on and their kind, a handful of rows back. An ask is `snoozed` while its
 * `snoozed_until` lies ahead of `?` (the same rule the list uses), else it waits on what its row says. The wake job clears an
 * expired snooze and announces the change, so a reload follows it. A Request that is stored as a notice (an approval on the phone, a login
 * that ended) is a group of its own, never among the notices, which ask nothing: a device that draws no line for it still knows that something
 * waits. What an older build made beside a request (its raise key says so) is in that group too.
 */
export const AGENDA_COUNT_SQL = `SELECT CASE WHEN kind = 'agenda' AND raise_key GLOB '${oneOffKey('*')}' THEN '${ONE_OFF_COUNT}' WHEN kind = 'notice' AND ${REQUEST_ROW_SQL} THEN '${ONE_OFF_COUNT}' ELSE kind END AS kind, CASE WHEN snoozed_until IS NOT NULL AND snoozed_until > ? THEN 'snoozed' ELSE waiting END AS waiting, count(*) AS n, max(raised_at) AS newest FROM asks WHERE state = 'open' AND NOT ${HUNG_ROW_SQL} GROUP BY 1, 2`;

/** What Device Sync's agenda summary reads of the asks worker. */
export class AsksSummaryDb {
  constructor(private readonly store: AsksStore) {}

  /** The groups as of `now` (an instant, as the store writes them). */
  async count(now: string): Promise<readonly AgendaCountRow[]> {
    return unwrap(await this.store.db.read<AgendaCountRow>(AGENDA_COUNT_SQL, [now]));
  }
}
