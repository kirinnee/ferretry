/**
 * THE ONE INBOX, as pure decisions over the ask rows a Find page holds: the Requests (the first group), then the agenda items under four filters.
 * Nothing here reads, sends or draws: `features/places` draws them, `ask-answer.ts` still decides what an answer is, and the daemon still stores
 * every row once.
 *
 * A Request is not an agenda item (owner, 25 Dec 2026): it has a list of its own, and every read of the items asks for `requests: 'none'`.
 * What counts as a Request is the MACHINE's word, never this file's: a row carries `request` when it is one (`requestMark`, Asks).
 */

import { AGENDA_FIRST_PAGE, type AskRow } from '../../contract/index.ts';
import { type AskAnswer, askAnswers } from './ask-answer.ts';
import { AGENDA_QUERY, type AskQuery } from './ask-find.ts';
import { actsOnAnswer } from './answer-acts.ts';
import { groupOf, needsYouCount, questionsFirst } from './group-asks.ts';
import { isHeldChange } from './held-change.ts';

const PLACES = ['inbox', 'topics', 'log'] as const;
export type Place = (typeof PLACES)[number];

export const PLACE_LABELS: Readonly<Record<Place, string>> = {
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

/** The Inbox's read: every open ask that is no Request, urgent first. */
export const OPEN_QUERY: AskQuery = AGENDA_QUERY;
/** The topics you follow. Never the topic an older build made beside a Request. */
export const TOPICS_QUERY: AskQuery = {
  state: ['open'],
  type: ['topic'],
  requests: 'none',
  sort: '-at',
  limit: AGENDA_FIRST_PAGE,
};
/**
 * Closed items, newest first: the Inbox's Done filter. A Request that is over stands here too (it asks for nothing any more, and Done says what became
 * of it); the small agenda an older build made beside it does not (`doneOf`).
 */
export const CLOSED_QUERY: AskQuery = { state: ['answered', 'dismissed'], sort: '-at', limit: AGENDA_FIRST_PAGE };

// ─── requests ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The open Requests, waiting and parked: a list of their own, the first group of the Inbox. What a Request is, is the machine's word (`request`). */
export const REQUESTS_QUERY: AskQuery = {
  state: ['open'],
  requests: 'only',
  sort: 'at',
  limit: AGENDA_FIRST_PAGE,
};

/** An open row the machine marked as a Request; a row without the mark is an item, whatever list it came in. */
const openRequests = (rows: readonly AskRow[], waiting: AskRow['waiting']): readonly AskRow[] =>
  rows.filter(row => row.state === 'open' && row.request !== undefined && row.waiting === waiting);

/** The Requests that wait on the owner, each once, as one queue: the one waiting longest first, a new one at the end. */
export const requestsOf = (rows: readonly AskRow[]): readonly AskRow[] =>
  openRequests(rows, 'owner')
    .filter(row => row.reply === undefined)
    .map((row, index) => ({ row, index }))
    .sort((a, b) => Date.parse(a.row.at) - Date.parse(b.row.at) || a.index - b.index)
    .map(({ row }) => row);

/** The Requests the owner put off, the one coming back first: they wait on nobody now, but stand where he can take them back. */
export const parkedRequestsOf = (rows: readonly AskRow[]): readonly AskRow[] =>
  [...openRequests(rows, 'snoozed')].sort(
    (a, b) => Date.parse(a.snoozedUntil ?? '') - Date.parse(b.snoozedUntil ?? '') || a.id.localeCompare(b.id),
  );

// ─── inbox ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const INBOX_FILTERS = ['needs', 'updates', 'later', 'done'] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export const INBOX_FILTER_LABELS: Readonly<Record<InboxFilter, string>> = {
  needs: 'Needs you',
  updates: 'Updates',
  later: 'Later',
  done: 'Done',
};

/** Which open filter an open Inbox row sits under: snoozed is Later, what needs him by `groupOf` (the rule of every number) Needs you, all else an Update. */
const openFilterOf = (row: AskRow): Exclude<InboxFilter, 'done'> =>
  row.waiting === 'snoozed' ? 'later' : groupOf(row) === 'needs-you' ? 'needs' : 'updates';

/**
 * Never a Request: the query leaves them out, and a row that still carries the machine's mark (a stale page) is not drawn here either. Nor what is with its
 * ferret since the owner replied (`with-ferret.ts`): in no list and in no number here, until that ferret puts something new on it. One they put off after
 * that stands under Later, as they said, and nowhere else.
 */
const isInboxRow = (row: AskRow): boolean =>
  row.state === 'open' &&
  row.type !== 'topic' &&
  row.request === undefined &&
  row.noticeAs !== 'seen' &&
  (row.reply === undefined || row.waiting === 'snoozed');

