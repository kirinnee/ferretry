/** WHAT THE YES DOES, SAID BEFORE IT IS PRESSED: with nobody leading the task it starts a ferret, and a start costs money. */
import type { ReactNode } from 'react';
import type { TaskView } from '../../../contract/index.ts';
import { useStartState } from '../../hooks/use-start-state.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import type { DaemonConnection } from '../../lib/machine.ts';

export const yesStartsWords = (runtime: string): string => `Your yes starts a ferret, with ${runtime}.`;

/** With a stopped lead the yes starts that one again. */
export const yesWakesWords = (name: string): string => `Your yes starts ${name} again.`;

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
  return state?.state !== 'yes' || state.starts === undefined ? null : (
    <p className="fy-board-detail__quiet" data-yes-starts="">
      {yesStartsWords(state.starts)}
    </p>
  );
}
