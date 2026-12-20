import { unwrap } from '../../lib/store/ports.ts';
import type { AgendaCountRow } from '../../lib/sync/agenda-summary.ts';
import type { AsksStore } from './asks-store.ts';

/** The open asks grouped by what they wait on and their kind: one walk of `asks_state_at`'s open range, a handful of rows back. */
export const AGENDA_COUNT_SQL = `SELECT kind, waiting, count(*) AS n, max(raised_at) AS newest FROM asks WHERE state = 'open' GROUP BY kind, waiting`;

/** What Device Sync's agenda summary reads of the asks worker. */
export class AsksSummaryDb {
  constructor(private readonly store: AsksStore) {}

  async count(): Promise<readonly AgendaCountRow[]> {
    return unwrap(await this.store.db.read<AgendaCountRow>(AGENDA_COUNT_SQL));
  }
}
