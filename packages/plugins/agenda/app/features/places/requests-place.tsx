/**
 * REQUESTS: what a ferret or this machine stands still for, most urgent first and, among equals, the one waiting longest first, as the FIRST GROUP of the Inbox's
 * one list: a tinted ground with a heading and the count, and rows that are told apart from agenda items at a glance (a sign of what is asked,
 * a button on the row itself). Nothing at all when none is open. A row opens the ONE Requests modal the shell owns (`openRequest`); a Request the
 * modal does not take opens its own page. This group draws no second modal: the modal is where the owner acts, so a row's button OPENS the
 * request (it never answers it). Requests stay Requests by name and look and are never mixed in with the agenda items below.
 *
 * The "…" of a row is the one menu of every row (`row-menu.tsx`): Later, Bring back, Put away. What was put off stands in a closed fold under the
 * group, and is not in its count.
 */

import { KeyRound, ShieldCheck } from 'lucide-react';
import { askReference } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { countLabel, type InboxFilter } from '../../lib/places.ts';
import { askAge } from '../../lib/ask-time.ts';
import { requestNumberFacts } from '../../lib/number-facts.ts';
import { type FerretName, ferretLabel } from '../../lib/ferret-names.ts';
import { backAt } from '../../lib/later-times.ts';
import { ItemNumber } from '../../shell.ts';
import { menuGesture } from '../agenda/ask-row.tsx';
import { useRowMenu } from '../agenda/row-menu.tsx';
import type { RequestsFeed } from './requests-feed.ts';

/** The quiet line: who is waiting, and for how long ("Nova · 7m"), by NAME never by id. The machine's own Request says only the time. */
const quiet = (who: string | undefined, when: string): string => (who === undefined ? when : `${who} · ${when}`);

/** The word on a row's button: it only OPENS the card, so never "Allow" (that word promises the act); "Enter" for a password. */
const buttonWord = (row: AskRow): string => (row.type === 'input' ? 'Enter' : 'Open');

export function RequestsPlace({
  runtime,
  feed,
  names,
  onRequest,
  filter,
}: {
  readonly runtime: AgendaRuntime;
  readonly feed: RequestsFeed;
  readonly names: ReadonlyMap<string, FerretName>;
  /** Opens one Request: the shared modal, or the ask's page. The caller knows the machine. */
  readonly onRequest: (row: AskRow) => void;
  /** The Requests belong to Needs you (its number counts them), the parked ones to Later: under Updates and Done none is drawn. */
  readonly filter: InboxFilter;
}) {
  const { list } = feed;
  const rows = filter === 'needs' ? feed.rows : [];
  const parked = filter === 'later' ? feed.parked : [];
  const { doorOf, menu } = useRowMenu({ runtime, held: list.held, onOpen: onRequest });
  const rowOf = (row: AskRow, line: string, act: string | undefined) => {
    const door = doorOf(row);
    return (
      <li className="fy-ask-row fy-request-row" data-ask={row.id} data-request-type={row.type} key={row.id}>
        <span aria-hidden="true" className="fy-request-row__sign">
          {row.type === 'input' ? <KeyRound size={18} /> : <ShieldCheck size={18} />}
        </span>
        <button className="fy-ask-row__open" onClick={() => onRequest(row)} type="button" {...menuGesture(door)}>
          <span className="fy-ask-row__head">
            <span className="fy-ask-row__title">{row.title}</span>
            <ItemNumber facts={requestNumberFacts(row)} kind="ask" text={askReference(row.id)} within />
          </span>
          <span className="fy-ask-row__meta">
            <span className="fy-ask-row__age" data-request-clock="">
              {quiet(ferretLabel(names, ferretOf(row)), line)}
            </span>
          </span>
        </button>
        {act === undefined ? null : (
          <button
            className="kt-btn fy-request-row__act"
            data-request-open=""
            onClick={() => onRequest(row)}
            type="button"
          >
            {act}
          </button>
        )}
        {door?.more}
        {door?.below}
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
            <span className="fy-requests-group__count">{countLabel(rows.length, typeof list.next === 'string')}</span>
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
          <summary>Requests for later ({parked.length})</summary>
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
