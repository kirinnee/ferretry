/**
 * REQUESTS: what a ferret or this machine stands still for, most urgent first and, among equals, the one waiting longest first, as the FIRST GROUP of the Inbox's
 * one list: a tinted ground with a heading and the count, and rows that are told apart from agenda items at a glance (a sign of what is asked,
 * a button on the row itself). Nothing at all when none is open. Requests stay Requests by name and look and are never mixed in with the agenda items below.
 *
 * A PRESS ON A ROW UNFOLDS ITS CARD, right under it: the one card of the shell (`RequestHere`), found by its number, with its own buttons and its own guards.
 * A second press folds it, and one stands unfolded at a time (`use-unfolded.ts`). A Request with a field, or one no kind has a card for, stands there as the
 * way to it ("Open the request"): no field and no value is ever drawn in a list. The row itself answers nothing. Its button unfolds the card too, or goes
 * straight to the window or the page where the list has no card to show. When it is over, wherever it was answered, one line says how, from the machine's record.
 *
 * The "…" of a row is the one menu of every row (`row-menu.tsx`): Later, Bring back, Put away. What was put off stands in a closed fold under the
 * group, and is not in its count.
 */

import { plainWords } from '@ferretry/std';
import { viewerClock } from '@ferretry/app';
import { KeyRound, ShieldCheck } from 'lucide-react';
import type { MouseEvent } from 'react';
import { askReference, nameTheFerret } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { countLabel, type InboxFilter } from '../../lib/places.ts';
import { askAge } from '../../lib/ask-time.ts';
import { requestEnd } from '../../lib/item-requests.ts';
import { requestNumberFacts } from '../../lib/number-facts.ts';
import { type FerretName, calledBy, ferretLabel } from '../../lib/ferret-names.ts';
import { backAt } from '../../lib/later-times.ts';
import { ItemNumber, RequestHere, RequestLine, useRequestFeed } from '../../shell.ts';
import { menuGesture } from '../agenda/ask-row.tsx';
import { useRowMenu } from '../agenda/row-menu.tsx';
import type { RequestsFeed } from './requests-feed.ts';
import { useUnfolded } from './use-unfolded.ts';

/** The quiet line: who is waiting, and for how long ("Nova · 7m"), by NAME never by id. The machine's own Request says only the time. */
const quiet = (who: string | undefined, when: string): string => (who === undefined ? when : `${who} · ${when}`);

/** The word on a folded row's button: it only OPENS the card, so never "Allow" (that word promises the act); "Enter" for a password. */
const buttonWord = (row: AskRow): string => (row.type === 'input' ? 'Enter' : 'Open');

const NO_ROWS: readonly AskRow[] = [];

/** The name the list gave the ferret of a row, for a title that names none. */
const knownNameOf = (names: ReadonlyMap<string, FerretName>, row: AskRow): string | undefined => {
  const id = ferretOf(row);
  return id === undefined ? undefined : calledBy(names, id);
};

