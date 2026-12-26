/**
 * REQUESTS: the open agendas that stop work, most urgent first and, among equals, the one waiting longest first, as the FIRST GROUP of the Inbox's
 * one list: a tinted ground with a heading and the count, and rows that are told apart from agenda items at a glance (a sign of what is asked,
 * a button on the row itself). Nothing at all when none is open. A row opens the ONE Requests modal the shell owns (`openRequest`); a Request the
 * modal does not take opens its own page. This group draws no second modal: the modal is where the owner acts, so a row's button OPENS the
 * request (it never answers it). Requests stay Requests by name and look and are never mixed in with the agenda items below.
 */

import { KeyRound, ShieldCheck } from 'lucide-react';
import type { AskRow } from '../../../contract/index.ts';
import { countLabel } from '../../lib/places.ts';
import { requestsFeed } from './requests-feed.ts';
import type { ShownAskList } from '../../hooks/use-ask-list.ts';
import { askAge } from '../../lib/ask-time.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';

/** The quiet line: who is waiting, and for how long ("Nova · 7m"), by NAME never by id. */
const quiet = (who: string | undefined, at: string): string =>
  who === undefined ? askAge(at) : `${who} · ${askAge(at)}`;

/** The word on a row's button: it only OPENS the card, so never "Allow" (that word promises the act); "Enter" for a password. */
const buttonWord = (row: AskRow): string => (row.type === 'input' ? 'Enter' : 'Open');

export function RequestsPlace({
  open,
  onRequest,
}: {
  readonly open: ShownAskList;
  /** Opens one Request: the shared modal, or the ask's page. The caller knows the machine. */
  readonly onRequest: (row: AskRow) => void;
}) {
  const rows = requestsFeed(open);
  if (rows.length === 0) return null;
  return (
    <section aria-label="Requests" className="fy-requests-group" data-place-group="requests">
      <h2 className="fy-requests-group__title">
        Requests{' '}
        <span className="fy-requests-group__count">{countLabel(rows.length, typeof open.list.next === 'string')}</span>
      </h2>
      <ul className="fy-asks__rows">
        {rows.map(row => (
          <li className="fy-ask-row fy-request-row" data-ask={row.id} data-request-type={row.type} key={row.id}>
            <span aria-hidden="true" className="fy-request-row__sign">
              {row.type === 'input' ? <KeyRound size={18} /> : <ShieldCheck size={18} />}
            </span>
            <button className="fy-ask-row__open" onClick={() => onRequest(row)} type="button">
              <span className="fy-ask-row__title">{row.title}</span>
              <span className="fy-ask-row__meta">
                <span className="fy-ask-row__age" data-request-clock="">
                  {quiet(ferretLabel(open.names, row.from), row.at)}
                </span>
              </span>
            </button>
            <button
              className="kt-btn fy-request-row__act"
              data-request-open=""
              onClick={() => onRequest(row)}
              type="button"
            >
              {buttonWord(row)}
            </button>
          </li>
        ))}
      </ul>
      {typeof open.list.next === 'string' && !open.list.held ? (
        <button
          className="fy-asks__more"
          data-asks-more=""
          disabled={open.list.reading}
          onClick={open.more}
          type="button"
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}
