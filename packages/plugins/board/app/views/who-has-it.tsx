/**
 * WHO HAS THE TASK (OR EACH TASK) OF AN ITEM NOW, over the message box of an item whose own ferret does not run (the `conversation.resting` panel `who-has-it`).
 * What is typed there starts that ferret again, beside whoever took the task meanwhile: so it is said before a word is sent, with the way to that
 * ferret's chat. Over the item of a plan it says what starts the ferret again: a message always does, the yes only by the rule the yes itself goes by
 * (`daemon/lib/work/line-rule.ts`). Both are read from the task's own Start (`GET .../start`), so what is said is what happens.
 */
import { RouteLink } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import type { TaskView } from '../../contract/index.ts';
import { useBoardTask, useBoardTasks } from '../hooks/use-board.ts';
import { useStartState, useStartStates } from '../hooks/use-start-state.ts';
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

/** The most ferrets named over a box, and the most letters of a task's name: these lines stand over the place he types in. */
const FERRETS_NAMED = 3;
const NAME_LETTERS = 48;

const nameOf = ({ title }: Pick<TaskView, 'title'>): string => {
  const letters = [...title];
  return `“${
    letters.length > NAME_LETTERS
      ? `${letters
          .slice(0, NAME_LETTERS - 1)
          .join('')
          .trimEnd()}…`
      : title
  }”`;
};

/** “Fix the gate”; “Fix the gate” and “Paint it”; “Fix the gate” and 3 more of these tasks. */
const namesOf = ([first, second, ...rest]: readonly string[]): string => {
  if (second === undefined) return first ?? '';
  return rest.length === 0 ? `${first} and ${second}` : `${first} and ${rest.length + 1} more of these tasks`;
};

/** An item about several tasks: one line for each ferret that has some of them, with the way to its chat. */
function Holders({
  runtime,
  ids,
  own,
}: {
  readonly runtime: BoardRuntime;
  readonly ids: readonly string[];
  readonly own: string;
}): ReactNode {
  const tasks = useBoardTasks(runtime.store, THIS_MACHINE, ids).flatMap(({ task }) => (task === null ? [] : [task]));
  const states = useStartStates(runtime.store, THIS_MACHINE, tasks);
  const held = new Map<string, { readonly name: string; readonly tasks: string[] }>();
  for (const task of tasks) {
    const state = states.get(task.id);
    if (state?.state !== 'held' || state.ferret === own) continue;
    const already = held.get(state.ferret);
    if (already === undefined) held.set(state.ferret, { name: state.name, tasks: [nameOf(task)] });
    else already.tasks.push(nameOf(task));
  }
  if (held.size === 0) return null;
  const more = held.size - FERRETS_NAMED;
  return (
    <div role="status">
      {[...held].slice(0, FERRETS_NAMED).map(([ferret, { name, tasks: names }]) => (
        <p className={LINE} data-who-has-it={ferret} key={ferret}>
          <RouteLink onNavigate={navigateTo} to={ferretPath(THIS_MACHINE.daemonId, ferret)}>
            {name}
          </RouteLink>{' '}
          has {namesOf(names)} now.
        </p>
      ))}
      {more > 0 ? (
        <p className={LINE}>
          {more} more {more === 1 ? 'ferret has' : 'ferrets have'} tasks of this item.
        </p>
      ) : null}
    </div>
  );
}

function One({
  runtime,
  id,
  own,
  yes,
}: {
  readonly runtime: BoardRuntime;
  readonly id: string;
  readonly own: string;
  readonly yes: boolean;
}): ReactNode {
  const { task } = useBoardTask(runtime.store, THIS_MACHINE, id);
  return task === null ? null : <Holder key={task.id} own={own} runtime={runtime} task={task} yes={yes} />;
}

export const whoHasIt = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function WhoHasIt(props: PanelProps): ReactNode {
    const { subject, tasks, yes } = props as PanelProps & { readonly tasks?: unknown; readonly yes?: unknown };
    const ids = Array.isArray(tasks) ? tasks.filter((id): id is string => typeof id === 'string' && id !== '') : [];
    const [first] = ids;
    if (first === undefined || typeof subject !== 'string') return null;
    return ids.length === 1 ? (
      <One id={first} own={subject} runtime={runtime} yes={yes === true} />
    ) : (
      <Holders ids={ids} own={subject} runtime={runtime} />
    );
  };
