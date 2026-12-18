/** What `git worktree repair` made of a repository's linked worktrees: how many it fixed and how many it had to leave. */
export interface WorktreeRepair {
  readonly repaired: number;
  readonly left: number;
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

/**
 * What one `git worktree repair <paths>` printed, as the two counts a person is told. Git says `repair: <what>: <path>` for
 * each thing it fixed and `error: <what>: <path>` for each it could not; a worktree git fixed twice is one. A worktree that
 * needed nothing is neither repaired nor left. `gone` is how many were not asked about because their folder is gone: left.
 */
export const countRepair = (output: string, asked: readonly string[], gone: number): WorktreeRepair => {
  const mentioned = (prefix: string): ReadonlySet<string> =>
    new Set(
      output
        .split('\n')
        .filter(line => line.startsWith(prefix))
        .flatMap(line => asked.filter(path => line.endsWith(`: ${path}`))),
    );
  const repaired = mentioned('repair:');
  const failed = [...mentioned('error:')].filter(path => !repaired.has(path));
  return { repaired: repaired.size, left: gone + failed.length };
};
