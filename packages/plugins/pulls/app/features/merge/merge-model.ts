/**
 * MERGING AS DATA (owner, Q4: the person merges from Ferretry, so he need not open GitHub; no React, no calls).
 * The three ways GitHub merges, the one remembered per repository, and what each phase says. Nothing here claims a merge
 * happened: only GitHub's own answer does.
 */
import type { MergeMethod, PullDetail } from '../../../contract/index.ts';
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
