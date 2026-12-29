/** What git knows of a folder: the branch that stands there, its remotes, and the other worktrees of the same repository. Read only. */
import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { Push } from '../lib/judge.ts';
import { UNKNOWN } from '../lib/places.ts';
import { goesPublic } from '../lib/programs-git.ts';

/** What git answers there, or `undefined`: no repository, an error, or no answer in five seconds. */
export const git = (folder: string, args: readonly string[]): Promise<string | undefined> =>
  new Promise(resolve => {
    execFile('git', ['-C', folder, ...args], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 }, (error, out) =>
      resolve(error === null ? out.trimEnd() : undefined),
    );
  });

/** Whether this push only adds commits to a branch nobody lives from, at a remote the project has. What cannot be read is no. */
export async function plainPush(push: Push): Promise<boolean> {
  const settings = await git(push.folder, ['config', '--get-regexp', '^(remote|branch|push)\\.']);
  if (settings === undefined) return false;
  const lines = settings.split('\n').map(line => {
    const cut = line.indexOf(' ');
    return cut === -1 ? ([line, ''] as const) : ([line.slice(0, cut), line.slice(cut + 1)] as const);
  });
  const setting = (name: string): string | undefined => lines.findLast(([key]) => key === name)?.[1];
  const current = push.stands ?? (await git(push.folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']));
  const branch = push.branch ?? current;
  if (branch === undefined || branch.includes(UNKNOWN) || goesPublic(branch)) return false;
  const remote =
    push.remote ??
    setting(`branch.${current}.pushremote`) ??
    setting('remote.pushdefault') ??
    setting(`branch.${current}.remote`) ??
    'origin';
  if (setting(`remote.${remote}.url`) === undefined) return false;
  // A setting may send more, elsewhere, or by force.
  if (setting(`remote.${remote}.push`) !== undefined || setting(`remote.${remote}.mirror`) !== undefined) return false;
  if (push.branch === undefined) {
    if (setting('push.default') === 'matching') return false;
    // A branch made just now follows the one it came from, and git has not written that down yet.
    if (push.stands !== undefined && /^(?:upstream|tracking)$/u.test(setting('push.default') ?? '')) return false;
    const goesTo = setting(`branch.${current}.merge`);
    if (goesTo !== undefined && goesTo !== `refs/heads/${current}` && setting('push.default') !== 'current')
      return false;
  }
  if (setting('push.followtags') === 'true') return false;
  if (push.bare === true && (await git(push.folder, ['show-ref', '--verify', `refs/tags/${branch}`])) !== undefined)
    return false;
  const first = await git(push.folder, ['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`]);
  return first !== `refs/remotes/${remote}/${branch}`;
}

const line = async (path: string): Promise<string | undefined> =>
  (await readFile(path, 'utf8').catch(() => undefined))?.trim();

/** The folder of the repository itself that a worktree belongs to, from the worktree's own side. */
async function repositoryOf(folder: string): Promise<string | undefined> {
  const pointer = await readFile(join(folder, '.git'), 'utf8').catch((error: NodeJS.ErrnoException) =>
    error.code === 'EISDIR' ? '' : undefined,
  );
  if (pointer === undefined) return undefined;
  if (pointer === '') return await realpath(join(folder, '.git')).catch(() => undefined);
  const own = /^gitdir: (.+)$/mu.exec(pointer)?.[1];
  if (own === undefined) return undefined;
  const at = isAbsolute(own) ? own : join(folder, own);
  const common = await line(join(at, 'commondir'));
  if (common === undefined) return undefined;
  return await realpath(isAbsolute(common) ? common : join(at, common)).catch(() => undefined);
}

/** The project that holds this real path: the nearest folder above it, or itself, in which a repository or a worktree begins. */
export async function projectOf(path: string): Promise<string | undefined> {
  for (let at = path; ; at = dirname(at)) {
    if ((await lstat(join(at, '.git')).catch(() => undefined)) !== undefined) return at;
    if (dirname(at) === at) return undefined;
  }
}

/**
 * The worktree of the ferret's repository that holds `path`, proved from both sides: the repository lists it, and its own `.git` leads back to the
 * same repository. One side alone can be written by the ferret in its own folder.
 */
export async function siblingHolding(path: string, folder: string): Promise<string | undefined> {
  let home = folder;
  let mine = await repositoryOf(home);
  while (mine === undefined && dirname(home) !== home) {
    home = dirname(home);
    mine = await repositoryOf(home);
  }
  if (mine === undefined) return undefined;
  let at = path;
  while ((await repositoryOf(at)) !== mine) {
    if (dirname(at) === at) return undefined;
    at = dirname(at);
  }
  if (join(at, '.git') === mine) return at;
  for (const name of await readdir(join(mine, 'worktrees')).catch(() => [])) {
    const listed = await line(join(mine, 'worktrees', name, 'gitdir'));
    if (listed === undefined) continue;
    const real = await realpath(isAbsolute(listed) ? listed : join(mine, 'worktrees', name, listed)).catch(
      () => undefined,
    );
    if (real === join(at, '.git')) return at;
  }
  return undefined;
}

/** The worktree or repository inside the ferret's folder that holds `path`; none when the path lies in the folder's own. */
export async function innerWorktree(path: string, folder: string): Promise<string | undefined> {
  for (let at = path; at !== folder && at.startsWith(`${folder}/`); at = dirname(at))
    if ((await repositoryOf(at)) !== undefined) return at;
  return undefined;
}
