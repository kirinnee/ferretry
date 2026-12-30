/**
 * WHAT THE WATCHER LOOKS AT, and how often: pure decisions over the stored tasks.
 *
 * - **Only tasks that can still change** are touched: not dropped, not closed. Of their PRs, only those
 *   GitHub can still change are polled — never polled yet, open, or merged with no release found.
 * - **Auto-link** looks only at tasks still in a backlog, active or review lane: a task already shipped
 *   has its PR.
 * - **Cadence** is per repository: about once a minute while it has an open PR, every ten minutes when
 *   nothing is open, each delay jittered so a fleet of repositories does not poll in lockstep.
 * - **Refiling** (`board-design.md` §2.2): an Unfiled task with a PR in a registered project's repository
 *   moves to that project at once ({@link refileTargets}); `unfiled.ts` adds the ferret's own folder.
 */
import {
  type BoardProjectId,
  type Task,
  factsOf,
  formatTaskRef,
  type LaneCategory,
  type PrLink,
  UNFILED_PROJECT_ID,
} from '../../../contract/index.ts';
import { taskCategory } from '../board/graph.ts';
import { backAtWork } from '../work/slot-wait.ts';
import { livePrs, prHistory, prIdentity } from '../../../contract/pr-selection.ts';

/** About once a minute while a repository has an open PR linked. */
export const POLL_OPEN_MS = 60_000;
/** Every ten minutes otherwise, and at most so long after looks GitHub did not answer. */
export const POLL_IDLE_MS = 10 * 60_000;
/** How often the watcher wakes to see which repositories are due. */
export const WATCH_TICK_MS = 30_000;
/** The first look after the daemon starts: after the boot has settled, not during it. */
export const WATCH_FIRST_TICK_MS = 20_000;
/** Each delay is moved by up to this fraction either way. */
const WATCH_JITTER = 0.1;
/** How many repositories one tick polls; the rest are due at the next. */
export const MAX_REPOSITORIES_PER_TICK = 8;
/** How many release compares one tick may run, across every task. */
export const MAX_COMPARES_PER_TICK = 10;
/** How long a project's `origin` is trusted before it is read again. */
export const PROJECT_REMOTES_TTL_MS = 10 * 60_000;
/** Branches no task's work is on: a session sitting on one of them names no PR. */
export const SHARED_BRANCHES: ReadonlySet<string> = new Set(['main', 'master', 'trunk', 'develop', 'HEAD']);

/**
 * A GitHub issue's address on ANY GitHub host (github.com or an Enterprise Server's own), what `ask.source` is on a card the
 * person made from an issue. The board never sees which host an account is for, and a host name followed by
 * `/<owner>/<name>/issues/<n>` is GitHub's shape on all of them.
 */
const ISSUE_URL =
  /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[1-9][0-9]*$/u;

/**
 * Whether the person made this card from a GitHub issue. Such a card is only HELD by whichever ferret the board gave it
 * to (Board needs a ferret to own a card), so that ferret's checked-out branch and `gh pr create` URLs are not this
 * card's work: the watcher's "that session's one card" rule neither counts nor links it.
 */
export const isIssueCard = (task: Task): boolean => ISSUE_URL.test(task.ask.source);

/** A delay moved by up to {@link WATCH_JITTER} either way; `random` is in [0, 1). */
export const jittered = (ms: number, random: number): number => Math.round(ms * (1 + (random * 2 - 1) * WATCH_JITTER));

/** The wait after the first look GitHub did not answer; it doubles up to {@link POLL_IDLE_MS}. */
const POLL_MISSED_MS = 30_000;

/** How long until a repository is polled again. `missed`: it gave no answer, and how often in a row before that. */
export const pollDelay = (open: boolean, random: number, missed?: number): number => {
  if (missed !== undefined) return jittered(Math.min(POLL_IDLE_MS, POLL_MISSED_MS * 2 ** Math.min(missed, 10)), random);
  return jittered(open ? POLL_OPEN_MS : POLL_IDLE_MS, random);
};

