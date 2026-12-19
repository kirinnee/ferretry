/**
 * MERGING AS DATA (owner, Q4: the person merges from Ferretry, so he need not open GitHub; no React, no calls).
 * The three ways GitHub merges, the one remembered per repository, and what each phase says. Nothing here claims a merge
 * happened: only GitHub's own answer does.
 */
import type { MergeMethod, MergeState, PullDetail, QueueState } from '../../../contract/index.ts';
import { MERGE_METHODS } from '../../../contract/index.ts';

export const METHOD_WORDS: Readonly<Record<MergeMethod, { readonly label: string; readonly detail: string }>> = {
  merge: { label: 'Merge commit', detail: 'Keeps every commit and adds a merge commit.' },
  squash: { label: 'Squash and merge', detail: 'Folds the branch into one commit.' },
  rebase: { label: 'Rebase and merge', detail: 'Replays the commits on top, with no merge commit.' },
};

const KEY = 'ferretry.pulls.merge-method.';
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** The method last used for this repository on this device; `squash` when none (or when storage is not there). */
export function rememberedMethod(repo: string, from: Storage | undefined = storage()): MergeMethod {
  try {
    const kept = from?.getItem(`${KEY}${repo.toLowerCase()}`);
    return (MERGE_METHODS as readonly string[]).includes(kept ?? '') ? (kept as MergeMethod) : 'squash';
  } catch {
    return 'squash';
  }
}

/** A convenience only: a private window or blocked storage loses it and nothing else. */
export function rememberMethod(repo: string, method: MergeMethod, into: Storage | undefined = storage()): void {
  try {
    into?.setItem(`${KEY}${repo.toLowerCase()}`, method);
  } catch {
    // not kept; the next visit starts at the default
  }
}

/** Whether the page offers Merge at all: an open pull request that is not a draft. */
export const canOfferMerge = (pull: Pick<PullDetail, 'state' | 'draft'>): boolean =>
  pull.state === 'open' && !pull.draft;

export const SENDING_WORDS = 'Sending to GitHub…';
export const MERGED_WORDS = 'GitHub says it is merged.';
export const UNKNOWN_WORDS =
  'GitHub did not answer, so it is not known whether this merged. Check the pull request before trying again.';

// ─── the merge queue and "needs another reviewer" (github.mdx) ───────────────────────────────────────────────────────

export const QUEUE_BUTTON_WORDS = 'Join the merge queue';
export const NEEDS_REVIEWER_WORDS = 'Needs another reviewer';
export const NEEDS_REVIEWER_DETAIL =
  'A review is required, and GitHub does not let you approve your own pull request. Ask someone else to review it.';
export const QUEUED_WORDS = 'GitHub put it in the merge queue.';

/** What a queue state says to a person, in a few plain words. */
const QUEUE_STATE_WORDS: Readonly<Record<QueueState, string>> = {
  queued: 'waiting for its turn',
  awaiting_checks: 'its checks are running',
  mergeable: 'ready to merge',
  locked: 'locked while the queue works',
  unmergeable: 'it cannot merge: look at it on GitHub',
};

/** "Spot 2 in the merge queue: its checks are running." The spot is GitHub's; none is guessed. */
export const queueSpotWords = (entry: { readonly position: number; readonly state: QueueState }): string =>
  `Spot ${entry.position} in the merge queue: ${QUEUE_STATE_WORDS[entry.state]}.`;

/**
 * A required approval this account cannot give: a review is still required, the account wrote the pull request (GitHub never
 * lets an author approve their own) and it may not bypass the rule. Then a Merge button would do nothing, so the page says why.
 */
const needsAnotherReviewer = (state: Pick<MergeState, 'approval'>): boolean =>
  state.approval.decision === 'review_required' && state.approval.viewerIsAuthor && !state.approval.canBypass;

export const ORDER_ANYWAY_WORDS = 'Merge anyway';
export const ORDER_ANYWAY_QUEUE_WORDS = 'Join the queue anyway';
export const ORDER_CANCEL_WORDS = 'Not now';
export const ORDER_ASK_WORDS = 'You can still merge it. Merge it anyway?';

/** What holds this pull request back (the project's repo order), or `undefined` when nothing does or the state is unread. */
export const orderOf = (state: Pick<MergeState, 'order'> | null | undefined): MergeState['order'] => state?.order;

/** What the merge bar does with what GitHub said about the branch: one answer, so the screen only draws it. */
export type MergeMode =
  /** The state could not be read (or is not read yet): the plain merge, as before. */
  | { readonly kind: 'merge' }
  | { readonly kind: 'queue' }
  | { readonly kind: 'in-queue'; readonly entry: { readonly position: number; readonly state: QueueState } }
  | { readonly kind: 'needs-reviewer' };

export function modeOf(state: MergeState | null | undefined): MergeMode {
  if (state === null || state === undefined) return { kind: 'merge' };
  if (state.queue.entry !== undefined) return { kind: 'in-queue', entry: state.queue.entry };
  if (needsAnotherReviewer(state)) return { kind: 'needs-reviewer' };
  return state.queue.enabled ? { kind: 'queue' } : { kind: 'merge' };
}
