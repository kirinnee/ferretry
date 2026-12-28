/**
 * THE SEARCH PATH WITH NIX AT THE END: the folders Nix puts programs in (`nixFolders`, the contract's one list) are added BEHIND the
 * daemon's own path, so a program the person already has stays the one used. Read once at the start; the daemon's own look for programs
 * asks again at every read (Onboarding).
 */
import { nixFolders } from '../contract/program-folders.ts';

/** A name with a colon cannot stand on a path: it is left out. */
export function withNixFolders(path: string, home: string, ownDefault = true): string {
  const have = new Set(path.split(':'));
  // Always, at the END, without asking whether they exist: a Nix put in AFTER the start is found without a restart, and a missing folder on a path does no harm.
  const extra = nixFolders(home, ownDefault).filter(folder => !folder.includes(':') && !have.has(folder));
  return extra.length === 0 ? path : `${path}:${extra.join(':')}`;
}
