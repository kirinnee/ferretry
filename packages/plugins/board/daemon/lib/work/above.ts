/**
 * WHO ABOVE A TASK MAY ANSWER FOR IT, so that a helper's question does not go to the owner while a lead is there (docs/board.md "A lead
 * looks at its helper's work"). Asked upwards: the owner ferret of the task above first, then the one above that.
 *
 * Never a ferret that only HOLDS a task above: a helper may take its lead's task (`fy task claim`) and would answer its own question.
 * And nobody who ever held the task in question: that one looked at its own work.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { effectiveAssignee } from '../board/index.ts';

/** `unknown`: nobody can say right now. It is never taken for an end: the question waits. */
export type Reach = 'live' | 'ended' | 'unknown';

export interface AbovePorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly reach: (ferret: string) => Promise<Reach>;
}

export type Above =
  | { readonly kind: 'lead'; readonly ferret: string }
  | { readonly kind: 'wait' }
  /** Nobody is left; `ended`: the leads there were, nearest first. */
  | { readonly kind: 'nobody'; readonly ended: readonly string[] };

const MAX_HEIGHT = 64;

/** The tasks above, nearest first; the last one is the top. */
export const tasksAbove = async (task: Task, get: AbovePorts['get']): Promise<readonly Task[]> => {
  const above: Task[] = [];
  for (let at = task.parent; at !== null && above.length < MAX_HEIGHT; ) {
    const parent = await get(at.id);
    if (parent === undefined || above.some(each => each.id === parent.id)) break;
    above.push(parent);
    at = parent.parent;
  }
  return above;
};

/**
 * Every ferret that held the task. Whoever it was made for stands only in `from` of its first hand-over. And while nobody had it, it was
 * its owner's: a commit or a pull request linked before the first hand-over is that owner's work. At work with nobody on it is no sign of
 * one: such a task stands in Ready and was not started.
 */
const hands = (task: Task): ReadonlySet<string> => {
  const handed = task.history.flatMap(event => (event.type === 'assigned' ? [event] : []));
  const [first] = handed;
  const begun =
    first?.from === null &&
    task.history
      .slice(0, task.history.indexOf(first))
      .some(event => event.type === 'linked' && (event.field === 'commit' || event.field === 'pr'));
  const maker = handed.find(event => event.adopted !== undefined)?.adopted?.from ?? task.owner;
  return new Set([
    effectiveAssignee(task),
    ...(begun ? [maker] : []),
    ...handed.flatMap(event => [event.from, event.to]).filter(ferret => ferret !== null),
  ]);
};

/** The ferrets that may answer for `task`, nearest first, each once. */
export const leadsAbove = (task: Task, above: readonly Task[]): readonly string[] => {
  const own = hands(task);
  return [...new Set(above.map(each => each.owner))].filter(ferret => !own.has(ferret));
};

/** The first lead that is there. One nobody can say about holds the question back: a later one is not asked in its place. */
export const firstAbove = async (leads: readonly string[], reach: AbovePorts['reach']): Promise<Above> => {
  for (const ferret of leads) {
    const now = await reach(ferret);
    if (now === 'live') return { kind: 'lead', ferret };
    if (now === 'unknown') return { kind: 'wait' };
  }
  return { kind: 'nobody', ended: leads };
};
