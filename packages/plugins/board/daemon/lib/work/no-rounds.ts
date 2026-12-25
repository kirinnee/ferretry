/**
 * WHETHER A REVIEW CAN RUN for a task, and if not, why. Three facts, each read where it lives and NEVER guessed: what cannot be read
 * is `unknown`, which is neither "a review can run" (an item the owner has stays) nor "none can" (he is not asked).
 *
 * - `no-plan`: the owner let it begin without a plan (`owner-go.ts`): it stands at work with no approved spec, and a round reviews against one.
 * - `no-git`: the holder's folder has no git, and a round reviews a commit.
 * - `one-runtime`: whoever runs the rounds says this machine has no second runtime to review on (its own rule, so it is asked).
 * - `empty-part`: the plan was split, every task it was split into is finished, and no commit or pull request of the task itself is known.
 */
import { livePrs, specPhaseFacts, type Task, type TaskId } from '../../../contract/index.ts';
import { taskCategory } from '../board/graph.ts';
import type { RealChange } from './real-change.ts';
import type { NoRoundsWhy } from './review-gate.ts';

export type RoundsHere =
  /** None can run. `change` is what git said in the same look: the question to the owner names its newest commit. */
  | { readonly kind: 'none'; readonly why: NoRoundsWhy; readonly change: RealChange }
  | { readonly kind: 'possible' }
  /** Nobody can say, and why; `later`: that passes by itself (git too slow, the runtimes not up yet). */
  | { readonly kind: 'unknown'; readonly why: string; readonly later: boolean };

export interface NoRoundsPorts {
  readonly childrenOf: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  readonly change: (task: Task) => Promise<RealChange>;
  /** Whether the machine lacks a second runtime to review on; `undefined` when nobody can say. Rejects when it cannot be read now. */
  readonly oneRuntime: () => Promise<boolean | undefined>;
}

export const finished = (task: Task): boolean => {
  const category = taskCategory(task);
  return category === 'shipped' || category === 'verify' || category === 'closed';
};
/** Two ids of one commit, either of them short. */
const same = (one: string, other: string): boolean => one.startsWith(other) || other.startsWith(one);

export const roundsHere = (ports: NoRoundsPorts) => {
  /** `undefined`: every part is finished and nothing of its own is linked, but its folder's log cannot be read. */
  const emptyPart = async (task: Task, change: RealChange): Promise<boolean | undefined> => {
    if (!specPhaseFacts(task.work.kind, task.work.spec?.markdown ?? '').splits) return false;
    const children = (await ports.childrenOf([task.id])).filter(child => child.dropped === null);
    if (children.length === 0 || !children.every(finished)) return false;
    // In a folder the helpers shared, a commit linked to a finished part is that part's own work.
    const theirs = children.flatMap(child => child.links.commits);
    const isTheirs = (sha: string): boolean => theirs.some(commit => same(sha, commit));
    // Work it made somewhere else (a worktree of its own) is known by what is linked to it.
    if (livePrs(task).length > 0 || !task.links.commits.every(isTheirs)) return false;
    if (change.kind !== 'read') return undefined;
    return change.uncommitted.length === 0 && change.commits.every(isTheirs);
  };
  return async (task: Task): Promise<RoundsHere> => {
    const change = await ports.change(task);
    if (change.kind === 'later') return { kind: 'unknown', why: change.why, later: true };
    if (task.work.stage === 'work' && task.work.spec?.approved === undefined)
      return { kind: 'none', why: 'no-plan', change };
    if (change.kind === 'unread' && change.lacks === 'git') return { kind: 'none', why: 'no-git', change };
    let oneRuntime: boolean | undefined;
    try {
      oneRuntime = await ports.oneRuntime();
    } catch (error) {
      return { kind: 'unknown', why: error instanceof Error ? error.message : String(error), later: true };
    }
    if (oneRuntime === true) return { kind: 'none', why: 'one-runtime', change };
    const empty = await emptyPart(task, change);
    if (empty === true) return { kind: 'none', why: 'empty-part', change };
    if (change.kind === 'unread' && (change.lacks === 'folder' || empty === undefined))
      return { kind: 'unknown', why: change.why, later: false };
    return oneRuntime === false
      ? { kind: 'possible' }
      : { kind: 'unknown', why: 'nobody says how many runtimes there are', later: false };
  };
};
