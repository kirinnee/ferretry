/**
 * The tasks of one topic, read for its page (Work E16) and read again when the board says something moved.
 */

import { useCallback, useEffect, useState } from 'react';
import type { TopicTasksResponse } from '../../contract/index.ts';
import { readTopicTasks } from '../lib/topic-client.ts';
import type { BoardRuntime } from '../views/runtime.ts';

export type TopicTasksState =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly read: TopicTasksResponse }
  | { readonly kind: 'failed' };

export function useTopicTasks(runtime: BoardRuntime, ask: string): TopicTasksState {
  const [state, setState] = useState<TopicTasksState>({ kind: 'reading' });
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn(value => value + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` is the re-read signal
  useEffect(() => {
    let live = true;
    readTopicTasks(runtime.client, ask).then(
      read => live && setState({ kind: 'ready', read }),
      () => live && setState({ kind: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [runtime.client, ask, turn]);
  useEffect(() => runtime.store.subscribe(reload), [runtime.store, reload]);
  return state;
}
