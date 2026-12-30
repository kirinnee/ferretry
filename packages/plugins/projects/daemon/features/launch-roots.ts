import type { LaunchRootsSource } from '@ferretry/core-ferrets/contract';
import {
  decideFolder,
  isHomeProject,
  type ProjectId,
  type ProjectSettings,
  projectOwningFolder,
  secureBrowserOf,
} from '../../contract/index.ts';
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
  /**
   * The common directory with THREE answers (a repository, truly none, or a throw for "not known") for `projectOfFolder`, whose wrong
   * answer hands out a project's secrets. Unbound, the plain one is used.
   */
  exactCommonDirectoryOf: (folder: string) => Promise<string | undefined> = commonDirectoryOf,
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
  // The one owner of a folder by the ownership rule; a tie or nobody is no answer (a ferret stamped with it reads that project's secrets).
  // A folder only the HOME project covers (below the home folder, in nothing that project names itself: a listed or attached
  // repository, its root) is too broad for a project's secrets and sign-in rules: `homeOnly`, no project.
  projectOfFolder: async folder => {
    // No catch on the home either: with no home known the home project would not be seen as one, and its secrets would go to every
    // folder below it. A throw reaches the start, which stamps nothing and says so.
    const at = await home?.();
    const decided = decideFolder({
      projects: await registry.list(),
      folder,
      // No catch: a git that could not answer is NOT "no repository" (the work tree of one project under the folder of another would be
      // judged by its path); the throw reaches the start, which stamps nothing and says so.
      commonDirectory: await exactCommonDirectoryOf(folder),
      home: at,
    });
    if (decided.project === undefined) return undefined;
    if (isHomeProject(decided.project, at) && (decided.via === 'path' || decided.via === 'none'))
      return { homeOnly: true };
    return decided.project.id;
  },
  // The repository list is asked by project id; the directory is the one registration recorded, never a caller's.
  repository: async (project, commonDirectory) => {
    const found = await registry.find(project as ProjectId);
    return found === undefined ? undefined : launchRepository(found, commonDirectory);
  },
});
