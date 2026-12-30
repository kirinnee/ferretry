/**
 * WHERE A PRESS GOES (`lib/next-item.ts`): the list the item stands in, held for as long as its page is open, the item after it read ahead,
 * and the way to ask for it at the very press, before the answered item leaves the list.
 */

import { useCallback, useEffect, useRef } from 'react';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { plainTitle } from '../lib/ask-view.ts';
import { nextItem } from '../lib/next-item.ts';
import { OPEN_QUERY } from '../lib/places.ts';
import { readAhead } from '../lib/read-ahead.ts';
import { useAskList } from './use-ask-list.ts';

/** The way on from an item, asked for while it still stands in its list: a press takes it, and a page that stays names where it leads. */
export interface Onward {
  (): void;
  /** The title of the item it leads to; none: it leads back to where the item was opened. */
  readonly title?: string | undefined;
}

export const onwardTo = (row: Pick<AskRow, 'title'> | undefined, go: () => void): Onward =>
  Object.assign(() => go(), { title: row === undefined ? undefined : plainTitle(row.title) });

/**
 * The next item is of ONE ferret: `ferret` (the chat the item was opened from), else the ferret of the item just answered, wherever it was opened from
 * (the owner, 2026-12-26: "clicking enter should NOT go to another agenda of another ferret, unless ... quick answer"). Only Answer quickly crosses ferrets.
 */
export function useNextItem(
  runtime: AgendaRuntime,
  current: string,
  ferret?: string,
  /** What he skipped on this way, asked at the press too. */
  skipped?: () => ReadonlySet<string>,
): () => AskRow | undefined {
  const { list } = useAskList(runtime, OPEN_QUERY, { names: false });
  const daemon = runtime.connection.daemonId;
  const own = list.rows.find(row => row.id === current);
  // Remembered once seen: a yes on a card closes the item, which then leaves the open list before the next one is asked for.
  const seen = useRef<{ readonly id: string; readonly ferret: string } | null>(null);
  if (own !== undefined) seen.current = { id: current, ferret: boardOf(own) };
  // Nobody known = no next item (the page goes back), never one of another ferret.
  const scope = ferret ?? (seen.current?.id === current ? seen.current.ferret : undefined);
  const refusals = runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon);
  const following =
    current === ''
      ? undefined
      : scope === undefined
        ? undefined
        : nextItem(list.rows, current, refusals, scope, skipped?.());
  const id = following?.id;
  const agenda = following?.type === 'agenda';
  const version = following?.at;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a newer version of the same item is read again
  useEffect(() => {
    if (id !== undefined) void readAhead(runtime.client, id, agenda);
  }, [runtime, id, agenda, version]);
  return useCallback(
    () =>
      scope === undefined
        ? undefined
        : nextItem(
            runtime.store.list(daemon, OPEN_QUERY).rows,
            current,
            runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon),
            scope,
            skipped?.(),
          ),
    [runtime, daemon, current, scope, skipped],
  );
}