/** The rows under one open filter, in the order the page gave them; under Needs you the Got its stand after the questions. `done` reads the closed list instead: see {@link doneOf}. */
export const inboxRows = (rows: readonly AskRow[], filter: Exclude<InboxFilter, 'done'>): readonly AskRow[] => {
  const under = rows.filter(row => isInboxRow(row) && openFilterOf(row) === filter);
  return filter === 'needs' ? questionsFirst(under) : under;
};

/** What was there before notices counted: drawn under its own heading, with one press for all. */
export const olderNotices = (rows: readonly AskRow[]): readonly AskRow[] => rows.filter(row => row.noticeAs === 'old');

/**
 * What is over, newest first; a topic is never a Done row. A notice the owner has seen
 * is over for him though its raiser still holds it open, so the open rows are given too; so is an open item they wrote on whose ferret stands stopped.
 */
export const doneOf = (closed: readonly AskRow[], open: readonly AskRow[] = []): readonly AskRow[] => {
  // Answered and not done: it is with its ferret, whose own list names it.
  const over = closed.filter(row => row.state !== 'open' && row.type !== 'topic' && row.reply === undefined);
  const known = new Set(over.map(row => row.id));
  const seen = open.filter(
    row =>
      (row.noticeAs === 'seen' || (row.reply?.state === 'stopped' && row.waiting !== 'snoozed')) && !known.has(row.id),
  );
  return [...over, ...seen].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
};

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

/**
 * "Needs you" counts EVERYTHING that needs an action: the items under it AND the Requests above it (the owner, 2026-12-26), which come from a list
 * of their own. The items by {@link needsYouCount}, and every Request once, whatever its kind (an ended login is a notice and waits all the
 * same): the rule of the nav badge, so the two never differ.
 */
export const inboxCounts = (
  rows: readonly AskRow[],
  requests: readonly AskRow[] = [],
  parked: readonly AskRow[] = [],
): InboxCounts => ({
  needs: needsYouCount(rows.filter(row => row.request === undefined)) + requests.length,
  updates: inboxRows(rows, 'updates').length,
  // A Request he put off stands under Later only, so Later's number counts it (the nav badge does not: it is not waiting on him now).
  later: inboxRows(rows, 'later').length + parked.length,
});

/** The kinds a row can answer in place with ONE tap and no words: what the tap says is the answer's own label. */
const IN_PLACE: Readonly<Partial<Record<AskRow['type'], string>>> = {
  permission: 'Approve',
  notice: 'Got it',
  task: 'Done',
};

/** The one-tap answer a row's TYPE would give, whoever raised it: what an Approve, Done or Got it stands for. */
const typedAnswer = (row: AskRow): AskAnswer | undefined => {
  const label = IN_PLACE[row.type];
  if (label === undefined || row.state !== 'open') return undefined;
  const primary = askAnswers(row).find(answer => answer.primary);
  return primary === undefined || primary.needsText ? undefined : { ...primary, label };
};

/** A notice keeps "Got it" from anybody; any other answer is offered only where the raiser acts on it ({@link actsOnAnswer}). */
const mayAnswerInPlace = (row: AskRow): boolean => row.type === 'notice' || (actsOnAnswer(row) && !isHeldChange(row));

/** The one answer a row offers on its face, or `undefined` when it needs the owner's words, its own page or its raiser does not act. */
export const inPlaceAnswer = (row: AskRow): AskAnswer | undefined =>
  mayAnswerInPlace(row) ? typedAnswer(row) : undefined;

/**
 * What a row says INSTEAD of a one-tap answer it must not give: **Review** for an approval or a held change (its page shows what is
 * approved, or opens Settings), **Open** for any other answer whose raiser does not act. `undefined` when the row answers in
 * place or never would have. `agendaTap` is whether the row's agenda round would have given a "Got it" or "Use default", and
 * `first` the word of a round that is read on its page first (`opensFirst`: a choice of the Board, a to-do, a form).
 */
export const opensInstead = (
  row: AskRow,
  agendaTap = false,
  first?: 'Review' | 'Open' | undefined,
): 'Review' | 'Open' | undefined => {
  if (first !== undefined && row.state === 'open') return isHeldChange(row) ? 'Review' : first;
  if (row.state !== 'open' || mayAnswerInPlace(row)) return undefined;
  if (typedAnswer(row) === undefined && !(agendaTap && row.type === 'agenda')) return undefined;
  return row.type === 'permission' || isHeldChange(row) ? 'Review' : 'Open';
};
