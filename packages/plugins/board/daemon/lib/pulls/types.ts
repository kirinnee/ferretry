/**
 * WHAT IS TRUE OF A PULL REQUEST NOW, and who has to hear it. This is the whole seam between the look at GitHub (`lib/pulls`),
 * which says what is true, and the notices (`lib/notices`), which wake a ferret and wait until it takes one.
 *
 * It is LEVEL, not edge: the same answer is handed over at every look, so an event that was lost, doubled or late changes nothing.
 */
import type { TaskId } from '../../../contract/index.ts';

export type PullStateKind =
  /** Everything of the task is merged and the task has not moved since. */
  | 'merged-task-open'
  /** Merged, and the Board moved the task as its lead said before: news, no question. */
  | 'merged-moved'
  /** The last one closed without a merge, and the task is open. */
  | 'closed-task-open'
  | 'checks-red'
  /** All green and nobody goes on. */
  | 'green-idle'
  | 'changes-asked'
  | 'conflict'
  | 'checks-hang'
  | 'checks-missing'
  /** Only the owner may merge it. */
  | 'owner-merge'
  /** For one who follows it: what happened to it, news. */
  | 'followed-over'
  | 'followed-review'
  | 'followed-comment';

/** One thing that is true now. */
export interface TrueNow {
  readonly kind: PullStateKind;
  /** What makes it THIS state and no other: the merge commit, the head commit, the review's id. */
  readonly mark: string;
  /** One plain line: what is true, where the task stands, the next command. Never the words of a review or a comment. */
  readonly words: string;
  /** When it became true on GitHub, where that is known. */
  readonly since?: string;
  readonly waitsFor: 'lead' | 'owner';
  /** News: one take is the end of it. Everything else is open again when a take runs out and it is still true. */
  readonly once?: true;
}

/** The one a pull request matters to: the lead of a task it hangs on, or a ferret that follows it. One pull request may have several. */
export type PullHearer = { readonly task: TaskId } | { readonly follower: string };

export interface PullOf {
  /** `owner/name#12`, lower case. */
  readonly pull: string;
  readonly url: string;
  readonly hearer: PullHearer;
}

/**
 * Hands over all that is true of one pull request for one hearer. A state not held yet is a new notice; one that is held is nothing
 * new; one that is missing is over. It is called only after GitHub ANSWERED: no answer is never "nothing is true".
 */
export type Reconcile = (of: PullOf, trueNow: readonly TrueNow[]) => Promise<void>;
