/**
 * STACKED WORK (Work wiring E23; owner decision 17 Dec: "each task merges into the branch its spec names under Repos; a
 * stack merges bottom up"). Pure: the caller hands over the tasks and what it read of their specs.
 *
 * A task is STACKED on another when a repo line of its spec (`<repo> into <branch>`, `contract/work/repos.ts`) names the
 * branch the OTHER open task of the project works on: its recorded work branch (`links.branch`) or the head of its open PR in
 * that repo (`headRefName`, which the watcher keeps: the normal flow links a PR and never a branch). The stack is a stored block,
 * not a second rule: a `stack-after` dependency on the lower task, freed by the event `merged` (the lower task's PR merging).
 * That one row is everything else the board already does with a wait:
 *
 * - `blockedBy` shows it, and `undepend` waives it (the lead's way out);
 * - the merge gate lists it as a wait of the stacked task's PR, so a stack merges bottom up with no gate rule of its own;
 * - a lower task that is dropped, superseded or failed makes it DANGLING (E4), never silently open;
 * - the sweep tells the stacked task's lead to retarget the PR once the lower one merges.
 *
 * WHY the spec owns the row: the lead edits the base in the spec, and a second place to say it would disagree. A row the keeper
 * wrote carries {@link STACK_NOTE} in its note; a `stack-after` block a person wrote by hand has no such mark and is never
 * touched here. The note is a MARKER only: where the PR goes is decided when it is told ({@link retargetBase}), because the lower
 * task's base moves as the stack merges (the top task of a three-task stack goes to what the middle one was retargeted to, not to
 * what the middle one named when this row was written).
 *
 * ONE PREDICATE decides "is this task stacked": {@link stackedOn}, and only the KEEPER calls it (add, remove). The merge gate does not: `BoardService.mergeGate`
 * runs `StackKeeper.reconcile` for the PR's merge unit first and then reads STORED rows only, so every wait the gate holds is a row `blockedBy`
 * shows and `undepend` waives. What the keeper refuses (a loop, a task that is not make work, a wait a person's own wait stands on) stores
 * nothing and so holds nothing; a row that is missing (the sweep has not run, a wait was just freed by hand) is written before the gate answers.
 *
 * ONE wait per (task, target) is the board's rule (the schema, the `card_links` key and `depend` all say it), so the row cannot sit
 * BESIDE another wait on the same target. A claim-time wait (`factsOf(task).claimWaits`: the daemon's placeholder for the live clash
 * order) is REPLACED by it (merged is the stronger event, and the gate derives the clash order live anyway); a wait a person wrote is
 * left alone and reported ({@link StackChange.shadowed}) until it is freed.
 */
import {
  currentPrs,
  endedUnbuilt,
  factsOf,
  formatTaskRef,
  kindOfUntil,
  parseRepos,
  type BoardDependency,
  type RepoLine,
  type Task,
  type TaskRef,
} from '../../../contract/index.ts';
import { type BoardIndex, dependencyStatus, type LaneSets } from '../board/graph.ts';
import { SHARED_BRANCHES } from '../github/plan.ts';

/** The block kind of a stacked task's wait on the task below it. */
export const STACK_KIND = 'stack-after';
/** The event that frees it: the lower task's PR merged. */
export const STACK_EVENT = 'merged';
/** What the note of a row the keeper wrote starts with. */
const STACK_NOTE = 'stack:';
/** How a lead is told a PR goes to the project's own branch, which no spec or PR names. */
export const INTEGRATION_BRANCH = 'the integration branch';

/** One task the spec's repos say this one is stacked on. */
interface StackTarget {
  readonly on: TaskRef;
  readonly repo: string;
  /** The branch the spec names: the lower task's work branch. */
  readonly branch: string;
}

export type StackRead =
  | {
      readonly ok: true;
      /** The OPEN lower tasks the spec's base branches name: what the task is stacked on now. */
      readonly targets: readonly StackTarget[];
      /** Every task (open, merged or ended) whose work is on a branch the spec names: a row waiting on one of them is still the spec's. */
      readonly named: ReadonlySet<string>;
    }
  | { readonly ok: false; readonly problem: string };

/** Whether a task can still hold up a merge: not dropped, not ended unbuilt, not finished, and its change not merged yet. */
const isOpenBelow = (task: Task): boolean =>
  task.dropped === null && !endedUnbuilt(task) && task.work?.stage !== 'done' && !hasMerged(task);

const ref = (task: Pick<Task, 'id'>): string => `&${task.id}`;

const sameRepo = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

