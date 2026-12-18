import { ApiError } from '@ferretry/kernel/contract';
import { DIFFERENT_REPO_CODE, type ProjectInfo, type ProjectRefusal } from '../../../contract/index.ts';
import { addressKey } from '../../lib/registry.ts';
import { parseGitRemote } from './remote.ts';
import { type ScanDeps, scanRepos } from './scan.ts';

/** `host/owner/name` for a remote the record keeps (`https://host/owner/name`), or the text itself when git names no such address. */
const labelOf = (remote: string): string => {
  const parsed = parseGitRemote(remote);
  return parsed === null ? remote.trim() : `${parsed.host}/${parsed.repo}`;
};

/** The distinct repositories a list of remotes names, by their comparable key, each with the label a person reads. */
const distinct = (remotes: readonly (string | undefined)[]): ReadonlyMap<string, string> =>
  new Map(remotes.flatMap(remote => (remote === undefined ? [] : [[addressKey(remote), labelOf(remote)] as const])));

/**
 * The refusal for a move onto a folder whose repositories are not the project's, or `undefined` when they are the same one. Judged
 * on the remote addresses alone: the project's recorded repositories against the ones found in the new folder. They are the same
 * when ANY remote is shared; a project that recorded no remote has nothing to compare, and a look that did not see the whole folder
 * and found no match cannot say they differ.
 */
const differentRepoRefusal = (
  recorded: readonly (string | undefined)[],
  found: readonly (string | undefined)[],
  complete: boolean,
): ProjectRefusal | undefined => {
  const was = distinct(recorded);
  const now = distinct(found);
  if (was.size === 0 || [...now.keys()].some(key => was.has(key)) || (!complete && now.size === 0)) return undefined;
  const theirs = [...was.values()].join(', ');
  const ours = now.size === 0 ? undefined : [...now.values()].join(', ');
  return {
    code: DIFFERENT_REPO_CODE,
    message:
      ours === undefined
        ? `This folder has no repository with a remote; the project's was ${theirs}. Move anyway?`
        : `This folder's repo is ${ours}; the project's was ${theirs}. Move anyway?`,
  };
};

/**
 * The check a move makes before it writes (Projects design, "Folder moved"): is the folder the person points at the project's own
 * repository, found again in a new place? The folder is looked through exactly as the scan after the move will look
 * through it, bounded the same way. A look the gate refuses is the route's refusal (the person may not read that folder from
 * here); a look that fails for any other reason cannot say the repository differs, so the move goes on, as a person's
 * act behind `filesystem.configure` may.
 */
export const sameRepoVet =
  (scan: ScanDeps, gate: () => Promise<void>, expired: () => boolean) =>
  async (project: ProjectInfo, root: string): Promise<ProjectRefusal | undefined> => {
    const recorded = (project.repos ?? []).map(repo => repo.remote);
    if (recorded.every(remote => remote === undefined)) return undefined;
    try {
      const looked = await scanRepos(root, { ...scan, outsideHome: gate, expired });
      return differentRepoRefusal(
        recorded,
        looked.repos.map(repo => repo.remote),
        !looked.truncated,
      );
    } catch (failure) {
      if (failure instanceof ApiError) throw failure;
      return undefined;
    }
  };
