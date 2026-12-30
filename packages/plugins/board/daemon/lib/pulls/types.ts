/**
 * WHAT IS TRUE OF A PULL REQUEST NOW, and who has to hear it. This is the whole seam between the look at GitHub (`lib/pulls`),
 * which says what is true, and the notices (`lib/notices`), which wake a ferret and wait until it takes one.
 *
 * It is LEVEL, not edge: the same answer is handed over at every look, so an event that was lost, doubled or late changes nothing.
 */
import type { TaskId } from '../../../contract/index.ts';

export type PullState =
  /** Merged, and nobody has moved the task it hangs on by hand since. For a follower: it is merged. */
  | 'merged'
  /** Closed without a merge. */
  | 'closed'
  /** Checks failing on its head. */
  | 'red'
  /** Open, all green, and nobody goes on. */
  | 'green'
  /** Green, its lead has it, and it is still not merged: only the owner is left. Said once where the lead's own words for the owner stand, and open until it is merged. */
  | 'owner-merge'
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
  /** `owner`: only the owner can end it, so it wakes no ferret and no clock runs on it. */
  readonly waitsFor: 'lead' | 'owner';
  /** It was true before this machine began to look: held and listed, and told to nobody. */
  readonly quiet?: true;
  /** News: one take is the end of it. Anything else is open again when its take runs out and it is still true. */
  readonly once?: true;
}

/** Whom a pull request matters to: the lead of a task it hangs on, or a ferret that follows it. One pull request may have several. */
export type PullHearer = { readonly task: TaskId } | { readonly follower: string };

export interface PullOf {
  /** One name for one pull request (`prKey`): the host, the repository and the number, lower case. */
  readonly pull: string;
  readonly url: string;
  readonly hearer: PullHearer;
}

/** All that is true of one pull request for one hearer, at one look. */
export interface PullLook {
  readonly of: PullOf;
  readonly trueNow: readonly TrueNow[];
}

/** The notices about one pull request for one hearer that are not over. */
export interface HeldPull {
  readonly of: PullOf;
  readonly states: readonly {
    readonly state: PullState;
    /** As it was handed over. */
    readonly of: string;
    readonly once?: true;
    /** Its ferret has it. One that is `once` stays here as taken until it is handed over no more: that is how the look learns that it was heard. */
    readonly taken: boolean;
    /** When it was taken. */
    readonly takenAt?: string;
    /** Its ferret waits on purpose and said why. */
    readonly onPurpose?: true;
    /** It was taken before, and the time of that take or wait has run out. */
    readonly wasTaken?: true;
  }[];
}

/** The notices, as the look at GitHub sees them. */
export interface PullNotices {
  /**
   * Everything that is not over, taken ones too. The look answers for each of them, also where the task has ended or was dropped meanwhile, so nothing stays open about
   * something nobody looks at any more.
   */
  held(): Promise<readonly HeldPull[]>;
  /**
   * Hands over what one look found, in one write. For each pull request and hearer in it: a state not held open yet is a new notice, also one
   * that was over and is back; one that is held open is nothing new; one that is missing is over. A pull request that is not in it was not
   * looked at (GitHub did not answer, or it was not its turn), and nothing about it changes.
   */
  reconcile(looks: readonly PullLook[]): Promise<void>;
}