export function RequestsPlace({
  runtime,
  feed,
  names,
  onRequest,
  onPage,
  filter,
}: {
  readonly runtime: AgendaRuntime;
  readonly feed: RequestsFeed;
  readonly names: ReadonlyMap<string, FerretName>;
  /** Opens one Request: the shared modal, or the ask's page. The caller knows the machine. */
  readonly onRequest: (row: AskRow) => void;
  /** Opens the ask's own page, for a Request the machine lists no card for. */
  readonly onPage: (row: AskRow) => void;
  /** The Requests belong to Needs you (its number counts them), the parked ones to Later: under Updates and Done none is drawn. */
  readonly filter: InboxFilter;
}) {
  const { list } = feed;
  const later = filter === 'later';
  const unfolded = useUnfolded(runtime, feed, filter === 'needs' ? feed.rows : later ? feed.parked : NO_ROWS, filter);
  const rows = later ? NO_ROWS : unfolded.rows;
  const parked = later ? unfolded.rows : NO_ROWS;
  const daemon = runtime.connection.daemonId;
  const cards = useRequestFeed(daemon)?.cards;
  const { doorOf, menu } = useRowMenu({ runtime, held: list.held, onOpen: onRequest });
  const rowOf = (row: AskRow, line: string, act: string | undefined) => {
    const isOpen = row.id === unfolded.id;
    const end = isOpen && unfolded.over !== undefined ? requestEnd(unfolded.over, viewerClock) : undefined;
    // Over: nothing is left to press but the row itself, which folds.
    const door = end === undefined ? doorOf(row) : undefined;
    const drawnHere = isOpen || cards?.some(card => card.ask === row.id && card.pending && card.anywhere) === true;
    const toggle = (event: MouseEvent<HTMLElement>): void => unfolded.toggle(row, event.currentTarget);
    const card = `request-${row.id}`;
    return (
      <li
        className="fy-ask-row fy-request-row"
        data-ask={row.id}
        data-request-type={row.type}
        data-unfolded={isOpen ? '' : undefined}
        key={row.id}
      >
        <span aria-hidden="true" className="fy-request-row__sign">
          {row.type === 'input' ? <KeyRound size={18} /> : <ShieldCheck size={18} />}
        </span>
        <button
          aria-controls={isOpen ? card : undefined}
          aria-expanded={isOpen}
          className="fy-ask-row__open"
          onClick={toggle}
          type="button"
          {...menuGesture(door)}
        >
          <span className="fy-ask-row__head">
            <span className="fy-ask-row__title">{plainWords(nameTheFerret(row.title, knownNameOf(names, row)))}</span>
            <ItemNumber facts={requestNumberFacts(row)} kind="ask" text={askReference(row.id)} within />
          </span>
          <span className="fy-ask-row__meta">
            <span className="fy-ask-row__age" data-request-clock="">
              {quiet(ferretLabel(names, ferretOf(row)), line)}
            </span>
          </span>
        </button>
        {act === undefined || end !== undefined ? null : (
          <button
            className="kt-btn fy-request-row__act"
            data-request-act=""
            onClick={drawnHere ? toggle : () => onRequest(row)}
            type="button"
          >
            {isOpen ? 'Close' : act}
          </button>
        )}
        {door?.more}
        {door?.below}
        {isOpen ? (
          <div className="fy-request-row__card" data-request-card="" id={card}>
            <RequestHere
              ask={row.id}
              daemon={daemon}
              onPage={() => onPage(row)}
              over={end === undefined ? undefined : <RequestLine {...end} />}
              surface="list"
            />
          </div>
        ) : null}
      </li>
    );
  };
  const unread = list.failed ? (
    <p className="fy-asks__status" data-requests-failed="" role="alert">
      Could not read your requests. A ferret may be waiting for you.
    </p>
  ) : null;
  if (rows.length === 0 && parked.length === 0) return unread;
  return (
    <>
      {unread}
      {rows.length === 0 ? null : (
        <section aria-label="Requests" className="fy-requests-group" data-place-group="requests">
          <h2 className="fy-requests-group__title">
            Requests{' '}
            {feed.rows.length === 0 ? null : (
              <span className="fy-requests-group__count">
                {countLabel(feed.rows.length, typeof list.next === 'string')}
              </span>
            )}
          </h2>
          <ul className="fy-asks__rows">{rows.map(row => rowOf(row, askAge(row.at), buttonWord(row)))}</ul>
          {typeof list.next === 'string' && !list.held ? (
            <button
              className="fy-asks__more"
              data-asks-more=""
              disabled={list.reading}
              onClick={feed.more}
              type="button"
            >
              Show more
            </button>
          ) : null}
        </section>
      )}
      {parked.length === 0 ? null : (
        <details className="fy-requests-later" data-requests-later="">
          <summary>Requests for later ({feed.parked.length})</summary>
          <ul className="fy-asks__rows">
            {parked.map(row =>
              rowOf(
                row,
                row.snoozedUntil === undefined ? 'Later' : `Back ${backAt(new Date(row.snoozedUntil), new Date())}`,
                undefined,
              ),
            )}
          </ul>
        </details>
      )}
      {menu}
    </>
  );
}
