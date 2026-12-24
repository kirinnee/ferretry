/**
 * WHAT THE REMOVE SECTION SAYS AND ALLOWS (pure): the preview the daemon read, the choice the person made, the losses they
 * ticked. The daemon decides again on its own evidence; this only keeps the button honest and the sentences short.
 */
import type { ProjectRemovalPreview, RemovalWorktree, RemoveProjectRequest } from '../../../contract/index.ts';

export type RemoveChoice = 'remove' | 'keep';

/** The worktrees whose ids the person ticked, by the loss they agreed to. */
export interface AcceptedLosses {
  readonly unpushed: ReadonlySet<string>;
  readonly dirty: ReadonlySet<string>;
}

export const NOTHING_ACCEPTED: AcceptedLosses = { unpushed: new Set(), dirty: new Set() };

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** The project's own folder is read as `.`: say it, never a bare dot. */
const folderName = (unreadable: string): string => (unreadable === '.' ? 'this project’s folder' : unreadable);

/** The worktrees this delete would take. */
export const going = (preview: ProjectRemovalPreview): readonly RemovalWorktree[] =>
  preview.worktrees.filter(worktree => worktree.fate === 'remove');

/** The worktrees that stay, with the reason each stays. */
export const staying = (preview: ProjectRemovalPreview): readonly RemovalWorktree[] =>
  preview.worktrees.filter(worktree => worktree.fate === 'leave');

/** The folder's last name: a branch when it has one, else where it is. */
export const labelOf = (worktree: RemovalWorktree): string =>
  worktree.branch ?? worktree.id.split('/').pop() ?? worktree.id;

/** Whether this worktree has commits no remote branch holds. `unknown` counts: it could not be ruled out. */
export const hasUnpushed = (worktree: RemovalWorktree): boolean => worktree.unpushed.state !== 'none';

/** "3 worktrees will be deleted." — the answer first. */
export const headline = (preview: ProjectRemovalPreview): string => {
  const count = going(preview).length;
  // Unknown is never none: where reading failed, "none" is not what Ferretry knows.
  if (count === 0 && preview.unreadable.length > 0)
    return `Ferretry could not check this project’s worktrees, so it cannot say whether there are any${preview.worktrees.length > 0 ? ' more' : ''}.`;
  return count === 0
    ? 'No worktrees to delete.'
    : `${count} ${plural(count, 'worktree', 'worktrees')} will be deleted.`;
};

/** What the page says while the delete runs: it is one request, so only how many are going and that the wait is for all. */
export const deletingLine = (count: number): string =>
  `Deleting ${count} ${plural(count, 'worktree', 'worktrees')}. This page waits until every one is gone; each can take several seconds.`;

/** "1 has 2 unpushed commits: feat-x" — the work that would be lost, or nothing when none would. */
export const lossLine = (preview: ProjectRemovalPreview): string | undefined => {
  const some = going(preview).filter(hasUnpushed);
  if (some.length === 0) return undefined;
  const first = some[0];
  const commits = some.length === 1 ? first?.unpushed.commits : undefined;
  const what =
    commits === undefined ? 'unpushed commits' : `${commits} unpushed ${plural(commits, 'commit', 'commits')}`;
  return `${some.length} ${plural(some.length, 'has', 'have')} ${what}: ${some.map(labelOf).join(', ')}`;
};

/** What stops a delete that removes worktrees, in the person's words: a live ferret first, then anything else. */
export const blockersOf = (preview: ProjectRemovalPreview): readonly string[] => [
  ...(preview.unreadable.length === 0
    ? []
    : [`Ferretry could not read the worktrees of ${preview.unreadable.map(folderName).join(', ')}.`]),
  ...going(preview).flatMap(worktree => [
    ...worktree.ferrets.map(ferret => `Stop ${ferret.name} first: it is working in ${labelOf(worktree)}.`),
    ...worktree.stoppedBy.map(reason => `${labelOf(worktree)} cannot be removed: ${reason}.`),
  ]),
];

/** Whether the confirm button may be pressed, and the one thing still missing when it may not. */
export const readiness = (
  preview: ProjectRemovalPreview | undefined,
  choice: RemoveChoice,
  accepted: AcceptedLosses,
): { readonly ok: true } | { readonly ok: false; readonly missing: string } => {
  if (choice === 'keep') return { ok: true };
  if (preview === undefined) return { ok: false, missing: 'Checking the worktrees…' };
  const blockers = blockersOf(preview);
  if (blockers.length > 0) return { ok: false, missing: blockers[0] ?? 'Something stops it.' };
  const open = going(preview).filter(
    worktree =>
      (hasUnpushed(worktree) && !accepted.unpushed.has(worktree.id)) ||
      (worktree.dirty.length > 0 && !accepted.dirty.has(worktree.id)),
  );
  return open.length === 0
    ? { ok: true }
    : { ok: false, missing: `Tick that you accept losing the work in ${open.map(labelOf).join(', ')}.` };
};

/** The request: only the ticks for worktrees that still lose something, so a stale tick is never sent. */
export const requestOf = (
  preview: ProjectRemovalPreview | undefined,
  choice: RemoveChoice,
  accepted: AcceptedLosses,
): RemoveProjectRequest => {
  if (choice === 'keep' || preview === undefined) return { worktrees: 'keep' };
  const taking = going(preview);
  return {
    worktrees: 'remove',
    accept: {
      unpushed: taking
        .filter(worktree => hasUnpushed(worktree) && accepted.unpushed.has(worktree.id))
        .map(each => each.id),
      dirty: taking
        .filter(worktree => worktree.dirty.length > 0 && accepted.dirty.has(worktree.id))
        .map(each => each.id),
    },
  };
};

/** The confirm button's words. */
export const confirmLabel = (
  name: string,
  preview: ProjectRemovalPreview | undefined,
  choice: RemoveChoice,
): string => {
  const count = preview === undefined || choice === 'keep' ? 0 : going(preview).length;
  return count === 0 ? `Remove ${name}` : `Remove ${name} and ${count} ${plural(count, 'worktree', 'worktrees')}`;
};
