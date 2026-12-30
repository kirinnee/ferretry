/**
 * NOBODY ELSE HAS LOOKED: what the story says of a `make` task that is not `quick` and that its lead moves `work → built` before a round PASSED for
 * the spec version that stands (the mark `passed()` writes). It holds no move back. The rounds' own pass, a quick task, the owner and the daemon's own
 * moves are not asked: each is its own caller of `stagedWork` and hands it no standing. A task that already stands at built is not asked again.
 *
 * Pure: the standing is read by the caller (one read of the mark file) and handed in. `unreadable` is never taken for a pass.
 */
import { type CardStage, type Task, type TaskId, tinyAndClear } from '../../../contract/index.ts';
import { needsRounds } from './needs-rounds.ts';

/** Why no review can run for a task on this machine: only one runtime, a folder with no git, a part of a split plan that is empty, or no plan to review against (the owner let it begin without one). */
export type NoRoundsWhy = 'no-plan' | 'one-runtime' | 'no-git' | 'empty-part';

/** The ONE question the board asks of whoever knows the runtimes and the folder: why can no review run for this task? `undefined` = nothing known against it (never guessed: rounds are possible). */
export type WhyNoRounds = (task: TaskId) => Promise<NoRoundsWhy | undefined>;

/** `unseen`: it is one of the four and no loop looks at it, so only the owner ends it (`unseen.ts`). */
type AskedWhy = NoRoundsWhy | 'unseen';

export const NO_ROUNDS_REASON: Readonly<Record<NoRoundsWhy, string>> = {
  'no-plan': 'it has no plan with the owner’s yes, so there is nothing to review it against',
  'one-runtime': 'only one runtime is set up, and a reviewer may not be the builder’s',
  'no-git': 'the folder has no git',
  'empty-part': 'its own part of the plan is empty',
};

/** What the mark file says of one task. */
export type ReviewStanding =
  | { readonly kind: 'passed'; readonly specVersion: number; readonly at?: string }
  /** No pass. `noRounds` is set only when it is KNOWN that no review can run here (never guessed: unknown means rounds are possible). */
  | { readonly kind: 'none'; readonly noRounds?: AskedWhy }
  /** The task's plan is built by the merge of its pull requests (`Built check: merged green`): rounds do not read such a plan. `merged` = a pull request is merged and none is open (`mergedAll`). `noLoop` = it was also decided that no loop builds it, so the pages say nothing of a review. */
  | { readonly kind: 'merge-built'; readonly merged: boolean; readonly noLoop?: true }
  /** Loops is switched off: there are no rounds to wait for, so nothing is held back (today's way). */
  | { readonly kind: 'off' }
  /** It was decided at triage that no loop builds this task (`loops.json`: the ferret's word, or the owner's): nothing is held back and nothing is said. */
  | { readonly kind: 'no-loop' }
  | { readonly kind: 'unreadable' };

/** The command that puts a make task on rounds: the text the loops plugin shows (`SHOWN_COMMANDS.roundStart`), with the task filled in. */
export const roundStartLine = (id: string): string =>
  `fy round start ${id} --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`;

const isUnseen = (standing: ReviewStanding): boolean => standing.kind === 'none' && standing.noRounds === 'unseen';

/** Whether this task is one a ferret must not build alone: a make task at work that rounds build (`needsRounds`: every make task but a quick one). */
const heldAtWork = (task: Task): boolean => task.work.stage === 'work' && needsRounds(task);

/** Whether the standing is a pass for the spec version that stands. */
const passedFor = (task: Task, standing: ReviewStanding): boolean =>
  standing.kind === 'passed' && task.work.spec !== undefined && standing.specVersion === task.work.spec.version;

/** Whether `task` goes to `to` without the look, or the merge, that is asked for it: its lead moves it all the same, and the story says so. */
export const isUnreviewed = (task: Task, to: CardStage, standing: ReviewStanding): boolean => {
  // Every kind and every way to the end: an act (a deletion, going live) is never built, it is done.
  if (isUnseen(standing)) return task.work.stage === 'work' && (to === 'built' || to === 'done');
  if (to !== 'built' || !heldAtWork(task) || standing.kind === 'off' || standing.kind === 'no-loop') return false;
  if (standing.kind === 'merge-built') return !standing.merged;
  if (standing.kind === 'none' && standing.noRounds !== undefined) return !tinyAndClear(task.work.triage);
  return !passedFor(task, standing);
};
