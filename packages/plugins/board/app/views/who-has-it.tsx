/**
 * WHO HAS THE TASK OF AN ITEM NOW, over the message box of an item whose own ferret does not run (the `conversation.resting` panel `who-has-it`).
 * What is typed there starts that ferret again, beside whoever took the task meanwhile: so it is said before a word is sent, with the way to that
 * ferret's chat. Over the item of a plan it says what starts the ferret again: a message always does, the yes only by the rule the yes itself goes by
 * (`daemon/lib/work/line-rule.ts`). Both are read from the task's own Start (`GET .../start`), so what is said is what happens.
 */
import { RouteLink } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import type { TaskView } from '../../contract/index.ts';
import { useBoardTask } from '../hooks/use-board.ts';
import { useStartState } from '../hooks/use-start-state.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { ferretPath } from '../lib/paths.ts';
import type { BoardRuntime } from './runtime.ts';

const LINE = 'm-0 px-1 py-1 text-sm text-fg';

function Holder({
  runtime,
  task,
  own,
  yes,
}: {
  readonly runtime: BoardRuntime;
  readonly task: TaskView;
  /** The item's own ferret. */
  readonly own: string;
  /** The item is the yes to the task's plan, and that ferret has ended. */
  readonly yes: boolean;
}): ReactNode {
  const { state } = useStartState(runtime.store, THIS_MACHINE, task);
  if (yes && state?.state === 'yes')
    return (
      <p className={LINE} data-yes-wakes={state.wakes === undefined ? 'no' : 'yes'} role="status">
        {state.wakes === undefined
          ? 'A message starts it again.'
          : task.owner === own
            ? 'Your yes or a message starts it again.'
            : `Your yes starts ${state.wakes} again. A message starts this one.`}
      </p>
    );
  if (state?.state !== 'held' || state.ferret === own) return null;
  return (
    <p className={LINE} data-who-has-it={state.ferret} role="status">
      <RouteLink onNavigate={navigateTo} to={ferretPath(THIS_MACHINE.daemonId, state.ferret)}>
        {state.name}
      </RouteLink>{' '}
      {yes ? 'has this task now and gets your yes. A message starts the stopped one again.' : 'has this task now.'}
    </p>
  );
}

export const whoHasIt = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function WhoHasIt(props: PanelProps): ReactNode {
    const { subject, task: id, yes } = props as PanelProps & { readonly task?: unknown; readonly yes?: unknown };
    const asked = typeof id === 'string' && id !== '' ? id : undefined;
    const { task } = useBoardTask(runtime.store, asked === undefined ? undefined : THIS_MACHINE, asked ?? '');
    return task === null || typeof subject !== 'string' ? null : (
      <Holder key={task.id} own={subject} runtime={runtime} task={task} yes={yes === true} />
    );
  };
