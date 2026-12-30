/**
 * NOBODY ELSE HAS LOOKED: the rule that a task is not built on a ferret's word alone. A `make` task that is not `quick` goes
 * `work → built` by a FERRET's move only when a round PASSED for the spec version that stands (the mark `passed()` writes). The
 * rounds' own pass, a merged green pull request, a quick task, the owner and the daemon's own moves are not asked: each of them is
 * its own caller of `stagedWork` and hands it no standing. A task that already stands at built keeps today's way (no hang).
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
export type AskedWhy = NoRoundsWhy | 'unseen';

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

/** The one next step, in words a lead may act on before it reads anything else. */
export const nobodyLookedWords = (id: string): string =>
  `nobody else has looked at &${id} yet: start its rounds, they move it to built when they pass (${roundStartLine(id)}). If your change is already committed, take back your own commits of this task first (git revert, by name; never a reset, push nothing unsaid; if a revert clashes, leave everything as it is and say so): the rounds build it from the plan`;

/** A plan that the merge builds: no rounds read it, so the one next step is the merge, and no commit is taken back. */
const mergeBuildsWords = (id: string): string =>
  `&${id}'s plan is built by the merge: wait for its pull request to be merged green`;

/** The refusal of a HELPER's move when it is KNOWN that no review can run. A lead's own move is never refused (`stage-correction.ts`). */
const noRoundsWords = (id: string, why: NoRoundsWhy): string =>
  `nobody else has looked at &${id} yet and no review can run here: ${NO_ROUNDS_REASON[why]}. Tell your lead what you built and how you checked it: a lead moves it`;

/** One of the four, and nobody else has looked: no word of a loop here, there is none. */
const unseenWords = (id: string): string =>
  `nobody else has looked at &${id} yet, so a helper does not finish it. Tell your lead what you did and how you checked it: a lead moves it`;
const isUnseen = (standing: ReviewStanding): boolean => standing.kind === 'none' && standing.noRounds === 'unseen';

/** Whether this task is one a ferret must not build alone: a make task at work that rounds build (`needsRounds`: every make task but a quick one). */
const heldAtWork = (task: Task): boolean => task.work.stage === 'work' && needsRounds(task);

/** Whether the standing is a pass for the spec version that stands. */
const passedFor = (task: Task, standing: ReviewStanding): boolean =>
  standing.kind === 'passed' && task.work.spec !== undefined && standing.specVersion === task.work.spec.version;

/** The sentence that refuses a ferret's move of `task` to `to`, or `null` when the move is not held back by this rule. */
export const reviewRefusal = (task: Task, to: CardStage, standing: ReviewStanding): string | null => {
  // Every kind and every way to the end: an act (a deletion, going live) is never built, it is done.
  if (isUnseen(standing))
    return task.work.stage === 'work' && (to === 'built' || to === 'done') ? unseenWords(task.id) : null;
  if (to !== 'built' || !heldAtWork(task) || standing.kind === 'off' || standing.kind === 'no-loop') return null;
  if (standing.kind === 'merge-built') return standing.merged ? null : mergeBuildsWords(task.id);
  if (standing.kind === 'unreadable')
    return `whether &${task.id} was reviewed cannot be read: the board's file state/board/reviews.json is unreadable, so ask the owner to look at it`;
  if (standing.kind === 'none' && standing.noRounds !== undefined && standing.noRounds !== 'unseen')
    return tinyAndClear(task.work.triage) ? null : noRoundsWords(task.id, standing.noRounds);
  return passedFor(task, standing) ? null : nobodyLookedWords(task.id);
};

/**
 * A tiny, clear task where no review can run has no loop to wait for, but a done moves only a QUICK task: this one stays at work until
 * its ferret moves it. The done says that, so the job never stands still unsaid.
 */
const needsNoReviewWords = (id: string): string =>
  `no review can run here and it needs none: finish it with \`fy task stage ${id} built --reason "<what you checked>"\`. If the owner asked for a loop, tell the owner why none could run: "You asked for a loop. None could run: <why>."`;

/** What a done said by a ferret leaves unsaid on `task` at work (it moves nothing), or `null` when the rule does not apply. */
export const unreviewedDoneWords = (task: Task, standing: ReviewStanding): string | null => {
  if (isUnseen(standing)) return task.work.stage === 'work' ? unseenWords(task.id) : null;
  if (!heldAtWork(task) || standing.kind === 'off' || standing.kind === 'no-loop') return null;
  if (standing.kind === 'merge-built') return standing.merged ? null : mergeBuildsWords(task.id);
  if (standing.kind === 'unreadable')
    return `whether &${task.id} was reviewed cannot be read: the board's file state/board/reviews.json is unreadable, so ask the owner to look at it`;
  if (standing.kind === 'none' && standing.noRounds !== undefined && standing.noRounds !== 'unseen')
    return tinyAndClear(task.work.triage) ? needsNoReviewWords(task.id) : noRoundsWords(task.id, standing.noRounds);
  return passedFor(task, standing) ? null : nobodyLookedWords(task.id);
};

/** The same for a lead, whom nothing holds: what is missing, and the command that moves it all the same. */
export const leadDoneWords = (task: Task, standing: ReviewStanding): string | null =>
  unreviewedDoneWords(task, standing) === null
    ? null
    : `${standing.kind === 'merge-built' ? `&${task.id} is not merged yet` : `nobody else has looked at &${task.id} yet`}. You decide: ${standing.kind === 'merge-built' ? 'wait for the merge' : 'have somebody look first'}, or move it now with \`fy task stage ${task.id} ${task.work.kind === 'make' ? 'built' : 'done'} --reason "<what you checked>"\``;

/** The kind of answer a standing gives, with the reason when one is known: the same done is told again when the answer is another. */
export const standingKey = (standing: ReviewStanding): string =>
  standing.kind === 'none' && standing.noRounds !== undefined ? `none-${standing.noRounds}` : standing.kind;
