/**
 * A Work task's loops, read when its detail opens and again when the board says the task moved (its history grew or it was
 * touched). While it reads, the sections keep what they had; a failed read is `NO_LOOPS`, never an error on the page.
 */

import { useEffect, useState } from 'react';
import type { TaskView } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { NO_LOOPS, type WorkLoopsRead } from '../lib/work-detail-client.ts';

export interface WorkLoopsState {
  readonly loops: WorkLoopsRead;
  readonly reading: boolean;
}

const IDLE: WorkLoopsState = { loops: NO_LOOPS, reading: false };

/** What moves when the task did: a read made before it is read again. */
export const taskStamp = (task: Pick<TaskView, 'history' | 'lastTouchedAt'>): string =>
  `${String(task.history.length)}:${task.lastTouchedAt ?? ''}`;

export const useWorkLoops = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  task: Pick<TaskView, 'id' | 'history' | 'lastTouchedAt' | 'work'>,
): WorkLoopsState => {
  const [state, setState] = useState<WorkLoopsState>(IDLE);
  const isWork = task.work !== undefined;
  const stamp = taskStamp(task);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is what moves when the task does
  useEffect(() => {
    if (!isWork) {
      setState(IDLE);
      return;
    }
    let live = true;
    setState(previous => ({ loops: previous.loops, reading: true }));
    store.workLoops(machine, task.id).then(
      loops => {
        if (live) setState({ loops, reading: false });
      },
      () => {
        if (live) setState({ loops: NO_LOOPS, reading: false });
      },
    );
    return () => {
      live = false;
    };
  }, [store, machine, isWork, task.id, stamp]);
  return state;
};
