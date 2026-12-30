import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DeviceSync } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ConversationHistory } from './conversation-history.ts';
import { readConversationAround, readConversationPage, readConversationRecord } from './conversation-reads.ts';
import { ConversationBodies } from './conversation-bodies.ts';
import { readConversationRows } from './conversation-rows.ts';
import { ConversationProjection } from './conversation-projection.ts';

/**
 * How long after each answer "gone" the log is asked for again; the last one repeats. A machine that has just started says it
 * too, for the fraction of a second until its reader is up, and a chat that is back that soon must not stand still for longer
 * than that. A reader that is really down rests some minutes and comes back by itself.
 */
export const GONE_RETRIES_MS = [300, 1_000, 2_000, 4_000, 8_000, 15_000] as const;

/** Asks again and again, each time later, until the returned function is called. */
export function askWhileGone(ask: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const next = (turn: number): void => {
    timer = setTimeout(
      () => {
        if (stopped) return;
        // Armed first: the question itself may bring the answer that stops this, and one that throws ends nothing.
        next(turn + 1);
        ask();
      },
      GONE_RETRIES_MS[Math.min(turn, GONE_RETRIES_MS.length - 1)],
    );
  };
  next(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** The shell owns the connection and resume/cache. This chat owns only its separately requested older pages. */
export function useConversationLog(
  sync: DeviceSync | undefined,
  client: PluginClient,
  ferretId: string,
  /** What the page knows of the ferret and of the messages to it: any change may be the moment the log appears. */
  news: string,
) {
  const id = `conversation:${ferretId}`;
  const history = useMemo(
    () =>
      new ConversationHistory({
        page: (query, press) => readConversationPage(client, ferretId, query, press),
        around: place => readConversationAround(client, ferretId, place),
      }),
    [client, ferretId],
  );
  const view = useSyncExternalStore(history.subscribe, history.get, history.get);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a wiped/rebuilt log must not reuse full text or pending reads.
  const bodies = useMemo(
    () => new ConversationBodies(id => readConversationRecord(client, ferretId, id)),
    [client, ferretId, view.generation],
  );
  const bodyView = useSyncExternalStore(bodies.subscribe, bodies.get, bodies.get);
  useEffect(() => {
    bodies.start();
    return () => bodies.stop();
  }, [bodies]);
  useEffect(() => {
    history.start();
    if (sync === undefined) return () => history.stop();
    sync.register('conversation', value => readConversationRows(value) !== undefined);
    const read = (): void => {
      const object = sync.store.get(id);
      if (object !== undefined) history.accept(object);
    };
    const cancel = sync.store.subscribe(read);
    const release = sync.acquire();
    const leave = sync.store.follow(id);
    read();
    return () => {
      cancel();
      leave();
      release();
      history.stop();
    };
  }, [sync, history, id]);
  const { absent } = view;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a ferret that starts brings its log with it, and so does the first message to a new one, so either starts the short waits again.
  useEffect(() => {
    if (sync === undefined || !absent) return;
    // A second follow of an object that is gone subscribes again; the first one still holds it.
    return askWhileGone(() => sync.store.follow(id)());
  }, [sync, id, absent, news]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different conversation owns a new projection cache.
  const projection = useMemo(() => new ConversationProjection(), [history]);
  const entries = useMemo(
    () => projection.project(bodies.overlay(view.rows, bodyView)),
    [projection, view.rows, bodies, bodyView],
  );
  const loadBody = useCallback(
    (id: string, owner?: symbol) => {
      const row = history.get().rows.find(row => row.id === id);
      return row === undefined ? Promise.resolve() : bodies.load(row, owner);
    },
    [bodies, history],
  );
  const cancelBody = useCallback((id: string, owner?: symbol) => bodies.cancel(id, owner), [bodies]);
  const bodyControl = useMemo(
    () => ({
      states: bodyView.states,
      load: loadBody,
      cancel: cancelBody,
      holes: view.holes,
      fillGap: history.fillGap,
    }),
    [bodyView.states, loadBody, cancelBody, view.holes, history],
  );
  return { ...view, entries, control: history, bodies: bodyControl, available: sync !== undefined };
}
