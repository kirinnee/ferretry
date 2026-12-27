/**
 * The branch a folder is on, read as TEXT from `.git/HEAD` (a linked worktree's `.git` is a file that names its own gitdir).
 * No `git` is run. The read is bounded to 4 KiB.
 */
import type { CliContext } from '@ferretry/kernel/manifest';
import { isUsableBranch } from '../contract/index.ts';
import type manifest from '../manifest.ts';

const BRANCH = /^ref: refs\/heads\/(.+)$/u;
const GITDIR_LINE = /^gitdir: (.+)$/mu;
const MAX_GIT_TEXT = 4096;
/** A source tree is easily ten folders deep; a folder whose `.git` was not reached would be told it is on no branch. */
const MAX_CLIMB = 40;

type Files = Pick<CliContext<typeof manifest>, 'exists' | 'readText'>;

const textOf = async (path: string, files: Files): Promise<string> =>
  ((await files.readText?.(path, MAX_GIT_TEXT).catch(() => '')) ?? '').slice(0, MAX_GIT_TEXT);

const branchIn = async (head: string, files: Files): Promise<string | undefined> => {
  const name = BRANCH.exec((await textOf(head, files)).trim())?.[1];
  return name !== undefined && isUsableBranch(name) ? name : undefined;
};

/** The branch checked out in `cwd` (climbing at most {@link MAX_CLIMB} folders to find `.git`), or `undefined` (detached, none, a name no call may carry). */
export async function branchOfFolder(cwd: string, files: Files): Promise<string | undefined> {
  if (files.exists === undefined || files.readText === undefined) return undefined;
  let folder = cwd;
  for (let up = 0; up < MAX_CLIMB; up += 1) {
    const dot = `${folder === '/' ? '' : folder}/.git`;
    if (await files.exists(`${dot}/HEAD`)) return await branchIn(`${dot}/HEAD`, files);
    const pointer = GITDIR_LINE.exec(await textOf(dot, files))?.[1]?.trim();
    if (pointer !== undefined) {
      const gitdir = pointer.startsWith('/') ? pointer : `${folder === '/' ? '' : folder}/${pointer}`;
      return await branchIn(`${gitdir.replace(/\/+$/u, '')}/HEAD`, files);
    }
    if (folder === '/' || folder === '') break;
    folder = folder.slice(0, Math.max(folder.lastIndexOf('/'), 0)) || '/';
  }
  return undefined;
}
