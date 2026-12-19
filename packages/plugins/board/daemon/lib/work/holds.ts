/**
 * WHAT HOLDS A WORK TASK BACK, READ FROM RECORDED FACTS (Work wiring E2). A hold is never a stored dependency edge: an edge is
 * something a person can delete (`undepend`) and something the build rule can free (a `make` blocker is "shipped" once it is
 * built, not once it is done). The three holds a triage or a discovery makes are read from what was STORED when they were
 * made, so none of them can be released by editing the edges:
 *
 * - **mitigation**: a task its triage made (the ids are stored on the PARENT's block) whose `work.origin` is `mitigation of <this task>`. The task leaves triage only when it is done.
 * - **scoping**: a task its triage made whose `work.origin` is `scoping of <this task>`. The task reaches spec only when it is done.
 * - **fan-out**: the task ids stored in the discovery's `fanned-out` outcome. Discovery ends (clear or inconclusive) only
 *   when every one of them is done.
 *
 * A child that ended without being done (dropped, failed, superseded) no longer holds anything: its work will never finish,
 * and the task it held must not wait for ever.
 */
import {
  endedUnbuilt,
  isTerminalStage,
  kindOfUntil,
  type Task,
  type TaskId,
  type TaskRef,
} from '../../../contract/index.ts';
import type { BoardIndex } from '../board/graph.ts';
import { freedEventOf } from './open.ts';
import type { SchedulerBlock } from './types.ts';

/** The tasks still holding a task back, by what holds them. Each list is empty when nothing of that kind is unfinished. */
export interface Holds {
  readonly mitigation: readonly TaskRef[];
  readonly scoping: readonly TaskRef[];
  readonly fanned: readonly TaskRef[];
}

const NO_REFS: readonly TaskRef[] = [];

export const NO_HOLDS: Holds = { mitigation: [], scoping: [], fanned: [] };

/**
 * Whether a child no longer holds its parent: it is done, or it ended without being done. A Work child is done at stage
 * `done` (a `make` child at `built` is NOT done); a child with no Work block is done where the board's ordinary rule says
 * (`closed`: the caller's answer from the lane it sits in).
 */
export const childFinished = (child: Task, closedByLane: boolean): boolean =>
  child.dropped !== null ||
  endedUnbuilt(child) ||
  (child.work === undefined ? closedByLane : child.work.stage === 'done');

/**
 * The holds on `task`, from the tasks its triage made (their ids are stored on its own block and read whatever their parent
 * now is; only those whose recorded origin names it hold it) and from the tasks its discovery fanned out into. `closed` says, for a child with no Work block, whether its lane is a closed one.
 */
export const holdsOf = (
  task: Pick<Task, 'id'>,
  children: readonly Task[],
  fannedOut: readonly TaskId[],
  fanned: readonly Task[],
  closed: (child: Task) => boolean,
): Holds => {
  const unfinished = (candidates: readonly Task[]): readonly TaskRef[] =>
    candidates.filter(child => !childFinished(child, closed(child))).map(child => ({ id: child.id }));
  const made = (purpose: 'mitigation' | 'scoping') =>
    children.filter(child => child.work?.origin?.kind === purpose && child.work.origin.of === task.id);
  const known = new Set(fanned.map(child => child.id));
  return {
    mitigation: unfinished(made('mitigation')),
    scoping: unfinished(made('scoping')),
    // A task the discovery names that cannot be read still holds it: nothing says it finished.
    fanned: [...unfinished(fanned), ...fannedOut.filter(id => !known.has(id)).map(id => ({ id }))],
  };
};

/**
 * The tasks recorded holds keep `task` waiting on, for the one cycle rule: an unfinished hold, and a hold on a child whose
 * lane is closed (closing is reversible, so the edge still counts: "an edge freed by a derived event still counts, because
 * that event can un-happen"). A child that was dropped or ended unbuilt, or a Work child at `done`, holds nothing. The
 * hold leaves this list only when the parent replaces the outcome: deleting, freeing or overriding the visible wait does not release it.
 * A HOLDER at a terminal stage (done, superseded, dropped) holds nothing: a finished task waits on nothing, so its recorded
 * outcome adds no edge (it would turn a wait another task NEEDS into an "already waits" note in the clash queue).
 */
export const recordedHolds = (task: Task, index: BoardIndex): readonly TaskRef[] => {
  // A task with no Work block records no hold (most of a board, read once per card by every settle); a finished one holds none.
  if (task.work === undefined || isTerminalStage(task.work.stage)) return NO_REFS;
  const resolve = (ids: readonly TaskId[]): readonly Task[] => ids.flatMap(id => index.get({ id }) ?? []);
  const outcome = task.work?.discovery?.outcome;
  const fannedOut = outcome?.outcome === 'fanned-out' ? outcome.children : [];
  const holds = holdsOf(task, resolve(task.work?.made ?? []), fannedOut, resolve(fannedOut), () => false);
  return [...holds.mitigation, ...holds.scoping, ...holds.fanned];
};

/**
 * The tasks whose recorded fan-out names `child`. Reopening a dropped child brings that hold back. Only a legacy child (no Work
 * block) can be reopened by lane, so the holds a triage records on its own children (mitigation, scoping) never come back this way.
 */
export const holdersOf = (child: Task, index: BoardIndex): readonly Task[] =>
  index.cards.filter(task => {
    const outcome = task.work?.discovery?.outcome;
    return task.id !== child.id && outcome?.outcome === 'fanned-out' && outcome.children.includes(child.id);
  });

/**
 * The effective edges for EVERY write that can add or revive an edge (`depend`, fan-out, the clash queue, `reopen`): live
 * dependency rows plus the recorded Work holds. Deleting, freeing or overriding a visible wait does not release its recorded hold.
 * Only dependency rows explicitly freed or overridden disappear; a derived event may be undone, so its dependency still
 * participates in cycle refusal.
 */
export const effectiveBlocks = (task: Task, index: BoardIndex): readonly SchedulerBlock[] => [
  ...task.dependsOn
    .filter(
      dependency =>
        index.isLocal(dependency.task) && dependency.freedAt === undefined && dependency.override === undefined,
    )
    .map(dependency => ({
      kind: kindOfUntil(dependency.until),
      on: dependency.task.id,
      freedBy: freedEventOf(dependency.until, dependency.freedBy),
      open: true,
    })),
  ...recordedHolds(task, index).map(held => ({
    kind: 'done-after',
    on: held.id,
    freedBy: 'done',
    open: true,
  })),
];
