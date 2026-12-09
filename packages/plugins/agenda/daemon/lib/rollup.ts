import type { AsksApiV2, AskRow } from '@ferretry/core-asks/contract/v2';
import {
  AGENDA_OPEN_DEFAULT_LIMIT,
  type AgendaOpenSession,
  type AgendaOpenPage,
  type AgendaOpenQuery,
} from '../../contract/index.ts';
import { readRows } from './find-pages.ts';
import { wireItem } from './board-wire.ts';

/** The most items one ferret carries in a roll-up page (the wire schema's bound). */
const MAX_PER_FERRET = 20;

/**
 * EVERY FERRET'S OPEN ASKS, ONE PAGE AT A TIME (docs/agenda.md § The roll-up).
 *
 * Built from v2 `find` pages (open asks, at most {@link MAX_FIND_PAGES} × 200 rows per request), grouped by the ferret that
 * raised them and answered in ferret-id order, so a page names where it stopped and the next one starts after it. A ferret
 * is never split across pages. Asks about the machine itself (no ferret) are the machine agenda's, not rolled up here.
 * The items are v1-shaped but built from rows, so they say less than a board did (see `board-wire.ts`). Only reads.
 */
export class AgendaRollup {
  constructor(private readonly asks: Pick<AsksApiV2, 'find'>) {}

  async page(query: AgendaOpenQuery): Promise<AgendaOpenPage> {
    const limit = query.limit ?? AGENDA_OPEN_DEFAULT_LIMIT;
    const after = query.after;
    const byFerret = new Map<string, AskRow[]>();
    const read = await readRows(this.asks, { state: ['open'], in: 'machine', sort: '-at' });
    const cut = read.truncated ? ({ truncated: true } as const) : {};
    for (const row of read.rows) {
      if (row.from === undefined) continue;
      byFerret.set(row.from, [...(byFerret.get(row.from) ?? []), row]);
    }
    const ids = [...byFerret.keys()].sort().filter(id => after === undefined || id > after);
    const sessions: AgendaOpenSession[] = [];
    let carried = 0;
    let last: string | undefined;
    for (const id of ids) {
      if (carried >= limit) return { sessions, next: last as string, ...cut };
      last = id;
      const rows = (byFerret.get(id) ?? []).slice(0, MAX_PER_FERRET);
      if (rows.length === 0) continue;
      sessions.push({ sessionId: id, items: rows.map(row => wireItem(row)) as AgendaOpenSession['items'] });
      carried += rows.length;
    }
    return { sessions, ...cut };
  }
}
