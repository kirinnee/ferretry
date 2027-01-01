/**
 * WHAT THE END IS, for every view that comes to one: Answer quickly ({@link endCounts}), the chat of one ferret ({@link ferretEnd}) and the Inbox's own
 * list (docs/agenda.md "Answer quickly"). Pure: nothing here reads or draws.
 *
 * SKIPPED  items skipped in this pass that are still open in the list now (answered or closed elsewhere drops out).
 * NEW      items open in the list that were not skipped in this pass and are not on their way out: the ones the deck did not open with,
 *          and the ones answered or put off here that the list dropped and holds again (a Later fell due, something reopened them).
 * TYPED    typed values and secrets: never in the deck, always in the list.
 * PUT OFF  everything under Later, whenever it was put there, and a Later of this pass the list does not show yet. Not open, and not "empty" either.
 * ELSEWHERE what is open and the deck does not hold: the Requests (a list of their own), the rows of the other filter, and whatever a cut read
 *          may still hide. Never "empty" while one waits or while the read was cut.
 * EMPTY    skipped, new, typed, elsewhere and put off are all 0 and the read was not cut. Never "empty" while one waits.
 */

import type { AskRow } from '../../../contract/index.ts';
import type { AskList } from '../../lib/ask-store.ts';
import { backAt } from '../../lib/later-times.ts';
import { type InboxFilter, inboxRows } from '../../lib/places.ts';
import { arrivals, isTyped } from './deck-order.ts';

type Counted = Pick<AskRow, 'id' | 'urgency' | 'at' | 'type' | 'gotIt' | 'request'>;

type Id = AskRow['id'];

/** What is open outside the deck's own rows. Requests put off are not in it: they wait on nobody now. */
export interface Elsewhere {
  /** Open Requests (the Requests list is never in the deck). */
  readonly requests: number;
  /** Open updates, when the deck holds the questions. */
  readonly updates: number;
  /** Open items that need the owner, when the deck holds the updates. */
  readonly needs: number;
  /** The read of the list was cut: more may wait behind it. */
  readonly cut: boolean;
  /** Moves of a ferret the owner picked that the computer is still making (`moving-items.ts`): one that fails asks again. */
  readonly moves?: number;
  /** This device has no connection, so those moves are still to be sent. */
  readonly unsent?: boolean;
}

/** A deck that holds the whole place. */
const NOTHING_ELSEWHERE: Elsewhere = { requests: 0, updates: 0, needs: 0, cut: false };

/** What the page's lists hold that a deck of `filter` does not: the other filter's rows, the Requests, and whether the read was cut. */
export const elsewhereOf = (
  rows: readonly AskRow[],
  requests: readonly AskRow[],
  filter: Exclude<InboxFilter, 'done'>,
  cut: boolean,
): Elsewhere => ({
  requests: requests.length,
  updates: filter === 'needs' ? inboxRows(rows, 'updates').length : 0,
  needs: filter === 'updates' ? inboxRows(rows, 'needs').length : 0,
  cut,
});

/** What is put off: how many, and when the first of them comes back (none while no row says so). */
export interface PutOff {
  readonly count: number;
  readonly next: Date | undefined;
}

/** `waits`: what stands under Later in the lists. `sent`: put off a moment ago with its time, before the lists show it. */
export const putOffOf = (
  waits: readonly Pick<AskRow, 'id' | 'snoozedUntil'>[],
  sent: ReadonlyMap<string, Date> = new Map(),
): PutOff => {
  const until = new Map<string, number>(waits.map(row => [row.id, Date.parse(row.snoozedUntil ?? '')]));
  // The last word of this device is the newer one: a time changed a moment ago.
  for (const [id, at] of sent) until.set(id, at.getTime());
  const times = [...until.values()].filter(time => !Number.isNaN(time));
  return { count: until.size, next: times.length === 0 ? undefined : new Date(Math.min(...times)) };
};

type Read = Pick<AskList, 'next' | 'held' | 'failed' | 'complete'>;

/**
 * Whether what the page read may be missing something: a read with more pages behind it, one that failed, one that is only what this device
 * held, or one that has not reached its end yet. "Nothing is open" is only known from a whole read of both lists (the items and the Requests).
 */
export const mayBeMore = (items: Read, requests: Read): boolean =>
  [items, requests].some(read => typeof read.next === 'string' || read.failed || read.held || !read.complete);

const nothingOpen = (elsewhere: Elsewhere): boolean =>
  elsewhere.requests === 0 &&
  elsewhere.updates === 0 &&
  elsewhere.needs === 0 &&
  !elsewhere.cut &&
  (elsewhere.moves ?? 0) === 0;

export interface EndCounts<Row extends Counted> {
  /** The ids skipped in this pass that are still open, in the order the deck showed them. */
  readonly skipped: readonly Id[];
  /** The rows that came after the deck opened, in the order the deck would take them. */
  readonly fresh: readonly Row[];
  readonly typed: number;
  readonly putOff: PutOff;
  readonly elsewhere: Elsewhere;
  /** Nothing is open anywhere. With something put off that is not "empty". */
  readonly allDone: boolean;
}

