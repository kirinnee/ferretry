/**
 * MANY NOTICES AS ONE ROW, closed until a tap opens it: the ones from before notices counted (under Updates), and the Warden's about single ferrets
 * when they are too many to stand one by one (under Needs you). One press takes them all: for the older ones it stands at the row's end, for the
 * Warden's only under the opened list, for a warning must not go by a press that nobody meant. The press ends exactly these rows, each at the words
 * that were drawn; they are gone in the same frame, and one the machine did not take is back at once with the reason.
 */

import { plainWords } from '@ferretry/std';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { actOnNotices, namedNotices } from '../../lib/notices-act.ts';

export function NoticePile({
  kind,
  title,
  pressOnRow,
  refused,
  runtime,
  rows,
  cut,
  held,
  children,
}: {
  /** Which pile it is. */
  readonly kind: 'older' | 'flags';
  /** What the row says, with how many. */
  readonly title: string;
  /** The one press for all stands on the closed row; else only in the opened list. */
  readonly pressOnRow: boolean;
  /** One of its rows says why its answer was not taken: it stands open, so that is read. */
  readonly refused: boolean;
  readonly runtime: AgendaRuntime;
  readonly rows: readonly AskRow[];
  /** More pages wait behind these: the number is a floor, and the press is for these only. */
  readonly cut: boolean;
  /** Only what this device held: nothing to press. */
  readonly held: boolean;
  /** The rows, drawn like any other. */
  readonly children: ReactNode;
}) {
  const [said, setSaid] = useState<string | undefined>();
  const [chosen, setChosen] = useState<boolean | undefined>();
  const open = chosen ?? refused;
  const asks = namedNotices(rows);
  const gotIt = (): void => {
    const { store, connection } = runtime;
    const pressed = rows.filter(row => asks.some(each => each.id === row.id));
    setSaid(undefined);
    for (const row of pressed) store.settle(connection.daemonId, row.id);
    const finish = (done: ReadonlySet<string>): void => {
      for (const row of pressed)
        if (done.has(row.id)) store.confirm(connection.daemonId, row.id);
        else store.restore(connection.daemonId, row.id, row);
    };
    actOnNotices(runtime, { act: 'got-it', asks })
      .then(done => {
        finish(done);
        if (done.size < pressed.length) setSaid('Some changed in the meantime, so they are still here.');
      })
      .catch((error: unknown) => {
        finish(new Set());
        setSaid(`That did not work, so they are still here. ${error instanceof Error ? error.message : ''}`.trim());
      });
  };
  if (rows.length === 0 && said === undefined) return null;
  const all =
    held || asks.length === 0 ? null : (
      <button className="kt-btn kt-btn--sm" data-notice-pile-got-it="" onClick={gotIt} type="button">
        {asks.length === 1
          ? 'Got it'
          : `Got it, ${cut || asks.length < rows.length ? 'these' : 'all'} ${String(asks.length)}`}
      </button>
    );
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section aria-label={title} className="fy-notice-pile" data-notice-pile={kind}>
      <div className="fy-ask-row fy-inbox-row fy-notice-pile__row">
        <div className="fy-inbox-row__main">
          <button
            aria-expanded={open}
            className="fy-ask-row__open"
            data-notice-pile-open=""
            onClick={() => setChosen(!open)}
            type="button"
          >
            <span className="fy-ask-row__title">{plainWords(title)}</span>
          </button>
        </div>
        {pressOnRow && all !== null ? <span className="fy-inbox-row__slot">{all}</span> : null}
        <Chevron aria-hidden="true" className="fy-notice-pile__chevron" size={18} />
      </div>
      {said === undefined ? null : (
        <p className="fy-asks__status" data-notice-pile-said="" role="alert">
          {said}
        </p>
      )}
      {open ? (
        <>
          {children}
          {pressOnRow ? null : all}
        </>
      ) : null}
    </section>
  );
}
