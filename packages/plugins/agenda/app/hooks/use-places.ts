/** The small stores the four places draw from, each kept for as long as the page shows them (`lib/places*.ts`, `lib/topic-*.ts`). */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../contract/index.ts';
import { type AgendaCall, agendaCall } from '../lib/agenda-call.ts';
import { AUDIT_LIST } from '../lib/agenda-wire.ts';
import { AuditPageSchema, auditEntry, type LogEntry } from '../lib/places-log.ts';
import { PlacesSearch } from '../lib/places-search.ts';
import { TopicIndex } from '../lib/topic-index.ts';
import { TopicSeen } from '../lib/topic-seen.ts';

/** How many security-log records the Log asks for (the daemon's default page). */
const AUDIT_PAGE = '50';

/**
 * Each followed topic's open-agenda count, the topic of each agenda and the round each answer button stands for, re-read when the
 * topics or the open list changed. `drop` takes one row's button away (its round changed under it).
 */
export function useTopicFacts(client: AgendaCall, topics: readonly AskRow[], open: readonly AskRow[]) {
  const index = useMemo(() => new TopicIndex(), []);
  const snapshot = useSyncExternalStore(index.subscribe, index.getSnapshot, index.getSnapshot);
  const signature = `${topics.map(topic => `${topic.id}@${topic.at}`).join()}|${open.map(row => row.id).join()}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only when the signature (what changed) does
  useEffect(() => {
    if (topics.length === 0) return;
    void index.refresh(
      client,
      topics.map(topic => topic.id),
      signature,
    );
  }, [index, client, signature]);
  return { snapshot, drop: index.drop };
}

/** This device's seen marks for one machine's topics, in browser storage when there is some. */
export function useTopicSeen(daemon: string): TopicSeen {
  const seen = useMemo(() => {
    let storage: Storage | undefined;
    try {
      storage = typeof localStorage === 'undefined' ? undefined : localStorage;
    } catch {
      storage = undefined;
    }
    return new TopicSeen(storage, `fy.agenda.topic-seen.${daemon}`);
  }, [daemon]);
  useSyncExternalStore(seen.subscribe, seen.getSnapshot, seen.getSnapshot);
  return seen;
}

/** One search box over this machine's search; nothing keeps running once the page is gone. */
export function usePlacesSearch(client: AgendaCall) {
  const search = useMemo(() => new PlacesSearch(client), [client]);
  const view = useSyncExternalStore(search.subscribe, search.getSnapshot, search.getSnapshot);
  useEffect(() => () => search.stop(), [search]);
  return { search, view };
}

/** The security log's latest records as Log entries; a machine that will not show them (locked, refused) shows none. */
export function useAuditEntries(client: AgendaCall): readonly LogEntry[] {
  const [entries, setEntries] = useState<readonly LogEntry[]>([]);
  useEffect(() => {
    let live = true;
    void agendaCall(client, AUDIT_LIST, { query: { limit: AUDIT_PAGE } })
      .then(body => AuditPageSchema.safeParse(body))
      .then(view => {
        if (live && view.success) setEntries(view.data.records.map(auditEntry));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client]);
  return entries;
}
