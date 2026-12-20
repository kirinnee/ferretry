import type { LaunchRootsSource } from '@ferretry/core-ferrets/contract';
import { type ProjectId, type ProjectSettings, projectHoldingFolder, secureBrowserOf } from '../../contract/index.ts';
import type { ProjectRegistry } from '../lib/registry.ts';
import { launchRepository } from './repos/launch-repository.ts';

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
    return found === undefined ? undefined : launchRepository(found, commonDirectory);
  },
});
