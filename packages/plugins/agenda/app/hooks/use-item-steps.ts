/** `‹ 3 of 8 ›` for the page of one item: its place in the list it was opened from (`lib/item-steps.ts`), and the way to its neighbours, read ahead. */

import { useEffect } from 'react';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { itemPlace } from '../lib/item-steps.ts';
import { OPEN_QUERY } from '../lib/places.ts';
import { readAhead } from '../lib/read-ahead.ts';
import { useAskList } from './use-ask-list.ts';

export interface ItemSteps {
  readonly at: number;
  readonly of: number;
  /** More items wait behind what was read of the list: `of` is a floor. */
  readonly more: boolean;
  readonly before: (() => void) | undefined;
  readonly after: (() => void) | undefined;
}

/** `undefined`: the item stands in no list, or alone in it. */
export function useItemSteps(
  runtime: AgendaRuntime,
  current: string,
  /** The ferret whose list it was opened from; without it the Inbox. */
  ferret: string | undefined,
  go: (row: AskRow) => void,
): ItemSteps | undefined {
  const { list } = useAskList(runtime, OPEN_QUERY, { names: false });
  const daemon = runtime.connection.daemonId;
  const place = itemPlace(
    list.rows,
    current,
    runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon),
    ferret,
  );
  const { before, after } = place ?? {};
  const more = typeof list.next === 'string';
  // biome-ignore lint/correctness/useExhaustiveDependencies: a neighbour is read again when it was rewritten (its `at`)
  useEffect(() => {
    for (const row of [before, after])
      if (row !== undefined) void readAhead(runtime.client, row.id, row.type === 'agenda');
  }, [runtime, before?.id, before?.at, after?.id, after?.at]);
  if (place === undefined || (place.of < 2 && !more)) return undefined;
  return {
    at: place.at,
    of: place.of,
    more,
    before: before === undefined ? undefined : () => go(before),
    after: after === undefined ? undefined : () => go(after),
  };
}
