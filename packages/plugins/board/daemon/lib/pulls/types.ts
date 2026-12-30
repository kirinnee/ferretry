/**
 * WHAT IS TRUE OF A PULL REQUEST NOW, and who has to hear it. This is the whole seam between the look at GitHub (`lib/pulls`),
 * which says what is true, and the notices (`lib/notices`), which wake a ferret and wait until it takes one.
 *
 * It is LEVEL, not edge: the same answer is handed over at every look, so an event that was lost, doubled or late changes nothing.
 */
import type { TaskId } from '../../../contract/index.ts';

export type PullState =
  /** Merged, and the task it hangs on has not moved since. For a follower: it is merged. */
  | 'merged'
  /** Closed without a merge. */
  | 'closed'
  /** Checks failing on its head. */
  | 'red'
  /** Open, all green, and nobody goes on. */
  | 'green'
  /** A review asks for changes. */
  | 'changes'
  /** It can not be merged into its base. */
  | 'conflict'
  /** Its checks do not come to an end. */
  | 'hangs'
  /** Its head never got a check, where others in the repository do. */
  | 'no-checks'
  | 'review'
  | 'comment';

/** One thing that is true now. */
export interface TrueNow {
  readonly state: PullState;
  /** What makes it THIS one and no other: the merge commit, the head commit, the review's id. */
  readonly of: string;
  /** One plain line: what is true, where the task stands, the next command. Never the words of a review or a comment. */
  readonly line: string;
  /** When it became true, where that is known. */
  readonly since?: string;
  /** `owner`: only the owner can end it, so no clock runs on it. */
  readonly waitsFor: 'lead' | 'owner';
  /** News: one take is the end of it. Anything else is open again when its take runs out and it is still true. */
  readonly once?: true;
}

/** Whom a pull request matters to: the lead of a task it hangs on, or a ferret that follows it. One pull request may have several. */
export type PullHearer = { readonly task: TaskId } | { readonly follower: string };

export interface PullOf {
  /** `owner/name#12`, lower case. */
  readonly pull: string;
  readonly url: string;
  readonly hearer: PullHearer;
}

/**
 * Hands over all that is true of one pull request for one hearer. A state not held open yet is a new notice, also one that was over and
 * is back; one that is held open is nothing new; one that is missing is over. It is called only after GitHub ANSWERED: no answer is
 * never "nothing is true".
 */
export type Reconcile = (of: PullOf, trueNow: readonly TrueNow[]) => Promise<void>;
