/**
 * The tree of one topic, read for its page (Work E16) through the one read every Board panel of that topic shares, and read again
 * (once, debounced) when the board says something moved.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { joinTopicRead, type TopicTreeState, topicReadState } from '../lib/topic-share.ts';
import type { BoardRuntime } from '../views/runtime.ts';

export function useTopicTree(runtime: BoardRuntime, ask: string): TopicTreeState {
  const join = useCallback((listener: () => void) => joinTopicRead(runtime, ask, listener), [runtime, ask]);
  const snapshot = useCallback(() => topicReadState(runtime, ask), [runtime, ask]);
  return useSyncExternalStore(join, snapshot, snapshot);
}
