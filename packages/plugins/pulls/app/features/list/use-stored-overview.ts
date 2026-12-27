/**
 * The kept reading of the overview (`overview-store.ts`) as a hook: it holds the store while the page is visible and the
 * caller is mounted, and draws what the store last read (at once, when it already read). The read is passive unless the
 * caller is a PR screen (`active`).
 */
import { useDocumentVisible } from '@ferretry/app';
import { useEffect, useSyncExternalStore } from 'react';
import type { PullsClient } from '../../lib/client.ts';
import { overviewStoreOf, type ReadMode, type Reading } from './overview-store.ts';

export function useStoredOverview(
  client: PullsClient,
  mode: ReadMode,
  /** The project this screen shows, so the daemon looks at its repositories first. */
  project?: string,
): { reading: Reading; refresh: () => void } {
  const store = overviewStoreOf(client);
  const visible = useDocumentVisible();
  useEffect(() => (visible ? store.retain(mode, project) : undefined), [store, visible, mode, project]);
  const reading = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return { reading, refresh: store.refresh };
}
