import type { RepoWorktreeListResponse } from '@ferretry/core-ferrets/contract';

/** What the daemon says when a ferret changed: who, and the state it is in now. */
export interface FerretChange {
  readonly ferret: string;
  readonly state?: string;
}

/**
 * WHICH FERRET CHANGES A REPOSITORY'S LIST CAN SHOW. The daemon announces every change of every ferret of the computer; reading a
 * hundred repositories again for each of them starts thousands of Git processes for one ferret that works in one checkout. A list
 * names the ferrets standing in it, so a ferret that a later list did not name is known to stand elsewhere, and its next changes ask
 * nothing. A ferret that starts may stand anywhere (a new one, or one whose folder was moved), so a start always counts.
 */
export interface FerretTouch {
  /** Whether `change` can alter this repository's list. */
  touches(change: FerretChange): boolean;
  /** The ferrets a read that is sent now will settle; hand it to {@link settle} with the answer. */
  asked(): readonly string[];
  settle(asked: readonly string[], list: RepoWorktreeListResponse): void;
}

export const ferretTouch = (): FerretTouch => {
  let here: ReadonlySet<string> = new Set();
  const elsewhere = new Set<string>();
  const open = new Set<string>();
  return {
    touches: ({ ferret, state }) => {
      if (state === 'starting') elsewhere.delete(ferret);
      if (elsewhere.has(ferret)) return false;
      if (!here.has(ferret)) open.add(ferret);
      return true;
    },
    asked: () => [...open],
    settle: (asked, list) => {
      // A list that could not say who stands where settles nothing.
      if (list.worktrees.some(row => row.ferrets === undefined)) return;
      here = new Set(list.worktrees.flatMap(row => (row.ferrets ?? []).map(ferret => ferret.id)));
      for (const ferret of asked) {
        open.delete(ferret);
        if (!here.has(ferret)) elsewhere.add(ferret);
      }
    },
  };
};
