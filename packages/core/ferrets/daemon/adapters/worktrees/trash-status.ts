import type { WorktreeDirectoryPinner } from '../../lib/worktrees/ports.ts';
import type { ManagedWorktree } from '../../lib/worktrees/types.ts';
import { WorktreeError } from '../../lib/worktrees/errors.ts';
import type { GitWorktreeGateway } from './git-gateway.ts';
import { quarantinePath } from './quarantine.ts';

/** A process may have changed its renamed checkout during retention. New commits or files are never purged. */
export async function verifyTrashStatus(
  git: GitWorktreeGateway,
  pinner: WorktreeDirectoryPinner,
  entry: ManagedWorktree,
): Promise<void> {
  const folder = quarantinePath(entry);
  const held = await pinner.pin(folder);
  try {
    if (held.rootReal !== folder || held.identity !== entry.trash!.identity.checkout)
      throw new WorktreeError('unsafe_remove', 'the retained checkout identity changed');
    const head = await git.head(held.policyCwd);
    const branch = await git.attachedBranch(held.policyCwd);
    const status = await git.status(held.policyCwd, true);
    if (head !== entry.trash!.head || branch !== `refs/heads/${entry.branch}` || Object.values(status).some(Boolean))
      throw new WorktreeError(
        'unsafe_remove',
        'the retained checkout has new commits or files; restore it to keep working',
      );
  } finally {
    await held.close();
  }
}
