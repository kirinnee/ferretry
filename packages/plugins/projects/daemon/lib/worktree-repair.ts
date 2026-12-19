import type { WorktreeMoveReport } from '../../contract/index.ts';

/** Worktree inspection counts and manual commands. Reporting leaves every Git link untouched. */
export interface WorktreeRepair {
  readonly repaired: number;
  readonly left: number;
  /** Paths needing a person's review; no repair runs automatically. */
  readonly reports?: readonly WorktreeMoveReport[];
}

/** The nothing-to-do answer: a repository with no linked worktrees, or git could not say. */
export const NO_WORKTREES: WorktreeRepair = { repaired: 0, left: 0 };

/** One inventory entry as `git worktree list --porcelain` names it. */
export interface LinkedWorktree {
  readonly path: string;
  /** Git says its folder is gone (`prunable`): nothing to repair there. */
  readonly gone: boolean;
}

/**
 * The complete inventory, including the main checkout: Git repair may rewrite any entry. A block with no path names nothing.
 */
export const worktreeInventory = (porcelain: string): readonly LinkedWorktree[] =>
  porcelain.split(/\n\s*\n/u).flatMap(block => {
    const lines = block.split('\n');
    const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length);
    return path === undefined || path === '' ? [] : [{ path, gone: lines.some(line => line.startsWith('prunable')) }];
  });
