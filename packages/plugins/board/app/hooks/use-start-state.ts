/**
 * WHO HAS A TASK, as the daemon says it now (`GET .../start`), by the very rule its start decides with. Read when the page opens and again
 * whenever the task moved (its history grew, it was touched, a ferret on it went), so a ferret put on it elsewhere shows by itself. While it reads,
 * the last answer stays; one that cannot be read is `null` and the page then offers no start.
 */
import { useCallback, useEffect, useState } from 'react';
import type { TaskStartState, TaskView } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';

/** What moves when the task does: its history grew, it was touched, a ferret on it came or went. */
const stampOf = (task: Pick<TaskView, 'history' | 'lastTouchedAt' | 'activity' | 'assignee'>): string =>
  `${String(task.history.at(-1)?.seq ?? 0)}:${task.lastTouchedAt ?? ''}:${task.activity}:${task.assignee ?? ''}`;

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
  const stamp = stampOf(task);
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

/** The same for several tasks at once, by their id. One that is not read yet, or cannot be read, is not in it. */
export const useStartStates = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  tasks: readonly TaskView[],
): ReadonlyMap<string, TaskStartState> => {
  const [read, setRead] = useState<ReadonlyMap<string, TaskStartState>>(new Map());
  const wanted = tasks.map(task => `${task.id}@${stampOf(task)}`).join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `wanted` is what moves when one of the tasks does
  useEffect(() => {
    let live = true;
    void Promise.all(
      tasks.map(async ({ id }) => [id, await store.startState(machine, id).catch(() => undefined)] as const),
    ).then(answers => {
      if (live) setRead(new Map(answers.flatMap(([id, state]) => (state === undefined ? [] : [[id, state] as const]))));
    });
    return () => {
      live = false;
    };
  }, [store, machine, wanted]);
  return read;
};
