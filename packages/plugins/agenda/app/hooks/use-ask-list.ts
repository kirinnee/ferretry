/**
 * ONE ASK LIST, READ FOR A SCREEN (G1): the held page at once, the live first page (one request), then at most
 * {@link IDLE_PAGES} more pages once the screen has drawn, and the ferret names after that. The page's own "show more" reads
 * one more page on demand. Nothing waits for a later step to draw an earlier one.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { AskQuery } from '../lib/ask-find.ts';
import type { AskList } from '../lib/ask-store.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import type { FerretName } from '../lib/ferret-names.ts';

/** How many more pages the screen reads by itself after its first one (25 rows each). The rest wait for a tap. */
export const IDLE_PAGES = 3;

export interface ShownAskList {
  readonly list: AskList;
  readonly names: ReadonlyMap<string, FerretName>;
  /** Reads one more page now. */
  readonly more: () => void;
}

export function useAskList(
  runtime: AgendaRuntime,
  query: AskQuery,
  options: {
    readonly names?: boolean /** `false`: not read yet (a list the page needs only after its first screen has drawn). */;
    readonly enabled?: boolean;
  } = {},
): ShownAskList {
  const { store, names, client, connection } = runtime;
  const daemon = connection.daemonId;
  const list = useSyncExternalStore(
    store.subscribe,
    () => store.list(daemon, query),
    () => store.list(daemon, query),
  );
  const known = useSyncExternalStore(names.subscribe, names.getSnapshot, names.getSnapshot);
  const queryText = JSON.stringify(query);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the query is compared by value (`queryText`)
  useEffect(() => {
    if (options.enabled === false) return;
    let live = true;
    // The screen shows this list: it is re-read after every change for as long as it is mounted, then held and forgotten.
    const release = store.retain(daemon, query);
    void store
      .read(daemon, client, query)
      // The first page has drawn: now the idle walk, then the names. Neither is needed for the first screen.
      .then(() => (live ? store.walk(daemon, client, query, IDLE_PAGES) : undefined))
      .then(() => (live && options.names !== false ? names.read(client) : undefined))
      .catch(() => undefined);
    return () => {
      live = false;
      release();
    };
    // The query is compared by value: a new object of the same query is not a new read.
  }, [store, daemon, client, queryText, names, options.names, options.enabled]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the query is compared by value (`queryText`)
  const more = useCallback(() => void store.more(daemon, client, query), [store, daemon, client, queryText]);
  return { list, names: known, more };
}
