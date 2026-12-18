import type { MoveProjectAnswer } from '../../../contract/index.ts';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * What a move says about the project's linked worktrees (`git worktree repair` ran for those git could find): how many were repaired
 * and how many were left. Nothing to say when the project had none, or the answer is for a project that was already there.
 */
export const movedNote = (answer: MoveProjectAnswer): string | undefined => {
  const worktrees = answer.worktrees;
  if (worktrees === undefined || worktrees.repaired + worktrees.left === 0) return undefined;
  const left = worktrees.left === 0 ? '' : `, ${worktrees.left} left (folder gone, or git could not fix it)`;
  return `Moved. ${plural(worktrees.repaired, 'linked worktree')} repaired${left}.`;
};
