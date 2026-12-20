import { unwrap } from '../../lib/store/ports.ts';
import type { AgendaCountRow } from '../../lib/sync/agenda-summary.ts';
import type { AsksStore } from './asks-store.ts';

/**
 * The open asks grouped by what they wait on and their kind, a handful of rows back. An ask is `snoozed` while its
 * `snoozed_until` lies ahead of `?` (the same rule the list uses), else it waits on what its row says. The wake job clears an
 * expired snooze and announces the change, so a reload follows it.
 */
export const AGENDA_COUNT_SQL = `SELECT kind, CASE WHEN snoozed_until IS NOT NULL AND snoozed_until > ? THEN 'snoozed' ELSE waiting END AS waiting, count(*) AS n, max(raised_at) AS newest FROM asks WHERE state = 'open' GROUP BY kind, 2`;

/** What Device Sync's agenda summary reads of the asks worker. */
export class AsksSummaryDb {
  constructor(private readonly store: AsksStore) {}

  /** The groups as of `now` (an instant, as the store writes them). */
  async count(now: string): Promise<readonly AgendaCountRow[]> {
    return unwrap(await this.store.db.read<AgendaCountRow>(AGENDA_COUNT_SQL, [now]));
  }
}
