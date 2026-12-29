/** WHAT THE YES DOES, SAID BEFORE IT IS PRESSED: it starts a new ferret where nobody leads the task, and a stopped lead again. A start costs money. */
import type { ReactNode } from 'react';
import type { TaskStartState, TaskView } from '../../../contract/index.ts';
import { useStartState } from '../../hooks/use-start-state.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import type { DaemonConnection } from '../../lib/machine.ts';

/** Nothing where the yes starts nobody. */
export const yesDoes = ({ starts, wakes }: Extract<TaskStartState, { state: 'yes' }>): string | undefined => {
  if (wakes !== undefined) return `Your yes starts ${wakes} again.`;
  return starts === undefined ? undefined : `Your yes starts a ferret, with ${starts}.`;
};

/** Over the buttons of a host that says the yes itself (an agenda item); nothing where the yes starts nobody. */
export function YesStartsLine({
  store,
  machine,
  task,
}: {
  readonly store: DaemonBoardStore;
  readonly machine: DaemonConnection;
  readonly task: TaskView;
}): ReactNode {
  const { state } = useStartState(store, machine, task);
  const words = state?.state === 'yes' ? yesDoes(state) : undefined;
  return words === undefined ? null : (
    <p className="fy-board-detail__quiet" data-yes-starts="">
      {words}
    </p>
  );
}
