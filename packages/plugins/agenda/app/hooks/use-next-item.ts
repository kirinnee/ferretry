/**
 * WHERE A PRESS GOES (`lib/next-item.ts`): the list the item stands in, held for as long as its page is open, the item after it read ahead,
 * and the way to ask for it at the very press, before the answered item leaves the list.
 */

import { useCallback, useEffect } from 'react';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { nextItem } from '../lib/next-item.ts';
import { OPEN_QUERY } from '../lib/places.ts';
import { readAhead } from '../lib/read-ahead.ts';
import { useAskList } from './use-ask-list.ts';

/** `ferret`: the chat the item was opened from; the next item is then of that ferret only. */
export function useNextItem(runtime: AgendaRuntime, current: string, ferret?: string): () => AskRow | undefined {
  const { list } = useAskList(runtime, OPEN_QUERY, { names: false });
  const daemon = runtime.connection.daemonId;
  const refusals = runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon);
  const following = current === '' ? undefined : nextItem(list.rows, current, refusals, ferret);
  const id = following?.id;
  const agenda = following?.type === 'agenda';
  const version = following?.at;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a newer version of the same item is read again
  useEffect(() => {
    if (id !== undefined) void readAhead(runtime.client, id, agenda);
  }, [runtime, id, agenda, version]);
  return useCallback(
    () =>
      nextItem(
        runtime.store.list(daemon, OPEN_QUERY).rows,
        current,
        runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon),
        ferret,
      ),
    [runtime, daemon, current, ferret],
  );
}