/** Whether GitHub can still change what a link caches. */
export const needsPoll = (pr: PrLink): boolean =>
  pr.state === 'unknown' || pr.state === 'open' || (pr.state === 'merged' && pr.releasedIn === null);

/**
 * Whether the watcher asks GitHub about this PR of this task: what {@link needsPoll} says, and also every merged PR of a Work
 * `make` task at `work`, whose build waits on the checks turning green even after a release was seen. It is asked until the task
 * leaves `work`.
 * A closed one is asked about as long as its lead has not gone on: it may be opened again, and then it counts anew.
 */
export const needsPollFor = (task: Task, pr: PrLink): boolean =>
  needsPoll(pr) ||
  (pr.state === 'closed' && factsOf(task).closedAt !== undefined) ||
  (pr.state === 'merged' && task.work.kind === 'make' && backAtWork(task).work.stage === 'work');

/** The tasks the watcher may still write: not dropped, and not in a closed lane. */
export const isWatched = (task: Task): boolean => task.dropped === null && taskCategory(task) !== 'closed';

/** One that failed (its deadline passed) whose pull request has not ended: its merge and its close are told all the same. */
export const isFailedWithPull = (task: Task): boolean =>
  task.dropped === null && task.work.stage === 'failed' && livePrs(task).some(pr => needsPollFor(task, pr));

/**
 * Whether nothing GitHub says can change the task any more: it sits in a to-test lane (`verify`) and every PR it links
 * is final (merged with its release seen, or closed). A `shipped` task is NOT settled: it waits for the running
 * version to reach its release, which moves it on. The watcher leaves a settled task out of its walk.
 */
export const isSettled = (task: Task): boolean => taskCategory(task) === 'verify' && !prHistory(task).some(needsPoll);

const LINKABLE: ReadonlySet<LaneCategory> = new Set<LaneCategory>(['backlog', 'active']);

/** Whether a PR may still be linked to a task automatically: it has not shipped yet. */
export const isLinkable = (task: Task): boolean => task.dropped === null && LINKABLE.has(taskCategory(task));

/** A repository name as a key: GitHub ignores case in owner and repository names. */
export const repoKey = (repo: string): string => repo.toLowerCase();

/** A PR as a key, across every task: `owner/name#number`, case-folded. */
export const prKey = (repo: string, number: number): string => prIdentity(repo, number);

/**
 * Whether someone, not the daemon, put the task on the Unfiled board on purpose: its last refile there was
 * theirs. Such a task stays where it was put, so the daemon never refiles it back and forth.
 */
export const unfiledOnPurpose = (task: Task): boolean => factsOf(task).unfiledOnPurpose;

/** Whether a task is an Unfiled task the daemon may refile: still open, and not put there on purpose. */
export const isRefilable = (task: Task): boolean =>
  task.projectId === UNFILED_PROJECT_ID && isWatched(task) && !unfiledOnPurpose(task);

export interface RefileTarget {
  readonly card: Task;
  readonly projectId: BoardProjectId;
  readonly reason: string;
}

/**
 * The Unfiled tasks a registered project's repository claims, and where: the first of the task's PRs of the spec that stands whose
 * repository a project owns decides. `owners` maps a case-folded `owner/name` to the project registered for
 * it first. Applies at once: a task that belongs on a board never waits on the Unfiled one.
 */
export const refileTargets = (
  tasks: readonly Task[],
  owners: ReadonlyMap<string, { readonly id: BoardProjectId; readonly name: string }>,
): readonly RefileTarget[] =>
  tasks.flatMap(task => {
    if (!isRefilable(task)) return [];
    const pr = livePrs(task).find(link => owners.has(repoKey(link.repo)));
    const owner = pr === undefined ? undefined : owners.get(repoKey(pr.repo));
    if (pr === undefined || owner === undefined) return [];
    return [
      {
        card: task,
        projectId: owner.id,
        reason: `${formatTaskRef(task)}'s PR #${String(pr.number)} is in ${pr.repo}, which ${owner.name} owns`,
      },
    ];
  });
