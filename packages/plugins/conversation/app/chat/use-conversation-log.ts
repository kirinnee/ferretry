import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DeviceSync } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ConversationHistory } from './conversation-history.ts';
import { readConversationAround, readConversationPage, readConversationRecord } from './conversation-reads.ts';
import { ConversationBodies } from './conversation-bodies.ts';
import { readConversationRows } from './conversation-rows.ts';
import { ConversationProjection } from './conversation-projection.ts';

/** How often a log the machine cannot give now is asked for again: its reader rests some minutes and comes back by itself. */
export const GONE_RETRY_MS = 15_000;

/** The shell owns the connection and resume/cache. This chat owns only its separately requested older pages. */
export function useConversationLog(sync: DeviceSync | undefined, client: PluginClient, ferretId: string) {
  const id = `conversation:${ferretId}`;
  const history = useMemo(
    () =>
      new ConversationHistory({
        page: (query, press) => readConversationPage(client, ferretId, query, press),
        around: (identity, offset) => readConversationAround(client, ferretId, identity, offset),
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
  const gone = view.status === 'gone';
  useEffect(() => {
    if (sync === undefined || !gone) return;
    // A second follow of an object that is gone subscribes again; the first one still holds it.
    const timer = setInterval(() => sync.store.follow(id)(), GONE_RETRY_MS);
    return () => clearInterval(timer);
  }, [sync, id, gone]);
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
