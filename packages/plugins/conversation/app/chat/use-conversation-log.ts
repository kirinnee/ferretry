import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { DeviceSync } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ConversationHistory } from './conversation-history.ts';
import { readConversationPage, readConversationRecord } from './conversation-reads.ts';
import { ConversationBodies } from './conversation-bodies.ts';
import { conversationEntries, readConversationRows } from './conversation-rows.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** An unchanged row is the same object: React can keep selection, an open card, and an interactive frame. */
function stableEntries(
  before: readonly TranscriptEntry[],
  after: readonly TranscriptEntry[],
): readonly TranscriptEntry[] {
  const old = new Map(before.map(entry => [entry.id, entry]));
  return after.map(entry => {
    const known = old.get(entry.id);
    return known !== undefined && JSON.stringify(known) === JSON.stringify(entry) ? known : entry;
  });
}

/** The shell owns the connection and resume/cache. This chat owns only its separately requested older pages. */
export function useConversationLog(sync: DeviceSync | undefined, client: PluginClient, ferretId: string) {
  const id = `conversation:${ferretId}`;
  const history = useMemo(
    () => new ConversationHistory({ page: (query, press) => readConversationPage(client, ferretId, query, press) }),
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
    for (const row of view.rows)
      if (
        row.kind !== 'tool-result' &&
        (row.clipped === true || row.clippedFrom !== undefined) &&
        bodyView.states.get(row.id)?.kind !== 'failed'
      )
        void bodies.load(row);
  }, [bodies, view.rows, bodyView]);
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
  const kept = useRef<readonly TranscriptEntry[]>([]);
  const entries = useMemo(() => {
    const next = stableEntries(kept.current, conversationEntries(bodies.overlay(view.rows, bodyView)));
    kept.current = next;
    return next;
  }, [view.rows, bodies, bodyView]);
  const loadBody = useCallback(
    (id: string) => {
      const row = history.get().rows.find(row => row.id === id);
      return row === undefined ? Promise.resolve() : bodies.load(row);
    },
    [bodies, history],
  );
  const bodyControl = useMemo(() => ({ states: bodyView.states, load: loadBody }), [bodyView.states, loadBody]);
  return { ...view, entries, control: history, bodies: bodyControl, available: sync !== undefined };
}
