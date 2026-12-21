/**
 * ONE ASK, READ FOR ITS PAGE (G1): the row the Agenda already holds draws at once (title, kind, summary) and `show` reads the
 * whole ask (ONE request). The item view is PAUSED (it becomes the topic document view): no tabs, no messages here.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AGENDA_QUERY, readAsk } from '../lib/ask-find.ts';

type AskRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly ask: AskFull }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' };

export interface ShownAsk {
  /** What the page draws before the whole ask is read: the row the Agenda list holds, if it holds it. */
  readonly row: AskRow | undefined;
  readonly read: AskRead;
  /** Reads the whole ask again (after an answer, or when the list says it moved). */
  readonly reload: () => void;
}

const failureStatus = (failure: unknown): number | undefined =>
  typeof failure === 'object' && failure !== null && typeof (failure as { status?: unknown }).status === 'number'
    ? (failure as { status: number }).status
    : undefined;

export function useAsk(runtime: AgendaRuntime, id: string): ShownAsk {
  const { store, client, connection } = runtime;
  const daemon = connection.daemonId;
  const list = useSyncExternalStore(
    store.subscribe,
    () => store.list(daemon, AGENDA_QUERY),
    () => store.list(daemon, AGENDA_QUERY),
  );
  const row = useMemo(() => list.rows.find(each => each.id === id), [list.rows, id]);
  // Scope the result during render too: effects have not run yet on the first frame of a new route.
  const [held, setRead] = useState<{ readonly client: typeof client; readonly id: string; readonly read: AskRead }>({
    client,
    id,
    read: { kind: 'reading' },
  });
  const read: AskRead = held.client === client && held.id === id ? held.read : { kind: 'reading' };
  const [turn, setTurn] = useState(0);
  // The row moving (re-worded, answered elsewhere, back from a snooze) is the signal to read the whole ask again. The summary is
  // the row's clip of the premise, so a rewrite that only changes the premise moves it too.
  const moved = row === undefined ? '' : `${row.at}|${row.state}|${row.waiting}|${row.title}|${row.summary ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` and `turn` are the re-read signals
  useEffect(() => {
    let live = true;
    readAsk(client, id).then(
      ask => live && setRead({ client, id, read: { kind: 'ready', ask } }),
      failure =>
        live && setRead({ client, id, read: failureStatus(failure) === 404 ? { kind: 'gone' } : { kind: 'failed' } }),
    );
    return () => {
      live = false;
    };
  }, [client, id, moved, turn]);
  const reload = useCallback(() => setTurn(value => value + 1), []);
  return { row, read, reload };
}