const onBranch = (task: Task, repo: string, branch: string, openOnly: boolean): boolean =>
  task.links.branch === branch ||
  currentPrs(task).some(
    pr => (!openOnly || pr.state === 'open') && pr.headRefName === branch && sameRepo(pr.repo, repo),
  );

/** Whether the task's work is on this branch of this repo: its recorded work branch, or the head of one of its OPEN PRs there. */
export const worksOn = (task: Task, repo: string, branch: string): boolean => onBranch(task, repo, branch, true);

/**
 * Whether the task's change merged: the stack wait on it is spent, and the sweep's retarget note frees it. Only a PR of the spec that
 * stands counts: a revised task is unfinished until its own PR merges, whatever the version it replaced shipped.
 */
const hasMerged = (task: Task): boolean => currentPrs(task).some(pr => pr.state === 'merged');

const parentOf = (task: Task, index: BoardIndex): Task | undefined =>
  task.parent === null || task.parent === undefined ? undefined : index.get(task.parent);

/** The tasks above this one in the tree. A loop in the tree ends the walk. */
const ancestorsOf = (task: Task, index: BoardIndex): ReadonlySet<string> => {
  const found = new Set<string>([task.id]);
  for (let above = parentOf(task, index); above !== undefined && !found.has(above.id); above = parentOf(above, index))
    found.add(above.id);
  return found;
};

/**
 * THE one predicate: the open tasks of this task's project whose work the base branches of ITS OWN spec's repo lines name (the lower
 * task `worksOn` that branch: its recorded work branch or the head of its open PR in that repo). A branch two open tasks hold is
 * no base to stack on (which one?): it is refused with a sentence naming both, never picked. Never a base: a shared branch
 * (`main`, `develop`: the integration branch, which every task merges into), and a task above this one in the tree (the
 * epic-branch pattern: a child merging into its parent's branch is not stacked on the parent, whose own PR merges last).
 * A task with no spec text names nothing; a `Repos` section that cannot be read is refused with its sentence.
 */
export const stackedOn = (task: Task, index: BoardIndex): StackRead => {
  const markdown = task.work?.spec?.markdown;
  const read = markdown === undefined ? undefined : parseRepos(markdown);
  if (read !== undefined && !read.ok) return { ok: false, problem: `${formatTaskRef(task)}: ${read.problem}` };
  const targets: StackTarget[] = [];
  const named = new Set<string>();
  const above = ancestorsOf(task, index);
  for (const { repo, base } of read?.repos ?? []) {
    if (base === null || SHARED_BRANCHES.has(base)) continue;
    const others = index.cards.filter(other => !above.has(other.id) && other.projectId === task.projectId);
    for (const other of others) if (onBranch(other, repo, base, false)) named.add(other.id);
    const holders = others.filter(other => isOpenBelow(other) && worksOn(other, repo, base));
    const [only, second] = holders;
    if (only === undefined) continue;
    if (second !== undefined)
      return {
        ok: false,
        problem: `${ref(task)} says ${repo} merges into ${base}, but ${holders.map(ref).join(' and ')} both work on that branch: name the base of one of them`,
      };
    if (!targets.some(target => target.on.id === only.id)) targets.push({ on: { id: only.id }, repo, branch: base });
  }
  return { ok: true, targets, named };
};

/** The note of a row the keeper writes: a marker only (where the PR goes is decided when the lead is told). */
export const STACK_ROW_NOTE = `${STACK_NOTE} the spec names the branch of the task below`;

/** Whether a dependency is a row the keeper wrote (a `stack-after` wait carrying its marker), whatever became of it since. */
export const isStackRow = (dependency: Pick<BoardDependency, 'until' | 'note'>): boolean =>
  kindOfUntil(dependency.until) === STACK_KIND && dependency.note?.startsWith(STACK_NOTE) === true;

/**
 * Where a stacked task's PR goes once the lower task merged: the base the lower task's own PR REALLY had (`baseRefName`: GitHub's
 * word, after every retarget), a merged PR before an open one and the repo's before any other; else the base its CURRENT spec
 * names for that repo; else the integration branch. Read when the lead is told, never kept in a row.
 */
export const retargetBase = (
  lower: Pick<Task, 'links' | 'work'>,
  repo: string | null,
  specBase: string | null,
): string => {
  const prs = currentPrs(lower).filter(pr => repo === null || sameRepo(pr.repo, repo));
  const real = (state: string): string | undefined =>
    prs.find(pr => pr.state === state && pr.baseRefName !== undefined)?.baseRefName;
  return real('merged') ?? real('open') ?? specBase ?? INTEGRATION_BRANCH;
};

