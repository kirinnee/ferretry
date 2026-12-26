/**
 * REQUESTS: the open agendas that stop work, most urgent first and, among equals, the one waiting longest first. A row opens the
 * ONE Requests modal the shell owns (`openRequest`); a Request the modal does not take opens its own page. This place draws no
 * second modal and offers no button of its own: the modal is where the owner acts.
 */

import { summaryOf } from '../../lib/ask-view.ts';
import type { AskRow } from '../../../contract/index.ts';
import { opensRequestModal, requestsOf } from '../../lib/places.ts';
import type { ShownAskList } from '../../hooks/use-ask-list.ts';
import { askAge } from '../../lib/ask-time.ts';
import { PlaceStatus } from './place-status.tsx';
import { SortButton } from './sort-button.tsx';

const waiting = (at: string): string => {
  const age = askAge(at);
  return age === 'now' ? 'Just raised' : `Waiting ${age}`;
};

export function RequestsPlace({
  open,
  onRequest,
  onSort,
  grouped = false,
}: {
  /** The Requests as the first GROUP of the one list: a heading and the rows only, and nothing at all when none is open. */
  readonly grouped?: boolean;
  readonly open: ShownAskList;
  /** Opens one Request: the shared modal, or the ask's page. The caller knows the machine. */
  readonly onRequest: (row: AskRow) => void;
  /** Opens the card deck over the open Requests. */
  readonly onSort: (rows: readonly AskRow[]) => void;
}) {
  const rows = requestsOf(open.list.rows);
  if (grouped)
    return rows.length === 0 ? null : (
      <section aria-label="Requests" className="fy-places__group" data-place-group="requests">
        <h2 className="fy-places__group-title">
          Requests <span className="fy-places__group-count">{rows.length}</span>
        </h2>
        <RequestRows onRequest={onRequest} rows={rows} />
      </section>
    );
  return (
    <section aria-label="Requests" className="fy-places__section" data-place-body="requests">
      <SortButton onSort={() => onSort(rows)} rows={rows.length} />
      <PlaceStatus
        empty="No Requests. Nothing is stopped, waiting on you."
        list={open.list}
        none={rows.length === 0}
        pose="sit"
      />
      <RequestRows onRequest={onRequest} rows={rows} />
    </section>
  );
}

function RequestRows({
  rows,
  onRequest,
}: {
  readonly rows: readonly AskRow[];
  readonly onRequest: (row: AskRow) => void;
}) {
  return (
    <ul className="fy-asks__rows">
      {rows.map(row => (
        <li className="fy-ask-row fy-request-row" data-ask={row.id} key={row.id}>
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
        </li>
      ))}
    </ul>
  );
}
