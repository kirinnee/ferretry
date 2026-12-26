/**
 * REQUESTS: the open agendas that stop work, most urgent first and, among equals, the one waiting longest first, as the FIRST GROUP of the Inbox's
 * one list: a tinted ground with a heading and the count, and rows that are told apart from agenda items at a glance (a sign of what is asked,
 * a button on the row itself). Nothing at all when none is open. A row opens the ONE Requests modal the shell owns (`openRequest`); a Request the
 * modal does not take opens its own page. This group draws no second modal: the modal is where the owner acts, so a row's button OPENS the
 * request (it never answers it). Requests stay Requests by name and look and are never mixed in with the agenda items below.
 */

import { KeyRound, ShieldCheck } from 'lucide-react';
import { summaryOf } from '../../lib/ask-view.ts';
import type { AskRow } from '../../../contract/index.ts';
import { opensRequestModal, requestsOf } from '../../lib/places.ts';
import type { ShownAskList } from '../../hooks/use-ask-list.ts';
import { askAge } from '../../lib/ask-time.ts';

const waiting = (at: string): string => {
  const age = askAge(at);
  return age === 'now' ? 'Just raised' : `Waiting ${age}`;
};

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
  const rows = requestsOf(open.list.rows);
  if (rows.length === 0) return null;
  return (
    <section aria-label="Requests" className="fy-requests-group" data-place-group="requests">
      <h2 className="fy-requests-group__title">
        Requests <span className="fy-requests-group__count">{rows.length}</span>
      </h2>
      <ul className="fy-asks__rows">
        {rows.map(row => (
          <li className="fy-ask-row fy-request-row" data-ask={row.id} data-request-type={row.type} key={row.id}>
            <span aria-hidden="true" className="fy-request-row__sign">
              {row.type === 'input' ? <KeyRound size={20} /> : <ShieldCheck size={20} />}
            </span>
            <button className="fy-ask-row__open" onClick={() => onRequest(row)} type="button">
              <span className="fy-ask-row__title">{row.title}</span>
              {summaryOf(row) === undefined ? null : <span className="fy-ask-row__summary">{summaryOf(row)}</span>}
              <span className="fy-ask-row__meta">
                <span className="fy-ask-row__kind">{opensRequestModal(row) ? 'Opens the form' : 'Opens the page'}</span>
                <span className="fy-ask-row__age" data-request-clock="">
                  {waiting(row.at)}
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
    </section>
  );
}
