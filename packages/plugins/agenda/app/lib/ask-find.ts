/**
 * THE ONE SEAM TO THE ASK READS (G1): every read the Agenda screens make is a function here, and nothing else in this half
 * knows a route, a query string or a page shape. They are the daemon's GET routes (`GET /v1/agenda/asks`, `…/:ask` and the ask's `…/tabs`), each a pass-through of the v2
 * `find`, `show` and `child`. A2's summary rows and `since=` deltas plug in
 * HERE (a `sinceVersion` argument of {@link readAskPage}, the page's `reset`), and nowhere else.
 *
 * The list is a held read (`keep: true`): the page is held on this device, asked for again with its etag (`304` when nothing
 * moved), and {@link peekAskPage} draws it before the machine has answered. The held read and the peek are built from the
 * ONE {@link pageInit}, so the two always name the same key.
 */

import { ASK_KINDS } from '@ferretry/core-asks/contract/v2';
import { peekHeld, type HeldReadInit } from '@ferretry/kernel/manifest';
import {
  AGENDA_CHILD_PAGE,
  AGENDA_FIRST_PAGE,
  AskFullSchema,
  type AskFull,
  type AskRowsPage,
  AskRowsPageSchema,
  type AskTabsPage,
  AskTabsPageSchema,
} from '../../contract/index.ts';
import { agendaCall, agendaHeldRead, type AgendaCall } from './agenda-call.ts';
import { type AskTabText, joinTabs } from './ask-view.ts';

export const ASK_LIST = 'GET /v1/agenda/asks';
export const ASK_ONE = 'GET /v1/agenda/asks/:ask';
const ASK_CHILD = 'GET /v1/agenda/asks/:ask/:child';

/** The ask states a Find reads; `open` is the default. */
type AskStateName = 'open' | 'answered' | 'dismissed' | 'archived';

/** The Find query a screen asks for: the v2 query's fields, as the list read names them. */
export interface AskQuery {
  readonly state?: readonly AskStateName[];
  readonly type?: readonly string[];
  readonly in?: string;
  /** `only` the owner's Requests, or `none` of them; absent: both. */
  readonly requests?: 'only' | 'none';
  /** Only what is with its ferret since the owner replied. */
  readonly reply?: 'only';
  readonly sort?: '-at' | 'at' | '-urgency';
  readonly limit?: number;
  readonly cursor?: string;
}

/**
 * Every kind but a topic: a topic asks for nothing, so it is no item of the Agenda (owner, 25 Dec 2026). Left out where the rows are READ, so
 * topics never fill the page an item should stand on, nor make a count say "n+".
 */
const ITEM_KINDS = ASK_KINDS.filter(kind => kind !== 'topic');

/** The first screen's one query: every open item, urgent first, one page of 25 (PLAN §8). */
export const AGENDA_QUERY: AskQuery = {
  state: ['open'],
  type: ITEM_KINDS,
  requests: 'none',
  sort: '-urgency',
  limit: AGENDA_FIRST_PAGE,
};

/** What waits on the owner right now (the nav badge, the Needs you panel and `ferrets.needs-you`): one page, newest first. */
export const ME_QUERY: AskQuery = {
  state: ['open'],
  in: 'me',
  requests: 'none',
  sort: '-at',
  limit: AGENDA_FIRST_PAGE,
};

/** The Requests that wait on the owner right now, for the number on the Inbox: a list of their own, never mixed into the items. */
export const ME_REQUESTS_QUERY: AskQuery = { ...ME_QUERY, requests: 'only' };

/** One ferret's open items, for its panel. */
export const ferretQuery = (ferret: string): AskQuery => ({
  state: ['open'],
  type: ITEM_KINDS,
  in: `ferret:${ferret}`,
  requests: 'none',
  sort: '-urgency',
  limit: AGENDA_FIRST_PAGE,
});

/** What is with this ferret since the owner replied: answered ones, and those whose buttons are still there. Read only for this ferret's own list. */
export const withFerretQuery = (ferret: string): AskQuery => ({
  state: ['open', 'answered'],
  type: ITEM_KINDS,
  in: `ferret:${ferret}`,
  reply: 'only',
  sort: '-at',
  limit: AGENDA_FIRST_PAGE,
});

/** One ferret's open Requests: read only when its chat is about to say that nothing more waits. */
export const ferretRequestsQuery = (ferret: string): AskQuery => ({
  state: ['open'],
  in: `ferret:${ferret}`,
  requests: 'only',
  sort: 'at',
  limit: AGENDA_FIRST_PAGE,
});

/** The query string of a query, in a fixed key order so one query is always one held key. */
const queryStringOf = (query: AskQuery): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {};
  if (query.cursor !== undefined) out.cursor = query.cursor;
  if (query.in !== undefined) out.in = query.in;
  if (query.limit !== undefined) out.limit = String(query.limit);
  if (query.reply !== undefined) out.reply = query.reply;
  if (query.requests !== undefined) out.requests = query.requests;
  if (query.sort !== undefined) out.sort = query.sort;
  if (query.state !== undefined) out.state = query.state.join(',');
  if (query.type !== undefined) out.type = query.type.join(',');
  return out;
};

/** The one read of one page: the held read and the peek must name the same key, so both are built here. */
const pageInit = (query: AskQuery): HeldReadInit => ({ query: queryStringOf(query) });

/** A stable name for a query, for the store's slices. The cursor is not part of it. */
export const queryKey = (query: AskQuery): string => {
  const { cursor: _cursor, ...rest } = query;
  return JSON.stringify(queryStringOf(rest));
};

/** Reads one page of the list. `unchanged` says every byte was the page this device already held (`304`). */
export const readAskPage = async (
  client: AgendaCall,
  query: AskQuery,
): Promise<{ readonly page: AskRowsPage; readonly unchanged: boolean }> => {
  const answer = await agendaHeldRead(client, ASK_LIST, pageInit(query));
  return { page: AskRowsPageSchema.parse(answer.body), unchanged: answer.unchanged };
};

/** The page this device holds of a query, with no request; `undefined` when nothing is held or what is held no longer parses. */
export const peekAskPage = async (
  client: AgendaCall,
  query: AskQuery,
): Promise<{ readonly page: AskRowsPage; readonly savedAt: number } | undefined> => {
  const held = await peekHeld(client, ASK_LIST, pageInit(query));
  if (held === undefined) return undefined;
  const parsed = AskRowsPageSchema.safeParse(held.body);
  return parsed.success ? { page: parsed.data, savedAt: held.savedAt } : undefined;
};

/** One whole ask. */
export const readAsk = async (client: AgendaCall, ask: string): Promise<AskFull> =>
  AskFullSchema.parse(await agendaCall(client, ASK_ONE, { params: { ask } })) as AskFull;

/** The most tab pages one ask is read for: an ask holds at most 200,000 characters of tabs, which is one page of the daemon's. */
const TAB_PAGES = 6;

/** The ferret's own tabs of one ask, whole and in order. */
export const readAskTabs = async (client: AgendaCall, ask: string): Promise<readonly AskTabText[]> => {
  const rows: AskTabsPage['rows'] = [];
  let cursor: string | undefined;
  for (let page = 0; page < TAB_PAGES; page += 1) {
    const read = AskTabsPageSchema.parse(
      await agendaCall(client, ASK_CHILD, {
        params: { ask, child: 'tabs' },
        query: { limit: String(AGENDA_CHILD_PAGE), ...(cursor === undefined ? {} : { cursor }) },
      }),
    );
    rows.push(...read.rows);
    if (read.next === null) break;
    cursor = read.next;
  }
  return joinTabs(rows);
};
