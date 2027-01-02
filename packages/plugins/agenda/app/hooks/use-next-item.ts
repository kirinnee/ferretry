/**
 * WHERE A PRESS GOES (`lib/next-item.ts`): the list the item stands in, held for as long as its page is open, the item after it read ahead,
 * and the way to ask for it at the very press, before the answered item leaves the list.
 */

import { useCallback, useEffect } from 'react';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { plainTitle } from '../lib/ask-view.ts';
import { nextItem } from '../lib/next-item.ts';
import { OPEN_QUERY } from '../lib/places.ts';
import { readAhead } from '../lib/read-ahead.ts';
import { zz } from '../lib/ask-store.ts';
import { useAskList } from './use-ask-list.ts';

/** The way on from an item, asked for while it still stands in its list: a press takes it, and a page that stays names where it leads. */
export interface Onward {
  (): void;
  /** The title of the item it leads to; none: it leads back to where the item was opened. */
  readonly title?: string | undefined;
}

export const onwardTo = (row: Pick<AskRow, 'title'> | undefined, go: () => void): Onward =>
  Object.assign(() => go(), { title: row === undefined ? undefined : plainTitle(row.title) });

/** Opened from the Inbox: the next one in the Inbox's own order, whoever asks it. */
export const EVERY_FERRET = { all: true } as const;

/**
 * The next item is one of the list this one was opened from: of ONE ferret where that is a ferret's chat (or a page over it), of EVERY ferret where it is the
 * Inbox. Named by every caller, so a door that forgets it does not compile.
 */
export function useNextItem(
  runtime: AgendaRuntime,
  current: string,
  from: string | typeof EVERY_FERRET,
  /** What he skipped on this way, asked at the press too. */
  skipped?: () => ReadonlySet<string>,
): () => AskRow | undefined {
  const { list } = useAskList(runtime, OPEN_QUERY, { names: false });
  const daemon = runtime.connection.daemonId;
  const refusals = runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon);
  const following = current === '' ? undefined : nextItem(list.rows, current, refusals, from, skipped?.());
  const id = following?.id;
  const agenda = following?.type === 'agenda';
  const version = following?.at;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a newer version of the same item is read again
  useEffect(() => {
    if (id !== undefined) void readAhead(runtime.client, id, agenda);
  }, [runtime, id, agenda, version]);
  return useCallback(
    () => {
      const rows = runtime.store.list(daemon, OPEN_QUERY).rows;
      const to = nextItem(
        rows,
        current,
        runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon),
        from,
        skipped?.(),
      );
      zz('NEXT of', current.slice(-4), 'is', to?.id.slice(-4) ?? 'none', 'rows', rows.slice(0, 8).map(r => r.id.slice(-4) + (r.reply ? 'r' : '')).join(' '));
      return to;
    },
    [runtime, daemon, current, from, skipped],
  );
}
