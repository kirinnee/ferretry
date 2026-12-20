/**
 * ONE TOPIC, READ FOR ITS PAGE (Work E16): the topic and its agendas in one request, read again when Asks says something moved
 * (`asks.v2.changed`) and when the page asks (after an answer). A 404 is a topic that is not here, any other failure a read that failed.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useCallback, useEffect, useState } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { readTopic, type TopicReadView } from '../lib/topic-read.ts';

export type TopicState =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly topic: TopicReadView }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' };

const READING: TopicState = { kind: 'reading' };

const statusOf = (failure: unknown): number | undefined =>
  typeof failure === 'object' && failure !== null && typeof (failure as { status?: unknown }).status === 'number'
    ? (failure as { status: number }).status
    : undefined;

/** How often a topic is read again when the client has no event stream to say something moved. */
const TOPIC_REFRESH_MS = 30_000;

export function useTopic(
  runtime: AgendaRuntime,
  id: string,
): { readonly state: TopicState; readonly reload: () => void } {
  const { client } = runtime;
  // The state is held WITH the topic it was read for: another topic's read is never this one's page.
  const [held, setHeld] = useState<{ readonly id: string; readonly state: TopicState }>({ id, state: READING });
  const setState = useCallback((state: TopicState) => setHeld({ id, state }), [id]);
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn(value => value + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` is the re-read signal
  useEffect(() => {
    let live = true;
    readTopic(client, id).then(
      topic => live && setState({ kind: 'ready', topic }),
      failure => live && setState(statusOf(failure) === 404 ? { kind: 'gone' } : { kind: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [client, id, turn, setState]);
  useEffect(() => {
    const off = (
      client as { subscribe?: (event: typeof AsksChangedV2, listener: () => void) => () => void }
    ).subscribe?.(AsksChangedV2, reload);
    if (off !== undefined) return off;
    // No event stream on this client: read again on an interval and when the window gets focus, rather than never.
    const timer = setInterval(reload, TOPIC_REFRESH_MS);
    globalThis.addEventListener?.('focus', reload);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.('focus', reload);
    };
  }, [client, reload]);
  return { state: held.id === id ? held.state : READING, reload };
}
