/**
 * ONE THING OF A MACHINE, READ AND KEPT TRUE while a page shows it: read once, again when the machine says something moved (`event`) and
 * again when the page asks (`reload`, after an answer). A client with no event stream reads on an interval and when the window gets
 * focus, rather than never. A 404 is a thing that is not here; any other failure is a read that failed. What this device keeps of it
 * stands first (`kept/kept-client.ts`), and an answer that says the same draws nothing again.
 */

import type { EventDef } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useState } from 'react';
import { type KeptClient, keptFirst } from '../kept/kept-client.ts';
import { sameAnswer } from '../kept/same-answer.ts';

export type LiveRead<Value> =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly value: Value }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' };

const READING = { kind: 'reading' } as const;

/** How often it is read again when the client has no event stream to say something moved. */
const REFRESH_MS = 30_000;

const statusOf = (failure: unknown): number | undefined =>
  typeof failure === 'object' && failure !== null && typeof (failure as { status?: unknown }).status === 'number'
    ? (failure as { status: number }).status
    : undefined;

export function useLiveRead<Client extends KeptClient, Value>(
  client: Client,
  id: string,
  /** The read itself. KEEP IT STABLE (a function of a module): a new function is a new read. */
  read: (client: Client, id: string) => Promise<Value>,
  event: EventDef,
): { readonly state: LiveRead<Value>; readonly reload: () => void } {
  // The state is held WITH the id it was read for: another one's read is never this one's page.
  const [held, setHeld] = useState<{ readonly id: string; readonly state: LiveRead<Value> }>({ id, state: READING });
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn(value => value + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` is the re-read signal
  useEffect(() => {
    let live = true;
    const settle = (state: LiveRead<Value>): void => {
      if (live) setHeld(held => (held.id === id && sameAnswer(held.state, state) ? held : { id, state }));
    };
    keptFirst(
      client,
      from => read(from, id),
      // Only before the first answer: a page that shows one has nothing to take from what was kept.
      value =>
        live &&
        setHeld(held =>
          held.id === id && held.state.kind === 'ready' ? held : { id, state: { kind: 'ready', value } },
        ),
    ).then(
      value => settle({ kind: 'ready', value }),
      failure => settle(statusOf(failure) === 404 ? { kind: 'gone' } : { kind: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [client, id, read, turn]);
  useEffect(() => {
    const off = (
      client as { readonly subscribe?: (event: EventDef, listener: () => void) => (() => void) | undefined }
    ).subscribe?.(event, reload);
    if (off !== undefined) return off;
    const timer = setInterval(reload, REFRESH_MS);
    globalThis.addEventListener?.('focus', reload);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.('focus', reload);
    };
  }, [client, event, reload]);
  return { state: held.id === id ? held.state : READING, reload };
}
