/** The watches of one topic, read once for every panel that draws them and read again while the page is open (Work E16). */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useSyncExternalStore } from 'react';
import { joinTopicWatches, type TopicWatchesState, topicWatchesState } from '../lib/topic-share.ts';

export function useTopicWatches(client: Pick<PluginClient, 'call'>, ask: string): TopicWatchesState {
  const join = useCallback((listener: () => void) => joinTopicWatches(client, ask, listener), [client, ask]);
  const snapshot = useCallback(() => topicWatchesState(client, ask), [client, ask]);
  return useSyncExternalStore(join, snapshot, snapshot);
}
