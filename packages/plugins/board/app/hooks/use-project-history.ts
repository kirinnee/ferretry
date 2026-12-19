/**
 * THE PROJECT-WIDE HISTORY, as a hook a page builds on (no markup): what happened to tasks across a project or a topic,
 * newest first, read a page at a time.
 *
 *   useProjectHistory(client, { project?, topic? })   entries read so far, `loadMore`, `reload`, and the states
 *
 * The first page is read when the scope is given or changes; `loadMore` reads the page after the last one (a no-op while
 * a read is in flight or there is no next page). An answer that arrives after the scope changed, or after unmount, is
 * dropped. A refusal is a state (`error`), never a throw.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardProjectId, ProjectHistoryEntry } from '../../contract/index.ts';
import { fetchProjectHistory } from '../lib/project-history-client.ts';

/** What scopes the listing: a project (default: every project) and a topic (an ask: `A12` or `^A12`). */
export interface ProjectHistoryScope {
  readonly project?: BoardProjectId | undefined;
  readonly topic?: string | undefined;
}

export interface ProjectHistoryView {
  readonly entries: readonly ProjectHistoryEntry[];
  /** `loading`: the first page is being read; `ready`: it was read; `error`: the last read was refused. */
  readonly status: 'loading' | 'ready' | 'error';
  readonly error: string | null;
  /** An older page is being read. */
  readonly loadingMore: boolean;
  /** Older entries are waiting. */
  readonly hasMore: boolean;
  readonly loadMore: () => void;
  /** Reads the first page again (a refusal's Try again). */
  readonly reload: () => void;
}

interface Held {
  readonly entries: readonly ProjectHistoryEntry[];
  readonly next: string | null;
  readonly status: ProjectHistoryView['status'];
  readonly error: string | null;
  readonly loadingMore: boolean;
}

const FIRST: Held = { entries: [], next: null, status: 'loading', error: null, loadingMore: false };

const sentence = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export const useProjectHistory = (
  client: Pick<PluginClient, 'call'>,
  scope: ProjectHistoryScope = {},
): ProjectHistoryView => {
  const { project, topic } = scope;
  const [held, setHeld] = useState<Held>(FIRST);
  const [round, setRound] = useState(0);
  // The read the screen still wants: a later one (a changed scope, a reload) retires every answer that comes after it.
  const current = useRef(0);
  const reading = useRef(false);
  const heldNow = useRef(held);
  heldNow.current = held;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is what a reload moves
  useEffect(() => {
    const mine = ++current.current;
    reading.current = true;
    setHeld(FIRST);
    fetchProjectHistory(client, {
      ...(project === undefined ? {} : { project }),
      ...(topic === undefined ? {} : { topic }),
    })
      .then(page => {
        if (current.current !== mine) return;
        reading.current = false;
        setHeld({ entries: page.entries, next: page.next, status: 'ready', error: null, loadingMore: false });
      })
      .catch((reason: unknown) => {
        if (current.current !== mine) return;
        reading.current = false;
        setHeld({ ...FIRST, status: 'error', error: sentence(reason) });
      });
    return () => {
      current.current++;
    };
  }, [client, project, topic, round]);

  const loadMore = useCallback(() => {
    const { next, status } = heldNow.current;
    if (reading.current || status !== 'ready' || next === null) return;
    const mine = current.current;
    reading.current = true;
    setHeld(was => ({ ...was, loadingMore: true }));
    fetchProjectHistory(client, {
      ...(project === undefined ? {} : { project }),
      ...(topic === undefined ? {} : { topic }),
      before: next,
    })
      .then(page => {
        if (current.current !== mine) return;
        reading.current = false;
        setHeld(was => ({ ...was, entries: [...was.entries, ...page.entries], next: page.next, loadingMore: false }));
      })
      .catch((reason: unknown) => {
        if (current.current !== mine) return;
        reading.current = false;
        setHeld(was => ({ ...was, status: 'error', error: sentence(reason), loadingMore: false }));
      });
  }, [client, project, topic]);

  const reload = useCallback(() => setRound(was => was + 1), []);

  return {
    entries: held.entries,
    status: held.status,
    error: held.error,
    loadingMore: held.loadingMore,
    hasMore: held.next !== null,
    loadMore,
    reload,
  };
};