/** The rows of a task the keeper wrote and nobody freed or overrode: the stack the task stands in now. */
export const ownedStackRows = (task: Task): readonly BoardDependency[] =>
  task.dependsOn.filter(
    dependency => isStackRow(dependency) && dependency.freedAt === undefined && dependency.override === undefined,
  );

/** A stack target whose row could not be written because the task already waits on it for another reason. */
interface ShadowedTarget {
  readonly target: StackTarget;
  /** The kind of the wait that stands there. */
  readonly kind: string;
}

/** What to write so the task's rows say what its spec says. */
export interface StackChange {
  readonly add: readonly StackTarget[];
  readonly remove: readonly TaskRef[];
  /** Waits a person wrote on a target whose freeing event already happened (a `build-after` after `built`): freed first, so the row can replace them. */
  readonly spent: readonly { readonly on: TaskRef; readonly kind: string }[];
  /** Targets a person's own wait stands on (a build-after, a release-after, a conflict): the row cannot be written beside it, so it is reported. */
  readonly shadowed: readonly ShadowedTarget[];
}

/** Lane sets the board's dependency reads need only for a task with no Work facts; every task a stack names is Work. */
const NO_LANES: LaneSets = new Map();

/**
 * The rows to add and take out, from {@link stackedOn}'s answer. A target is added unless its lead waived it on purpose
 * (`undepend` leaves `released` in the task's facts, and a waiver is never undone by an edit) or the task already holds a stack
 * wait on it. The daemon's claim-time wait on the target does not stop it: the row replaces that wait. A wait a person wrote that
 * is still holding is theirs: it stays, and the target is reported as shadowed (the row is written as soon as that wait is freed, and the gate reconciles before it answers). One whose
 * event already happened (`build-after` once `built`) is spent: it is freed and the row takes its place. A row goes only when
 * the spec no longer names a branch its lower task works on: a lower task that merged is the retarget note's, and its freed
 * row stays as history.
 */
export const stackChange = (
  task: Task,
  found: Extract<StackRead, { readonly ok: true }>,
  index: BoardIndex,
  waived: readonly TaskRef[],
): StackChange => {
  const open = new Map(
    task.dependsOn.filter(dependency => dependency.freedAt === undefined).map(each => [each.task.id, each] as const),
  );
  const claimTime = new Set(factsOf(task).claimWaits.map(wait => wait.id));
  const add: StackTarget[] = [];
  const spent: { on: TaskRef; kind: string }[] = [];
  const shadowed: ShadowedTarget[] = [];
  for (const target of found.targets) {
    if (waived.some(released => released.id === target.on.id)) continue;
    const standing = open.get(target.on.id);
    if (standing === undefined || claimTime.has(target.on.id)) add.push(target);
    else if (kindOfUntil(standing.until) === STACK_KIND) continue;
    else if (dependencyStatus(standing, index, NO_LANES) === 'freed') {
      spent.push({ on: target.on, kind: kindOfUntil(standing.until) });
      add.push(target);
    } else shadowed.push({ target, kind: kindOfUntil(standing.until) });
  }
  const remove = ownedStackRows(task)
    .filter(row => {
      const lower = index.get(row.task);
      // A lower task the board cannot read says nothing, and one that merged is the retarget note's: the row stays.
      return lower !== undefined && !hasMerged(lower) && !found.named.has(lower.id);
    })
    .map(row => row.task);
  return { add, remove, spent, shadowed };
};

/** A stacked task's wait on the task below, with where its PR goes once that one merged. */
export interface StackedOn {
  readonly task: TaskRef;
  readonly retarget: string;
}

/**
 * The lines of a ferret's brief that say where its change merges (the spec's `Repos`, one line per repo) and, for a stacked task,
 * what must merge first and where the PR goes after. Empty when the spec names no repo and the task waits on no stack.
 */
export const mergeTargetBrief = (repos: readonly RepoLine[], stacked: readonly StackedOn[]): readonly string[] => {
  if (repos.length === 0 && stacked.length === 0) return [];
  return [
    '',
    'Where it merges (from the spec):',
    ...repos.map(({ repo, base }) =>
      base === null
        ? `- ${repo}: the integration branch`
        : `- ${repo}: open your PR against ${base}, not the integration branch`,
    ),
    ...stacked.map(
      ({ task, retarget }) => `- ${formatTaskRef(task)} merges first; when it has, retarget your PR onto ${retarget}.`,
    ),
  ];
};
