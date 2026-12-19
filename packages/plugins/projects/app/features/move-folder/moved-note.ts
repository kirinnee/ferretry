import type { MoveProjectAnswer } from '../../../contract/index.ts';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The introduction to a move's report; paths, reasons and commands are rendered separately by MovedNotice.
 * Nothing to say when the project had none, or the answer is for a project that was already there.
 */
export const movedNote = (answer: MoveProjectAnswer): string | undefined => {
  const worktrees = answer.worktrees;
  if (worktrees === undefined || worktrees.repaired + worktrees.left === 0) return undefined;
  if (worktrees.reports !== undefined)
    return 'Moved. Review these worktrees before running any repair. Git repair may change other links.';
  const left = worktrees.left === 0 ? '' : `, ${worktrees.left} left (folder gone, or git could not fix it)`;
  return `Moved. ${plural(worktrees.repaired, 'linked worktree')} repaired${left}.`;
};
