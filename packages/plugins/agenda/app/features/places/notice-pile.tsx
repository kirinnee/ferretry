/**
 * MANY NOTICES AS ONE THING, with one press for all of them: the ones from before notices counted (under Updates), and the Warden's flags about single
 * ferrets when they are too many to stand one by one (under Needs you, one row that opens). The press ends exactly the rows drawn here, each at the
 * words that were drawn; they are gone in the same frame, and one the machine did not take is back at once with the reason.
 */

import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { actOnNotices, namedNotices } from '../../lib/notices-act.ts';
import { countLabel } from '../../lib/places.ts';

export function NoticePile({
  kind,
  title,
  hint,
  folded = false,
  runtime,
  rows,
  cut,
  held,
  children,
}: {
  /** Which pile it is. */
  readonly kind: 'older' | 'flags';
  readonly title: string;
  readonly hint: string;
  /** It stands as one row until it is opened. */
  readonly folded?: boolean;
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
  const [open, setOpen] = useState(!folded);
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
  return (
    <section aria-label={title} className="fy-asks__group fy-notice-pile" data-notice-pile={kind}>
      <h2 className="fy-asks__group-title">
        {folded ? (
          <button
            aria-expanded={open}
            className="fy-notice-pile__open"
            data-notice-pile-open=""
            onClick={() => setOpen(before => !before)}
            type="button"
          >
            {open ? <ChevronDown aria-hidden="true" size={18} /> : <ChevronRight aria-hidden="true" size={18} />}
            {title} <span className="fy-asks__count">{countLabel(rows.length, cut)}</span>
          </button>
        ) : (
          <>
            {title} <span className="fy-asks__count">{countLabel(rows.length, cut)}</span>
          </>
        )}
      </h2>
      <p className="fy-asks__status">{hint}</p>
      {held || asks.length === 0 ? null : (
        <button className="kt-btn kt-btn--sm" data-notice-pile-got-it="" onClick={gotIt} type="button">
          {asks.length === 1
            ? 'Got it'
            : `Got it, ${cut || asks.length < rows.length ? 'these' : 'all'} ${String(asks.length)}`}
        </button>
      )}
      {said === undefined ? null : (
        <p className="fy-asks__status" data-notice-pile-said="" role="alert">
          {said}
        </p>
      )}
      {open ? children : null}
    </section>
  );
}
