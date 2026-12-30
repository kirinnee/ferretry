import type { LaunchRootsSource } from '@ferretry/core-ferrets/contract';
import { type ProjectId, type ProjectSettings, projectOwningFolder, secureBrowserOf } from '../../contract/index.ts';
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
  commonDirectoryOf: (folder: string) => Promise<string | undefined>,
  home?: () => Promise<string>,
): LaunchRootsSource => ({
  roots: async () =>
    (await registry.list()).flatMap(project => [project.path, ...(project.extraRepos ?? []).map(extra => extra.path)]),
  // A project's own default applies to a ferret started in any folder it owns, in any spelling the start gave: the one resolver,
  // so a work tree made by hand under a broader project takes the default of the repository's project, as its Git account does.
  secureBrowser: async folders => {
    const projects = await registry.list();
    const at = await home?.().catch(() => undefined);
    for (const folder of folders) {
      const owner = projectOwningFolder(projects, folder, await commonDirectoryOf(folder).catch(() => undefined), at);
      if (owner !== undefined && secureBrowserOf(settingsOf(owner.id))) return true;
    }
    return false;
  },
  // The runtime a project is linked to, found the same way: a ferret started in any folder the project owns follows it.
  runtimeOf: async folders => {
    const projects = await registry.list();
    const at = await home?.().catch(() => undefined);
    for (const folder of folders) {
      const owner = projectOwningFolder(projects, folder, await commonDirectoryOf(folder).catch(() => undefined), at);
      // An archived project starts nothing, so it links nothing: the start is refused for the archive in its own words.
      if (owner === undefined || owner.archivedAt !== undefined) continue;
      const runtime = settingsOf(owner.id)?.defaults?.runtime;
      if (runtime !== undefined) return { project: owner.name, runtime };
    }
    return undefined;
  },
  // The repository list is asked by project id; the directory is the one registration recorded, never a caller's.
  repository: async (project, commonDirectory) => {
    const found = await registry.find(project as ProjectId);
    return found === undefined ? undefined : launchRepository(found, commonDirectory);
  },
});
