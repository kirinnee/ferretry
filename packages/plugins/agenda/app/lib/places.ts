/**
 * THE FOUR PLACES (docs/agenda.md "The four places"): Requests, Inbox, Topics and Log, as pure decisions over the ask rows a
 * Find page holds. Nothing here reads, sends or draws: `features/places` draws them, `ask-answer.ts` still decides what an
 * answer is, and the daemon still stores every row once. The Log is a VIEW (`places-log.ts`), never a second store.
 *
 * What counts as a Request: a row on the owner's turn that stops work and cannot wait for the next look at the Inbox. Today a
 * row says so in two ways: a secure entry (`input`, which only the shared Requests modal may take) and an interrupt-now
 * urgency (3). The ask fields that will say it outright (expiry, default, place) are not stored yet; when they are, THIS file is
 * the one place that changes.
 */

import { AGENDA_FIRST_PAGE, type AskRow } from '../../contract/index.ts';
import { type AskAnswer, askAnswers } from './ask-answer.ts';
import { AGENDA_QUERY, type AskQuery } from './ask-find.ts';

export const PLACES = ['requests', 'inbox', 'topics', 'log'] as const;
export type Place = (typeof PLACES)[number];

export const PLACE_LABELS: Readonly<Record<Place, string>> = {
  requests: 'Requests',
  inbox: 'Inbox',
  topics: 'Topics',
  log: 'Log',
};

/** The place the Inbox opens on when the address names none. */
const DEFAULT_PLACE: Place = 'inbox';

const PLACE_PARAMETER = 'place';

/** The place an address names (`?place=topics`); anything else is the Inbox. */
export const placeFromSearch = (search: string): Place => {
  const raw = new URLSearchParams(search).get(PLACE_PARAMETER);
  return PLACES.find(place => place === raw) ?? DEFAULT_PLACE;
};

/** The address of a place, from the Agenda page's own address. */
export const placeHref = (agendaHref: string, place: Place): string =>
  place === DEFAULT_PLACE ? agendaHref : `${agendaHref}?${PLACE_PARAMETER}=${place}`;

// ─── what each place reads ──────────────────────────────────────────────────────────────────────────────────────

/** Requests and the Inbox are ONE read: every open ask, urgent first. */
export const OPEN_QUERY: AskQuery = AGENDA_QUERY;
/** The topics you follow. */
export const TOPICS_QUERY: AskQuery = { state: ['open'], type: ['topic'], sort: '-at', limit: AGENDA_FIRST_PAGE };
/** Closed agendas, newest first: the Inbox's Done filter and the Log's first source. */
export const CLOSED_QUERY: AskQuery = { state: ['answered', 'dismissed'], sort: '-at', limit: AGENDA_FIRST_PAGE };
/** Archived topics, newest first: the Log's second source. */
export const ARCHIVED_QUERY: AskQuery = {
  state: ['archived'],
  type: ['topic'],
  sort: '-at',
  limit: AGENDA_FIRST_PAGE,
};

// ─── requests ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a row is a Request: open, on the owner's turn, and either a secure entry or interrupt-now. */
export const isRequest = (row: AskRow): boolean =>
  row.state === 'open' &&
  row.waiting === 'owner' &&
  row.type !== 'topic' &&
  row.type !== 'notice' &&
  (row.type === 'input' || row.urgency === 3);

/** Whether a Request opens the shared Requests modal (a secure entry); any other opens its own page. */
export const opensRequestModal = (row: AskRow): boolean => row.type === 'input';

/** The open Requests, most urgent first and, among equals, the one waiting longest (closest to its expiry) first. */
export const requestsOf = (rows: readonly AskRow[]): readonly AskRow[] =>
  rows
    .filter(isRequest)
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.urgency - a.row.urgency || Date.parse(a.row.at) - Date.parse(b.row.at) || a.index - b.index)
    .map(({ row }) => row);

// ─── inbox ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const INBOX_FILTERS = ['needs', 'updates', 'later', 'done'] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export const INBOX_FILTER_LABELS: Readonly<Record<InboxFilter, string>> = {
  needs: 'Needs an answer',
  updates: 'Updates',
  later: 'Later',
  done: 'Done',
};

/** Which open filter an open Inbox row sits under: snoozed is Later, a notice or a row resting on its ferret is an Update. */
const openFilterOf = (row: AskRow): Exclude<InboxFilter, 'done'> =>
  row.waiting === 'snoozed' ? 'later' : row.type === 'notice' || row.waiting === 'ferret' ? 'updates' : 'needs';

const isInboxRow = (row: AskRow): boolean => row.state === 'open' && row.type !== 'topic' && !isRequest(row);

/** The rows under one open filter, in the order the page gave them. `done` reads the closed list instead: see {@link doneOf}. */
export const inboxRows = (rows: readonly AskRow[], filter: Exclude<InboxFilter, 'done'>): readonly AskRow[] =>
  rows.filter(row => isInboxRow(row) && openFilterOf(row) === filter);

/** Closed agendas, newest first; a topic is never a Done row. */
export const doneOf = (rows: readonly AskRow[]): readonly AskRow[] =>
  rows
    .filter(row => row.state !== 'open' && row.type !== 'topic')
    .slice()
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

/** The most a badge counts exactly: a tab past it says `99+`. */
const BADGE_CEILING = 99;

/**
 * The words on a count badge. The counts come from the page's one read of the open asks (never a second counter); when that read
 * was CUT (more pages wait behind it) a count is only what was read, so it says `n+`, and `99+` past the ceiling, never an
 * exact-looking number it cannot stand behind.
 */
export const countLabel = (count: number, cut: boolean): string =>
  count > BADGE_CEILING ? `${BADGE_CEILING}+` : cut ? `${count}+` : String(count);

export type InboxCounts = Readonly<Record<Exclude<InboxFilter, 'done'>, number>>;

export const inboxCounts = (rows: readonly AskRow[]): InboxCounts => ({
  needs: inboxRows(rows, 'needs').length,
  updates: inboxRows(rows, 'updates').length,
  later: inboxRows(rows, 'later').length,
});

/** The kinds a row can answer in place with ONE tap and no words: what the tap says is the answer's own label. */
const IN_PLACE: Readonly<Partial<Record<AskRow['type'], string>>> = {
  permission: 'Approve',
  notice: 'Got it',
  task: 'Done',
};

/**
 * An open approval that must be SEEN before it is approved: MCP's, of a repository's hooks and servers. Its page shows every command
 * and has the only Approve that approves; a generic one approves nothing. Its row says Review and opens the page.
 */
export const opensForReview = (row: AskRow): boolean =>
  row.state === 'open' && row.type === 'permission' && row.raiser === 'mcp';

/** The one answer a row offers on its face, or `undefined` when it needs the owner's words or its own page. */
export const inPlaceAnswer = (row: AskRow): AskAnswer | undefined => {
  const label = IN_PLACE[row.type];
  if (label === undefined || row.state !== 'open' || opensForReview(row)) return undefined;
  const primary = askAnswers(row).find(answer => answer.primary);
  return primary === undefined || primary.needsText ? undefined : { ...primary, label };
};
