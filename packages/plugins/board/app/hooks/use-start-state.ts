/**
 * WHO HAS A TASK, as the daemon says it now (`GET .../start`), by the very rule its start decides with. Read when the page opens and again
 * whenever the task moved (its history grew, it was touched, a ferret on it went), so a ferret put on it elsewhere shows by itself. While it reads,
 * the last answer stays; one that cannot be read is `null` and the page then offers no start.
 */
import { useCallback, useEffect, useState } from 'react';
import type { TaskStartState, TaskView } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';

export interface StartStateRead {
  readonly state: TaskStartState | null;
  /** Asks once more (after a press). */
  readonly again: () => void;
}

export const useStartState = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  task: Pick<TaskView, 'id' | 'history' | 'lastTouchedAt' | 'activity' | 'assignee'>,
): StartStateRead => {
  const [read, setRead] = useState<{ readonly task: string; readonly state: TaskStartState | null } | null>(null);
  const [asked, setAsked] = useState(0);
  const again = useCallback(() => setAsked(count => count + 1), []);
  const stamp = `${String(task.history.at(-1)?.seq ?? 0)}:${task.lastTouchedAt ?? ''}:${task.activity}:${task.assignee ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is what moves when the task does, `asked` when a press wants it read
  useEffect(() => {
    let live = true;
    const say = (state: TaskStartState | null): void => {
      if (live) setRead({ task: task.id, state });
    };
    store.startState(machine, task.id).then(say, () => say(null));
    return () => {
      live = false;
    };
  }, [store, machine, task.id, stamp, asked]);
  return { state: read?.task === task.id ? read.state : null, again };
};
