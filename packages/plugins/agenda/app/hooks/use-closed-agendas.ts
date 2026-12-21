/**
 * THE ENDED AGENDAS OF A TOPIC, A PAGE AT A TIME (Work E16): the topic read lists the newest closed ones and says where the rest go on from
 * (`moreClosed`: a PLACE in the order the Log shows them, when each ended and then its id). Earlier reads the next page from the place the
 * last page ended at. The live first page keeps moving (an agenda closes, an old one closes late, one is brought back), and a row that falls
 * off its end, or one that lands inside what was already read, must never leave a hole or vanish. So whenever the first page changes after
 * Earlier was pressed, the WHOLE loaded interval, from the new end of the first page down to the place Earlier had reached, is read again
 * from Asks: what is shown is what Asks holds, in one order, with no row read twice and none missing.
 *
 * One read at a time: a change that comes while a page is being read is taken up when it ends. A read that fails keeps what was shown and
 * says so; a re-read that failed is still owed, and the next press (after the page it reads) does it again.
 */

import { type ClosedCursor, closedCursorBefore } from '@ferretry/core-asks/contract/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { closedPlace } from '../lib/topic-model.ts';
import { type AgendaSummaryRead, readClosedAgendas } from '../lib/topic-read.ts';

/** How many closed agendas one read of the loaded interval asks for (Asks serves at most this many). */
const RECONCILE_PAGE = 50;

/** What Earlier has read below the first page: the rows, and where the next page goes on from (none: nothing older). */
export interface ClosedPaged {
  readonly rows: readonly AgendaSummaryRead[];
  readonly next: ClosedCursor | undefined;
}

/** The next page below what is read (the first press starts from the first page's end, `first`). */
const olderPage = async (
  runtime: AgendaRuntime,
  topic: string,
  current: ClosedPaged | null,
  first: ClosedCursor | undefined,
): Promise<ClosedPaged> => {
  const from = current === null ? first : current.next;
  if (from === undefined) return current ?? { rows: [], next: undefined };
  const page = await readClosedAgendas(runtime.client, topic, from);
  const known = new Set(page.agendas.map(agenda => agenda.id));
  return { rows: [...(current?.rows ?? []).filter(row => !known.has(row.id)), ...page.agendas], next: page.next };
};

/**
 * The loaded interval read again: every closed agenda from the first page's end (`first`) down to the place Earlier had reached (`floor`;
 * none: all that was read, to the end), in Asks' order. It ends where Asks says there is nothing older (no next), or at the floor.
 */
const reconciled = async (
  runtime: AgendaRuntime,
  topic: string,
  current: ClosedPaged,
  first: ClosedCursor | undefined,
): Promise<ClosedPaged> => {
  const floor = current.next;
  if (first === undefined) return { rows: [], next: undefined };
  // The first page now reaches as far down as Earlier had: it is the whole interval, and what is below it is still to be read.
  if (floor !== undefined && !closedCursorBefore(floor, first)) return { rows: [], next: first };
  const rows: AgendaSummaryRead[] = [];
  let from = first;
  for (;;) {
    const page = await readClosedAgendas(runtime.client, topic, from, RECONCILE_PAGE);
    const kept =
      floor === undefined ? page.agendas : page.agendas.filter(row => !closedCursorBefore(closedPlace(row), floor));
    rows.push(...kept);
    // The page reached the floor (its last row is the floor, or it ran past it): what is below the floor is still unread, as it was.
    if (floor !== undefined && (kept.length < page.agendas.length || page.next === floor)) return { rows, next: floor };
    if (page.next === undefined) return { rows, next: undefined };
    from = page.next;
  }
};

/** What changes in the first page's closed agendas is a change of its closed list: who ended, when, how, and where it goes on from. */
const signatureOf = (agendas: readonly AgendaSummaryRead[], moreClosed: ClosedCursor | undefined): string =>
  JSON.stringify([
    moreClosed ?? null,
    agendas
      .filter(agenda => agenda.state !== 'open')
      .map(agenda => [agenda.id, agenda.state, agenda.closedAt ?? null, agenda.closeReason ?? null]),
  ]);

export function useClosedAgendas(
  runtime: AgendaRuntime,
  topic: string,
  live: readonly AgendaSummaryRead[],
  moreClosed: ClosedCursor | undefined,
): {
  /** The ended agendas to show: the first page and what Earlier read, each agenda once (the first page's word wins). */
  readonly agendas: readonly AgendaSummaryRead[];
  /** Where the next page goes on from; none when nothing older is left. */
  readonly next: ClosedCursor | undefined;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly earlier: () => Promise<void>;
} {
  const [paged, setPaged] = useState<ClosedPaged | null>(null);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  /** The interval is owed a re-read: the first page changed since it was last read (or the re-read failed). */
  const owed = useRef(false);
  // What the next read starts from: the latest render's (an async step reads it after the awaits before it).
  const view = useRef({ moreClosed, paged });
  view.current = { moreClosed, paged };

  const sync = useCallback(
    async (press: boolean): Promise<void> => {
      // A change of the first page is owed a re-read; one that comes while a read is out is taken up when it ends. A press meanwhile is
      // already being served.
      if (!press) owed.current = true;
      if (busy.current) return;
      busy.current = true;
      setReading(true);
      setFailed(false);
      let rereading = false;
      try {
        let current = view.current.paged;
        if (press) {
          current = await olderPage(runtime, topic, current, view.current.moreClosed);
          setPaged(current);
        }
        while (owed.current && current !== null) {
          owed.current = false;
          rereading = true;
          current = await reconciled(runtime, topic, current, view.current.moreClosed);
          rereading = false;
          setPaged(current);
        }
      } catch {
        // A re-read that failed is still owed: the next press does it.
        if (rereading) owed.current = true;
        setFailed(true);
      } finally {
        busy.current = false;
        setReading(false);
      }
    },
    [runtime, topic],
  );

  const signature = useMemo(() => signatureOf(live, moreClosed), [live, moreClosed]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` is the change signal; `sync` reads the latest render through `view`
  useEffect(() => {
    // Nothing is read yet to be out of date, unless the first press is still out: its page was asked from the old first page.
    if (view.current.paged !== null || busy.current) void sync(false);
  }, [signature]);

  const agendas = useMemo(() => {
    const known = new Set(live.map(agenda => agenda.id));
    return [...live, ...(paged?.rows ?? []).filter(row => !known.has(row.id))];
  }, [live, paged]);
  return {
    agendas,
    next: paged === null ? moreClosed : paged.next,
    reading,
    failed,
    earlier: useCallback(() => sync(true), [sync]),
  };
}
