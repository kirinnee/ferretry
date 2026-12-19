import { ApiError } from '@ferretry/kernel/contract';
import { join } from 'node:path';
import {
  DIFFERENT_REPO_CODE,
  type ProjectInfo,
  type ProjectRefusal,
  type ProjectRepo,
} from '../../../contract/index.ts';
import { addressKey } from '../../lib/registry.ts';
import { parseGitRemote } from './remote.ts';
import { type ScanDeps, scanRepos } from './scan.ts';

const label = (repo: Pick<ProjectRepo, 'remote' | 'rootCommits'>): string => {
  if (repo.remote === undefined) return repo.rootCommits?.join(', ') ?? 'unknown';
  const parsed = parseGitRemote(repo.remote);
  return parsed === null ? repo.remote.trim() : `${parsed.host}/${parsed.repo}`;
};

const matches = (was: ProjectRepo, now: ProjectRepo): boolean => {
  if (was.remote !== undefined || now.remote !== undefined)
    return was.remote !== undefined && now.remote !== undefined && addressKey(was.remote) === addressKey(now.remote);
  return (
    was.rootCommits !== undefined &&
    now.rootCommits !== undefined &&
    JSON.stringify([...was.rootCommits].sort()) === JSON.stringify([...now.rootCommits].sort())
  );
};

/** Check the effective destination set and every saved path against the snapshot the serial registry update commits. */
export const sameRepoVet =
  (scan: ScanDeps, gate: () => Promise<void>, expired: () => boolean) =>
  async (project: ProjectInfo, root: string, git: ProjectInfo['git']): Promise<ProjectRefusal | undefined> => {
    const recorded = project.repos ?? [];
    const unknown = (): ProjectRefusal => ({
      code: DIFFERENT_REPO_CODE,
      message: "This folder's repository identity could not be verified. Move anyway?",
    });
    try {
      // A root checkout stops the scan below it and becomes the registry's Git attachment. It must be verified too,
      // even when every saved child checkout still matches when inspected on its own.
      const destination = await scanRepos(root, { ...scan, outsideHome: gate, expired });
      if (destination.truncated) return unknown();
      if (git !== undefined && !destination.repos.some(repo => repo.path === '.')) return unknown();
      if (recorded.length === 0)
        return project.git === undefined && destination.repos.length === 0 ? undefined : unknown();
      for (const was of recorded) {
        const looked = await scanRepos(join(root, was.path), { ...scan, outsideHome: gate, expired });
        // Only this exact checkout may inherit this path's account, even when the parent scan groups clones.
        const now = looked.repos.find(repo => repo.path === '.');
        if (looked.truncated) return unknown();
        if (now === undefined || !matches(was, now))
          return {
            code: DIFFERENT_REPO_CODE,
            message:
              now === undefined
                ? `This folder has no verified repository at ${was.path}; the project's was ${label(was)}. Move anyway?`
                : `This folder's repo is ${label(now)}; the project's was ${label(was)}. Move anyway?`,
          };
      }
      for (const now of destination.repos)
        if (!recorded.some(was => was.path === now.path && matches(was, now)))
          return {
            code: DIFFERENT_REPO_CODE,
            message: `This folder adds an unverified repository at ${now.path} (${label(now)}). Move anyway?`,
          };
      return undefined;
    } catch (failure) {
      if (failure instanceof ApiError) throw failure;
      return unknown();
    }
  };
