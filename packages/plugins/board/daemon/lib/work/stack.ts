/**
 * STACKED WORK (Work wiring E23; owner decision 17 Dec: "each task merges into the branch its spec names under Repos; a
 * stack merges bottom up"). Pure: the caller hands over the tasks and what it read of their specs.
 *
 * A task is STACKED on another when a repo line of its spec (`<repo> into <branch>`, `contract/work/repos.ts`) names the
 * branch the OTHER open task of the project has recorded as its work branch (`links.branch`). The stack is a stored block, not a
 * second rule: a `stack-after` dependency on the lower task, freed by the event `merged` (the lower task's PR merging). That one
 * row is everything else the board already does with a wait:
 *
 * - `blockedBy` shows it, and `undepend` waives it (the lead's way out);
 * - the merge gate lists it as a wait of the stacked task's PR, so a stack merges bottom up with no gate rule of its own;
 * - a lower task that is dropped, superseded or failed makes it DANGLING (E4), never silently open;
 * - the sweep tells the stacked task's lead to retarget the PR once the lower one merges.
 *
 * WHY the spec owns the row: the lead edits the base in the spec, and a second place to say it would disagree. A row the keeper
 * wrote carries {@link STACK_NOTE} in its note; a `stack-after` block a person wrote by hand has no such mark and is never
 * touched here.
 */
import {
  endedUnbuilt,
  formatTaskRef,
  kindOfUntil,
  type BoardDependency,
  type RepoLine,
  type Task,
  type TaskRef,
} from '../../../contract/index.ts';
import type { BoardIndex } from '../board/graph.ts';

/** The block kind of a stacked task's wait on the task below it. */
export const STACK_KIND = 'stack-after';
/** The event that frees it: the lower task's PR merged. */
export const STACK_EVENT = 'merged';
/** What the note of a row the keeper wrote starts with. */
const STACK_NOTE = 'stack:';

/** One task the spec's repos say this one is stacked on. */
export interface StackTarget {
  readonly on: TaskRef;
  readonly repo: string;
  /** The branch the spec names: the lower task's work branch. */
  readonly branch: string;
}

export type StackRead =
  | { readonly ok: true; readonly targets: readonly StackTarget[] }
  | { readonly ok: false; readonly problem: string };

/** Whether a task can still hold up a merge: not dropped, not ended unbuilt, not finished, and its change not merged yet. */
const isOpenBelow = (task: Task): boolean =>
  task.dropped === null &&
  !endedUnbuilt(task) &&
  task.work?.stage !== 'done' &&
  !task.links.prs.some(pr => pr.state === 'merged');

const ref = (task: Pick<Task, 'id'>): string => `&${task.id}`;

/**
 * The open tasks of this task's project whose recorded work branch a repo line names as its base. A branch two open tasks hold is
 * no base to stack on (which one?): it is refused with a sentence naming both, never picked.
 */
export const stackTargets = (task: Task, repos: readonly RepoLine[], index: BoardIndex): StackRead => {
  const targets: StackTarget[] = [];
  for (const { repo, base } of repos) {
    if (base === null) continue;
    const holders = index.cards.filter(
      other =>
        other.id !== task.id && other.projectId === task.projectId && other.links.branch === base && isOpenBelow(other),
    );
    const [only, second] = holders;
    if (only === undefined) continue;
    if (second !== undefined)
      return {
        ok: false,
        problem: `${ref(task)} says ${repo} merges into ${base}, but ${holders.map(ref).join(' and ')} both work on that branch: name the base of one of them`,
      };
    if (!targets.some(target => target.on.id === only.id)) targets.push({ on: { id: only.id }, repo, branch: base });
  }
  return { ok: true, targets };
};

/** The note of a row the keeper writes: where the PR goes once the task below merged (that task's own base). */
export const stackNote = (lowerBase: string | null): string =>
  `${STACK_NOTE} retarget onto ${lowerBase ?? 'the integration branch'}`;

const RETARGET = /retarget onto (.+)$/;

/** Where a stacked task's PR goes once the task below merged, read back from the row's note; `null` for a row that is not the keeper's. */
export const retargetBaseOf = (dependency: Pick<BoardDependency, 'until' | 'note'>): string | null => {
  if (kindOfUntil(dependency.until) !== STACK_KIND || dependency.note?.startsWith(STACK_NOTE) !== true) return null;
  return RETARGET.exec(dependency.note)?.[1] ?? null;
};

/** The rows of a task the keeper wrote and nobody freed or overrode: the stack the task stands in now. */
export const ownedStackRows = (task: Task): readonly BoardDependency[] =>
  task.dependsOn.filter(
    dependency =>
      kindOfUntil(dependency.until) === STACK_KIND &&
      dependency.note?.startsWith(STACK_NOTE) === true &&
      dependency.freedAt === undefined &&
      dependency.override === undefined,
  );

/** What to write so the task's rows say what its spec says. */
export interface StackChange {
  readonly add: readonly StackTarget[];
  readonly remove: readonly TaskRef[];
}

/**
 * The rows to add and take out. A target is added unless the task already waits on it (any kind: one block per task and target) or its
 * lead waived it on purpose (`undepend` leaves `released` in the task's facts, and a waiver is never undone by an edit). A row goes
 * only when the spec no longer names the branch of the task it waits on: a lower task that merged is no target any more, and its
 * freed row stays as history.
 */
export const stackChange = (
  task: Task,
  targets: readonly StackTarget[],
  repos: readonly RepoLine[],
  index: BoardIndex,
  waived: readonly TaskRef[],
): StackChange => {
  const named = new Set(repos.flatMap(({ base }) => (base === null ? [] : [base])));
  const waits = new Set(
    task.dependsOn.filter(dependency => dependency.freedAt === undefined).map(each => each.task.id),
  );
  const add = targets.filter(
    target => !waits.has(target.on.id) && !waived.some(released => released.id === target.on.id),
  );
  const remove = ownedStackRows(task)
    .filter(row => {
      const lower = index.get(row.task);
      // A lower task the board cannot read, or one that records no branch, says nothing: the row stays.
      return lower !== undefined && lower.links.branch !== null && !named.has(lower.links.branch);
    })
    .map(row => row.task);
  return { add, remove };
};

/**
 * The lines of a ferret's brief that say where its change merges (the spec's `Repos`, one line per repo) and, for a stacked task,
 * what must merge first and where the PR goes after. Empty when the spec names no repo and the task waits on no stack.
 */
export const mergeTargetBrief = (
  repos: readonly RepoLine[],
  dependsOn: readonly Pick<BoardDependency, 'task' | 'until' | 'note' | 'freedAt' | 'override'>[],
): readonly string[] => {
  const stacked = dependsOn.flatMap(dependency => {
    const retarget = retargetBaseOf(dependency);
    return retarget === null || dependency.freedAt !== undefined || dependency.override !== undefined
      ? []
      : [`${formatTaskRef(dependency.task)} merges first; when it has, retarget your PR onto ${retarget}.`];
  });
  if (repos.length === 0 && stacked.length === 0) return [];
  return [
    '',
    'Where it merges (from the spec):',
    ...repos.map(({ repo, base }) =>
      base === null
        ? `- ${repo}: the integration branch`
        : `- ${repo}: open your PR against ${base}, not the integration branch`,
    ),
    ...stacked.map(line => `- ${line}`),
  ];
};
