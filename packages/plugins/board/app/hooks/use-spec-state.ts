/**
 * WHERE A SPEC'S YES STANDS, as the daemon says it now (`GET .../spec`): read when a Work task's detail opens and again whenever the
 * task moved (its history grew or it was touched: a yes, a replacement, a park). While it reads, the last answer stays, so the button
 * never flickers; a failed read is `null` and the section says the state has not been read. Nothing is guessed from the history.
 */

import { useEffect, useRef, useState } from 'react';
import type { TaskView, WorkSpecState } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';

/** What moves when the task did: a read made before it is read again. */
const taskStamp = (task: Pick<TaskView, 'history' | 'lastTouchedAt'>): string =>
  `${String(task.history.length)}:${task.lastTouchedAt ?? ''}`;

export const useSpecState = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  task: Pick<TaskView, 'id' | 'history' | 'lastTouchedAt' | 'work'>,
  /** Anything that must read the answer again though the task did not move (an item's stamp, a refused yes). */
  again = '',
): WorkSpecState | null => {
  const [state, setState] = useState<WorkSpecState | null>(null);
  const hasSpec = task.work?.spec !== undefined;
  const stamp = taskStamp(task);
  /** It was asked before: this time something changed. */
  const asked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is what moves when the task does
  useEffect(() => {
    if (!hasSpec) {
      setState(null);
      return;
    }
    let live = true;
    const anew = asked.current;
    asked.current = true;
    store.specState(machine, task.id, anew).then(
      answer => {
        if (live) setState(answer);
      },
      () => {
        if (live) setState(null);
      },
    );
    return () => {
      live = false;
    };
  }, [store, machine, hasSpec, task.id, stamp, again]);
  return state;
};
