/**
 * ONE THING OF A MACHINE, READ AND KEPT TRUE while a page shows it: read once, again when the machine says something moved (`event`) and
 * again when the page asks (`reload`, after an answer). A client with no event stream reads on an interval and when the window gets
 * focus, rather than never.
 *
 * THE STREAM HAS NO MEMORY: what moved while it was away is never told later. So each time it comes live, the first time too, what was
 * read before that is read once more: a phone that wakes shows today's picture. A page opened on a live stream reads once. It is the
 * client's OWN stream that counts, so a page of a linked machine goes by that machine's.
 *
 * A 404 is a thing that is not here; any other refusal is a read that failed. A read that got no real answer (it died on its way, or
 * the machine was too busy) says nothing about the thing: what stands stays, and it is asked again by itself, for the first second of
 * a phone that comes back is just when reads die.
 */

import type { EventDef } from '@ferretry/kernel/contract';
import type { PluginFeed } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isCarrierOutage } from '../client/transport.ts';

export type LiveRead<Value> =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly value: Value }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' };

const READING = { kind: 'reading' } as const;

/** How often it is read again when the client has no event stream to say something moved. */
const REFRESH_MS = 30_000;

/** How long after a read with no real answer it is asked again; the last one repeats, and a real answer starts over. */
const AGAIN_MS = [2_000, 5_000, 10_000, REFRESH_MS] as const;

const statusOf = (failure: unknown): number | undefined =>
  typeof failure === 'object' && failure !== null && typeof (failure as { status?: unknown }).status === 'number'
    ? (failure as { status: number }).status
    : undefined;

/** Whether a read got no real answer: nothing arrived, or the machine was too busy to say. */
const unanswered = (failure: unknown): boolean => {
  const status = statusOf(failure) ?? 0;
  return isCarrierOutage(failure) || status === 429 || status >= 500;
};

export function useLiveRead<Client extends object, Value>(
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
  /** How many reads in a row got no real answer. */
  const missed = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` is the re-read signal
  useEffect(() => {
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const settle = (state: LiveRead<Value>): void => {
      if (!live) return;
      missed.current = 0;
      setHeld({ id, state });
    };
    read(client, id).then(
      value => settle({ kind: 'ready', value }),
      failure => {
        if (!unanswered(failure)) return settle(statusOf(failure) === 404 ? { kind: 'gone' } : { kind: 'failed' });
        if (!live) return;
        setHeld(was => (was.id === id && was.state.kind === 'ready' ? was : { id, state: { kind: 'failed' } }));
        again = setTimeout(reload, AGAIN_MS[Math.min(missed.current, AGAIN_MS.length - 1)]);
        missed.current += 1;
      },
    );
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [client, id, read, turn, reload]);
  // Told of changes only: a page drawn on a live stream hears nothing here, so it reads once.
  useEffect(
    () =>
      (client as { readonly feed?: Pick<PluginFeed, 'subscribeLive'> }).feed?.subscribeLive(on => {
        if (on) reload();
      }),
    [client, reload],
  );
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
