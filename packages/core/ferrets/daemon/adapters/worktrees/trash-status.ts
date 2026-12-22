import type { WorktreeDirectoryPinner } from '../../lib/worktrees/ports.ts';
import type { ManagedWorktree } from '../../lib/worktrees/types.ts';
import { WorktreeError } from '../../lib/worktrees/errors.ts';
import type { GitWorktreeGateway } from './git-gateway.ts';
import { quarantinePath } from './quarantine.ts';

type Pin = Awaited<ReturnType<WorktreeDirectoryPinner['pin']>>;

/** Restore reads Git through the checkout's own .git. Dirty work is valuable and is allowed. */
export async function verifyTrashIntegrity(
  git: GitWorktreeGateway,
  pinner: WorktreeDirectoryPinner,
  entry: ManagedWorktree,
): Promise<void> {
  const folder = quarantinePath(entry);
  const held = await pinner.pin(folder);
  try {
    if (held.rootReal !== folder || held.identity !== entry.trash!.identity.checkout)
      throw new WorktreeError('unsafe_remove', 'the retained checkout identity changed');
    const status = await git.status(held.policyCwd);
    if (status.truncated) throw new WorktreeError('unsafe_remove', 'the retained Git status could not be fully read');
  } finally {
    await held.close();
  }
}

/** A resumed deletion may have missing files, but no changed, staged or newly added work. */
export async function verifyTrashStatus(
  git: GitWorktreeGateway,
  pinner: WorktreeDirectoryPinner,
  entry: ManagedWorktree,
): Promise<void> {
  const folder = quarantinePath(entry),
    expected = entry.trash!.identity;
  const held = await pinner.pin(folder);
  let metadata: Pin | undefined, common: Pin | undefined;
  try {
    if (held.rootReal !== folder || held.identity !== expected.checkout)
      throw new WorktreeError('unsafe_remove', 'the retained checkout identity changed');
    metadata = await pinner.pin(entry.gitDir);
    common = await pinner.pin(entry.commonDir);
    if (
      metadata.rootReal !== entry.gitDir ||
      common.rootReal !== entry.commonDir ||
      metadata.identity !== expected.gitDirectory ||
      common.identity !== expected.commonDirectory
    )
      throw new WorktreeError('unsafe_remove', 'the retained metadata identity changed');
    if (typeof metadata.policyCwd === 'string' || typeof common.policyCwd === 'string')
      throw new WorktreeError('unsafe_remove', 'the retained metadata could not be held');
    const reader = git.withMetadata(entry.gitDir, {
      gitDirectory: metadata.policyCwd,
      commonDirectory: common.policyCwd,
    });
    const head = await reader.head(held.policyCwd);
    const branch = await reader.attachedBranch(held.policyCwd);
    const status = await reader.status(held.policyCwd, true, entry.trash!.phase === 'purging');
    if (head !== entry.trash!.head || branch !== 'refs/heads/' + entry.branch || Object.values(status).some(Boolean))
      throw new WorktreeError(
        'unsafe_remove',
        'the retained checkout has new commits or files; restore it to keep working',
      );
  } finally {
    await Promise.all([held.close(), metadata?.close(), common?.close()]);
  }
}