export const endCounts = <Row extends Counted>(input: {
  /** Every id the deck has ever held (opened, plus the ones it took in since). */
  readonly opened: readonly Id[];
  /** Handled here, dropped by the list, and in the list again (`use-deck-lap.ts`). */
  readonly back: ReadonlySet<string>;
  /** The order of the pass on screen. */
  readonly order: readonly Id[];
  readonly rows: readonly Row[];
  readonly skipped: ReadonlySet<string>;
  /** Put off in this deck, with the time each comes back. */
  readonly putOff: ReadonlyMap<string, Date>;
  /** Everything under Later in the lists. */
  readonly later?: readonly Pick<AskRow, 'id' | 'snoozedUntil'>[] | undefined;
  readonly elsewhere?: Elsewhere;
}): EndCounts<Row> => {
  const open = new Set<string>(input.rows.map(row => row.id));
  const skipped = input.order.filter(id => input.skipped.has(id) && open.has(id));
  const known = input.opened.filter(id => !input.back.has(id) || input.skipped.has(id));
  const fresh = arrivals(known, input.rows);
  const typed = input.rows.filter(isTyped).length;
  const elsewhere = input.elsewhere ?? NOTHING_ELSEWHERE;
  // One that came back meanwhile is open again, and counted there.
  const putOff = putOffOf(input.later ?? [], new Map([...input.putOff].filter(([id]) => !input.back.has(id))));
  return {
    skipped,
    fresh,
    typed,
    putOff,
    elsewhere,
    allDone: skipped.length === 0 && fresh.length === 0 && typed === 0 && nothingOpen(elsewhere),
  };
};

export const SORTED = 'All sorted.';
export const REVIEW_SKIPPED = 'Review skipped';
export const LEAVE_SKIPPED = 'Later';
export const SORT_NEW = 'Sort the new ones';

/** The question at the end when something was skipped. */
export const skippedQuestion = (count: number): string =>
  count === 1 ? 'You skipped 1. Look at it again?' : `You skipped ${count}. Look at them again?`;
export const emptyLine = (place: string): string => `Your ${place.toLowerCase()} is empty.`;
export const newLine = (count: number): string =>
  `${count} new ${count === 1 ? 'item' : 'items'} came in while you sorted.`;
export const typedLine = (count: number): string =>
  `${count === 1 ? '1 item wants a typed value.' : `${count} items want a typed value.`} ${count === 1 ? 'It is' : 'They are'} in the list.`;
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
/** What else is open, in plain words; none when nothing is open elsewhere and the read was whole. */
export const elsewhereLine = (elsewhere: Elsewhere): string | null => {
  const parts = [
    elsewhere.requests === 0 ? null : plural(elsewhere.requests, 'request', 'requests'),
    elsewhere.updates === 0 ? null : plural(elsewhere.updates, 'update', 'updates'),
    elsewhere.needs === 0 ? null : plural(elsewhere.needs, 'item that needs you', 'items that need you'),
  ].filter((part): part is string => part !== null);
  const open = parts.length === 0 ? null : `Still open: ${parts.join(' and ')}.`;
  const more = elsewhere.cut ? 'There may be more in the list.' : null;
  const moves = elsewhere.moves ?? 0;
  const moving =
    moves === 0
      ? null
      : `${plural(moves, 'move is', 'moves are')} ${elsewhere.unsent === true ? 'not sent yet' : 'still being made'}.`;
  const said = [open, moving, more].filter((part): part is string => part !== null);
  return said.length === 0 ? null : said.join(' ');
};
/** "3 are put off. The next comes back at 4:00 PM today." in this device's own time. */
export const putOffLine = ({ count, next }: PutOff, now: Date): string => {
  const said = count === 1 ? '1 is put off.' : `${count} are put off.`;
  // Due already: it is on its way back, and a time that has gone by would be wrong.
  if (next === undefined || next.getTime() <= now.getTime()) return said;
  return `${said} ${count === 1 ? 'It' : 'The next'} comes back at ${backAt(next, now)}.`;
};
export const showPutOff = (count: number): string => (count === 1 ? 'Show it' : 'Show them');

// ─── the end of one ferret's items ──────────────────────────────────────────────────────────────────────────────

export const REVIEW_FERRET = 'Look again';
const nothingMore = (name: string): string => `Nothing more from ${name}.`;

export interface FerretEndSaid {
  readonly kind: 'skipped' | 'later' | 'nothing';
  readonly title: string;
  /** Said after the title when something of this ferret is put off. */
  readonly putOff: PutOff | undefined;
}

/** What is said at the end of one ferret's items, always about this ferret; nothing while something of it waits or while that is not known. */
export const ferretEnd = (input: {
  readonly name: string;
  /** Its items that need him, the skipped ones too. One a ferret works on is none. */
  readonly needs: readonly Pick<AskRow, 'id'>[];
  readonly skipped: ReadonlySet<string>;
  /** Its open Requests. */
  readonly requests: number;
  /** A read is cut, failed, only held or not ended. */
  readonly unknown: boolean;
  readonly putOff: PutOff;
}): FerretEndSaid | undefined => {
  if (input.unknown || input.requests > 0 || input.needs.some(row => !input.skipped.has(row.id))) return undefined;
  if (input.needs.length > 0) return { kind: 'skipped', title: skippedQuestion(input.needs.length), putOff: undefined };
  const later = input.putOff.count > 0;
  return {
    kind: later ? 'later' : 'nothing',
    title: nothingMore(input.name),
    putOff: later ? input.putOff : undefined,
  };
};
