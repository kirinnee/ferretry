/**
 * The branch a ferret's work folder is on NOW, read as TEXT from `.git/HEAD` (a linked worktree's `.git` is a file that names
 * its own gitdir). No `git` is run: the caller hands in a bounded text reader that is already fenced to the ferret's `work`
 * root, so a folder swapped for a link out of it, a device file or a missing file simply reads as nothing.
 */
import type { FerretWorkBranch } from '../../../contract/ports/reads.port.ts';

/** The most bytes of any one file read. */
export const MAX_GIT_TEXT = 4096;

const BRANCH = /^ref: refs\/heads\/([A-Za-z0-9._][A-Za-z0-9._/-]{0,199})$/u;
const ANY_REF = /^ref: /u;
const GITDIR_LINE = /^gitdir: (.+)$/mu;
const SHA = /^[0-9a-f]{40,64}$/u;

/** Text of one file, or `undefined` when it is missing, not a regular file, or cannot be read inside the fence. */
export type ReadGitText = (path: string) => Promise<string | undefined>;

const headOf = (text: string): FerretWorkBranch | undefined => {
  const line = text.slice(0, MAX_GIT_TEXT).trim();
  const named = BRANCH.exec(line)?.[1];
  if (named !== undefined) return { state: 'branch', branch: named };
  // A symbolic ref that is not a plain branch name, or a bare commit: the folder is a checkout with no usable branch.
  return ANY_REF.test(line) || SHA.test(line) ? { state: 'detached' } : undefined;
};

/** What `cwd` is on, climbing at most 8 folders to find `.git`. `not-git` when no checkout is found (or its HEAD is unreadable). */
export async function workBranchOf(cwd: string, read: ReadGitText): Promise<FerretWorkBranch> {
  let folder = cwd;
  for (let up = 0; up < 8; up += 1) {
    const base = folder === '/' ? '' : folder;
    const direct = await read(`${base}/.git/HEAD`);
    if (direct !== undefined) return headOf(direct) ?? { state: 'not-git' };
    const pointer = GITDIR_LINE.exec((await read(`${base}/.git`)) ?? '')?.[1]?.trim();
    if (pointer !== undefined) {
      const gitdir = pointer.startsWith('/') ? pointer : `${base}/${pointer}`;
      const linked = await read(`${gitdir.replace(/\/+$/u, '')}/HEAD`);
      return (linked === undefined ? undefined : headOf(linked)) ?? { state: 'not-git' };
    }
    if (folder === '/' || folder === '') break;
    folder = folder.slice(0, Math.max(folder.lastIndexOf('/'), 0)) || '/';
  }
  return { state: 'not-git' };
}
