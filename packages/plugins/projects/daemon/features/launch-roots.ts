import path from 'node:path';
import { type LaunchRootsSource, projectGroup } from '@ferretry/core-ferrets/contract';
import { type ProjectId, type ProjectSettings, secureBrowserOf } from '../../contract/index.ts';
import type { ProjectRegistry } from '../lib/registry.ts';
import { projectHoldingFolder } from './archive/start.ts';

/**
 * What Ferrets reads of the registered projects (`launch.roots:projects`): the folders a governed device may start in, the
 * repository a project records, and whether the project holding a folder asks for secure browsing by default
 * (docs/browser-mode.md, "Secure mode"). Ferrets never takes a directory from a caller: it asks by project id or by the
 * folder it already holds.
 */
export const launchRoots = (
  registry: ProjectRegistry,
  settingsOf: (id: ProjectId) => ProjectSettings | undefined,
): LaunchRootsSource => ({
  roots: async () =>
    (await registry.list()).flatMap(project => [project.path, ...(project.extraRepos ?? []).map(extra => extra.path)]),
  // A project's own default applies to a ferret started in any folder it holds, in any spelling the start gave.
  secureBrowser: async folders => {
    const projects = await registry.list();
    return folders.some(folder => {
      const held = projectHoldingFolder(projects, folder);
      return held !== undefined && secureBrowserOf(settingsOf(held.id));
    });
  },
  // The repository list is asked by project id; the directory is the one registration recorded, never a caller's.
  repository: async (project, commonDirectory) => {
    const found = await registry.find(project as ProjectId);
    if (found === undefined) return undefined;
    if (commonDirectory !== undefined && commonDirectory !== found.git?.commonDirectory) {
      const extra = found.extraRepos?.find(extra => path.join(extra.path, '.git') === commonDirectory);
      if (extra !== undefined) return { folder: extra.path, commonDirectory, worktreeGroup: projectGroup(found) };
      const repo = found.repos?.find(repo => path.join(found.path, repo.path, '.git') === commonDirectory);
      return repo === undefined
        ? undefined
        : { folder: path.join(found.path, repo.path), commonDirectory, worktreeGroup: projectGroup(found) };
    }
    return found.git === undefined
      ? undefined
      : { folder: found.path, commonDirectory: found.git.commonDirectory, worktreeGroup: projectGroup(found) };
  },
});
