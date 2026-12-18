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

/** Check every saved path inside the serial registry update; an unknown Git identity needs the person's confirmation. */
export const sameRepoVet =
  (scan: ScanDeps, gate: () => Promise<void>, expired: () => boolean) =>
  async (project: ProjectInfo, root: string): Promise<ProjectRefusal | undefined> => {
    const recorded = project.repos ?? [];
    if (recorded.length === 0 && project.git === undefined) return undefined;
    const unknown = (): ProjectRefusal => ({
      code: DIFFERENT_REPO_CODE,
      message: "This folder's repository identity could not be verified. Move anyway?",
    });
    if (recorded.length === 0) return unknown();
    try {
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
      return undefined;
    } catch (failure) {
      if (failure instanceof ApiError) throw failure;
      return unknown();
    }
  };
