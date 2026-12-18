/** Worktree inspection counts and manual commands. Reporting leaves every Git link untouched. */
export interface WorktreeRepair {
  readonly repaired: number;
  readonly left: number;
  /** Paths needing a person's review; no repair runs automatically. */
  readonly reports?: readonly { readonly path: string; readonly command: string }[];
}

/** The nothing-to-do answer: a repository with no linked worktrees, or git could not say. */
export const NO_WORKTREES: WorktreeRepair = { repaired: 0, left: 0 };

/** One linked worktree as `git worktree list --porcelain` names it. */
export interface LinkedWorktree {
  readonly path: string;
  /** Git says its folder is gone (`prunable`): nothing to repair there. */
  readonly gone: boolean;
}

/**
 * The linked worktrees of a repository, from `git worktree list --porcelain`: blocks separated by a blank line, the first
 * being the main checkout. A block with no `worktree <path>` line names nothing.
 */
export const linkedWorktrees = (porcelain: string): readonly LinkedWorktree[] =>
  porcelain
    .split(/\n\s*\n/u)
    .slice(1)
    .flatMap(block => {
      const lines = block.split('\n');
      const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length);
      return path === undefined || path === '' ? [] : [{ path, gone: lines.some(line => line.startsWith('prunable')) }];
    });
