/**
 * THE NOTICES FROM BEFORE NOTICES COUNTED (maleigha, 26 Dec 2026): they stay under Updates with ONE press for all of them, and the heading says how
 * many. The press ends exactly the rows drawn here, each at the words that were drawn; they are gone in the same frame, and one the machine did
 * not take is back at once with the reason.
 */

import { type ReactNode, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { actOnNotices, namedNotices } from '../../lib/notices-act.ts';
import { countLabel } from '../../lib/places.ts';

export function OlderNotices({
  runtime,
  rows,
  cut,
  held,
  children,
}: {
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
    <section aria-label="Older notices" className="fy-asks__group" data-older-notices="">
      <h2 className="fy-asks__group-title">
        Older notices <span className="fy-asks__count">{countLabel(rows.length, cut)}</span>
      </h2>
      <p className="fy-asks__status">From before notices counted. They are not in your number.</p>
      {held || asks.length === 0 ? null : (
        <button className="kt-btn kt-btn--sm" data-older-got-it="" onClick={gotIt} type="button">
          {asks.length === 1
            ? 'Got it'
            : `Got it, ${cut || asks.length < rows.length ? 'these' : 'all'} ${String(asks.length)}`}
        </button>
      )}
      {said === undefined ? null : (
        <p className="fy-asks__status" data-older-said="" role="alert">
          {said}
        </p>
      )}
      {children}
    </section>
  );
}
