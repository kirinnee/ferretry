import type { RootHandle } from '@ferretry/kernel/contract';
import { SNAPSHOT_FOLDER } from './provider-flags.ts';

/** The ports one removal needs: the ferret's own Codex home, nothing else. */
export type SnapshotHome = Pick<RootHandle, 'resolve' | 'lstat' | 'remove' | 'unlink'>;

/**
 * Removes `shell_snapshots` from ONE ferret's own Codex home (`true` when there was one and it is gone).
 *
 * A folder goes whole; a LINK there (a person or a tool put one) goes alone: `unlink` never follows it, so what it points at stays,
 * and a link whose target lies outside the home is still removable (`remove` would follow the leaf and refuse that). Only that one
 * name, only in the home handed in; a failure is the caller's to say (never a value).
 */
export async function removeSnapshotFolder(home: SnapshotHome): Promise<boolean> {
  const at = home.resolve(SNAPSHOT_FOLDER);
  if (!at.ok) return false;
  const found = await home.lstat(at.value);
  if (found === undefined) return false;
  if (found.kind === 'symlink') await home.unlink(at.value);
  else await home.remove(at.value);
  return true;
}
