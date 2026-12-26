/**
 * ONE ASK, READ FOR ITS PAGE (G1): the row the Agenda already holds draws at once (title, kind, summary) and `show` reads the
 * whole ask (ONE request). The item view is PAUSED (it becomes the topic document view): no tabs, no messages here.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AGENDA_QUERY, readAsk } from '../lib/ask-find.ts';
import { aheadOf } from '../lib/read-ahead.ts';

type AskRead =
  | { readonly kind: 'reading' }
  /** `lost`: a later read failed and the last good ask is kept (it may be old); the page says so and offers Try again. */
  | { readonly kind: 'ready'; readonly ask: AskFull; readonly lost?: true }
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

/** What a page draws on its first frame: the ask as it was read ahead of a press, or nothing yet. */
const firstRead = (client: object, id: string): AskRead => {
  const { ask } = aheadOf(client, id);
  return ask === undefined ? { kind: 'reading' } : { kind: 'ready', ask };
};

/** How often an ask is read again when the client has no event stream to say it moved. */
const ASK_REFRESH_MS = 30_000;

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
    read: firstRead(client, id),
  });
  const read: AskRead = held.client === client && held.id === id ? held.read : { kind: 'reading' };
  const [turn, setTurn] = useState(0);
  // The row moving (re-worded, answered elsewhere, back from a snooze) is a signal to read the whole ask again. It is not the only
  // one: a rewrite can leave every field of the row as it was (the premise clipped to the same summary, the tabs or context
  // alone), and the row can be absent from the open list. So Asks saying an ask changed reads it again too, and the page keys
  // everything on the version that read answers.
  const moved = row === undefined ? '' : `${row.at}|${row.state}|${row.waiting}|${row.title}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` and `turn` are the re-read signals
  useEffect(() => {
    let live = true;
    readAsk(client, id).then(
      ask => live && setRead({ client, id, read: { kind: 'ready', ask } }),
      failure =>
        live &&
        setRead(previous =>
          failureStatus(failure) === 404
            ? { client, id, read: { kind: 'gone' } }
            : // One lost read never takes the ask off the page: the last good read of THIS ask stays, with a line and a way to try again.
              previous.client === client && previous.id === id && previous.read.kind === 'ready'
              ? { client, id, read: { kind: 'ready', ask: previous.read.ask, lost: true } }
              : { client, id, read: { kind: 'failed' } },
        ),
    );
    return () => {
      live = false;
    };
  }, [client, id, moved, turn]);
  const reload = useCallback(() => setTurn(value => value + 1), []);
  useEffect(() => {
    const off = (
      client as { subscribe?: (event: typeof AsksChangedV2, listener: () => void) => () => void }
    ).subscribe?.(AsksChangedV2, reload);
    if (off !== undefined) return off;
    // No event stream on this client: read again on an interval and when the window gets focus, rather than never.
    const timer = setInterval(reload, ASK_REFRESH_MS);
    globalThis.addEventListener?.('focus', reload);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.('focus', reload);
    };
  }, [client, reload]);
  // The connection is back after it was away: the "asks changed" said meanwhile was never heard, so what this page shows is read once more.
  useEffect(() => runtime.onBack?.(reload), [runtime, reload]);
  return { row, read, reload };
}
