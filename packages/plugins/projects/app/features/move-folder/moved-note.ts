import type { MoveProjectAnswer } from '../../../contract/index.ts';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * What a move reports about linked worktrees, including the paths and commands a person must review before repairing.
 * Nothing to say when the project had none, or the answer is for a project that was already there.
 */
export const movedNote = (answer: MoveProjectAnswer): string | undefined => {
  const worktrees = answer.worktrees;
  if (worktrees === undefined || worktrees.repaired + worktrees.left === 0) return undefined;
  if (worktrees.reports !== undefined)
    return (
      'Moved. Review linked worktrees before running repair (Git may change other links): ' +
      worktrees.reports.map(report => report.path + ': ' + report.command).join('; ')
    );
  const left = worktrees.left === 0 ? '' : `, ${worktrees.left} left (folder gone, or git could not fix it)`;
  return `Moved. ${plural(worktrees.repaired, 'linked worktree')} repaired${left}.`;
};
