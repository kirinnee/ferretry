/** The small stores the four places draw from, each kept for as long as the page shows them (`lib/places*.ts`, `lib/topic-*.ts`). */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../contract/index.ts';
import { type AgendaCall, agendaCall } from '../lib/agenda-call.ts';
import { AUDIT_LIST } from '../lib/agenda-wire.ts';
import { AuditPageSchema, auditEntry, type LogEntry } from '../lib/places-log.ts';
import { PlacesSearch } from '../lib/places-search.ts';
import { readTaskHistory, taskEntry } from '../lib/task-history.ts';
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

/**
 * The task history the Log shows (Board's `GET /v1/board/history`), newest first, a page at a time: the first page when the Log opens
 * (or the topic changes) and the next on `more`. A machine without Board, or one that refuses, has none and says nothing: the Log is a view.
 */
export function useTaskHistory(client: AgendaCall, topic?: string) {
  const [state, setState] = useState<{
    readonly entries: readonly LogEntry[];
    readonly next: string | null;
    readonly reading: boolean;
  }>({ entries: [], next: null, reading: true });
  const generation = useRef(0);
  const reading = useRef(false);
  const read = useCallback(
    (before: string | undefined) => {
      const mine = before === undefined ? ++generation.current : generation.current;
      reading.current = true;
      setState(was => ({ ...was, reading: true }));
      readTaskHistory(client, {
        ...(topic === undefined ? {} : { topic }),
        ...(before === undefined ? {} : { before }),
      }).then(
        page => {
          if (generation.current !== mine) return;
          reading.current = false;
          setState(was => {
            const kept = before === undefined ? [] : was.entries;
            return {
              entries: [...kept, ...page.entries.map((entry, index) => taskEntry(entry, kept.length + index))],
              next: page.next,
              reading: false,
            };
          });
        },
        () => {
          if (generation.current !== mine) return;
          reading.current = false;
          setState(was => ({ ...was, next: null, reading: false }));
        },
      );
    },
    [client, topic],
  );
  useEffect(() => {
    read(undefined);
    return () => {
      generation.current += 1;
    };
  }, [read]);
  const next = state.next;
  const more = useCallback(() => {
    if (next !== null && !reading.current) read(next);
  }, [next, read]);
  return { entries: state.entries, more: next !== null, loadMore: more, reading: state.reading };
}
