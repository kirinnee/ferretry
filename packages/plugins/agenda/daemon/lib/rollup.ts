import { type AsksApiV2, type AskItem, type AskRow, isRightQuestionRow } from '@ferretry/core-asks/contract/v2';
import {
  AGENDA_OPEN_DEFAULT_LIMIT,
  AGENDA_OPEN_SUMMARY,
  AGENDA_SUMMARY_OMITS,
  type AgendaOpenSession,
  type AgendaOpenPage,
  type AgendaOpenQuery,
} from '../../contract/index.ts';
import { readRows } from './find-pages.ts';
import { wireItem } from './board-wire.ts';

/** One item as a list row (`view=summary`): the prose a list row never draws is left off the item and off each revision's `previous`. */
const without = <Shape extends object>(value: Shape): Shape => {
  const row = { ...value } as Record<string, unknown>;
  for (const field of AGENDA_SUMMARY_OMITS) delete row[field];
  return row as Shape;
};
// A row-built item carries no revisions (a v2 row has none), so the summary is just the item without its long prose.
const summaryRow = (item: AskItem): AskItem => without(item);

/** The most items one GROUP of a page carries: the wire schema's bound, which every reader out there checks. */
const GROUP_MAX = 20;

/**
 * EVERY FERRET'S OPEN ASKS, ONE PAGE AT A TIME (docs/agenda.md § The roll-up).
 *
 * Built from v2 `find` pages (open asks, at most {@link MAX_FIND_PAGES} × 200 rows per request), grouped by the ferret that
 * raised them and answered in ferret-id order, so a page names where it stopped and the next one starts after it. A ferret
 * is never split across pages; one with more than {@link GROUP_MAX} asks comes as several groups, one behind the other, so that none of its asks is left out. Asks about the machine itself (no ferret) are the machine agenda's, not rolled up here.
 * The items are v1-shaped but built from rows, so they say less than a board did (see `board-wire.ts`). Only reads.
 */
export class AgendaRollup {
  constructor(private readonly asks: Pick<AsksApiV2, 'find'>) {}

  async page(query: AgendaOpenQuery): Promise<AgendaOpenPage> {
    const limit = query.limit ?? AGENDA_OPEN_DEFAULT_LIMIT;
    const after = query.after;
    const summary = query.view === AGENDA_OPEN_SUMMARY;
    const byFerret = new Map<string, AskRow[]>();
    const read = await readRows(this.asks, { state: ['open'], in: 'machine', requests: 'none', sort: '-at' });
    // The merge, push, GitHub-command and tool questions are Requests now, but an assistant connected to Ferretry still finds and lists them
    // (it answers "in the app", as it always did): they are read beside the rest, and no other Request is (a held setting, a code, a sign-in).
    const requests = await readRows(this.asks, { state: ['open'], in: 'machine', requests: 'only', sort: '-at' });
    const cut = read.truncated || requests.truncated ? ({ truncated: true } as const) : {};
    for (const row of [...read.rows, ...requests.rows.filter(each => isRightQuestionRow(each))]) {
      // A topic asks for nothing, so it is no item (docs/topics.md § Topic).
      if (row.from === undefined || row.type === 'topic') continue;
      byFerret.set(row.from, [...(byFerret.get(row.from) ?? []), row]);
    }
    const ids = [...byFerret.keys()].sort().filter(id => after === undefined || id > after);
    const sessions: AgendaOpenSession[] = [];
    let carried = 0;
    let last: string | undefined;
    for (const id of ids) {
      if (carried >= limit) return { sessions, next: last as string, ...cut };
      last = id;
      const rows = byFerret.get(id) ?? [];
      for (let at = 0; at < rows.length; at += GROUP_MAX)
        sessions.push({
          sessionId: id,
          items: rows
            .slice(at, at + GROUP_MAX)
            .map(row => (summary ? summaryRow(wireItem(row)) : wireItem(row))) as AgendaOpenSession['items'],
        });
      carried += rows.length;
    }
    return { sessions, ...cut };
  }
}
