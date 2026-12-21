import type { WorktreeSessionFact } from './service.ts';
import type { ManagedWorktree } from './types.ts';
import { isWithinDirectory } from './policy.ts';
import { WORKTREE_TRASH_KEEP_MS } from './trash-policy.ts';

/** Managed ownership and ended age are proved here for both the candidate read and the last look before a move. */
export function trashOwner(
  entry: Pick<ManagedWorktree, 'path' | 'ownerSessionId'>,
  sessions: readonly WorktreeSessionFact[] | undefined,
  now: number,
): WorktreeSessionFact | undefined {
  const owners = sessions?.filter(row => row.id === entry.ownerSessionId);
  const owner = owners?.length === 1 ? owners[0] : undefined;
  const old = (row: WorktreeSessionFact) =>
    row.status === 'stopped' &&
    Number.isFinite(Date.parse(row.finishedAt ?? '')) &&
    now - Date.parse(row.finishedAt!) > WORKTREE_TRASH_KEEP_MS;
  if (
    !Number.isFinite(now) ||
    !owner ||
    owner.cwd !== entry.path ||
    !old(owner) ||
    owner.mode !== 'auto' ||
    (owner.birth !== 'agent' && owner.birth !== 'daemon') ||
    owner.machine !== undefined
  )
    return;
  if (sessions!.some(row => row.id !== owner.id && isWithinDirectory(entry.path, row.cwd) && !old(row))) return;
  return owner;
}
