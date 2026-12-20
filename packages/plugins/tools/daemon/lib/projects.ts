import { projectOwningFolder } from '@ferretry/plugin-projects/contract';
import { ToolsRefused, type KnownProject, type ProjectDirectory } from './ports.ts';

const listed = async (directory: ProjectDirectory): Promise<readonly KnownProject[]> => {
  const projects = await directory();
  if (projects === undefined)
    throw new ToolsRefused(503, 'tools are installed per project, and the Projects plugin is off on this machine');
  return projects;
};

/** A project named by its id, its folder or its name (a name two projects share is refused: use the id). */
export async function resolveProject(directory: ProjectDirectory, reference: string): Promise<KnownProject> {
  const projects = await listed(directory);
  const byId = projects.find(project => project.id === reference);
  if (byId !== undefined) return byId;
  const byPath = projects.find(project => project.path === reference);
  if (byPath !== undefined) return byPath;
  const named = projects.filter(project => project.name.toLowerCase() === reference.toLowerCase());
  if (named.length === 1) return named[0] as KnownProject;
  if (named.length > 1)
    throw new ToolsRefused(
      409,
      `${String(named.length)} projects are named ${reference}; name one by its id (fy project ls)`,
    );
  throw new ToolsRefused(404, `no project ${reference}; register it first, or name one of: ${names(projects)}`);
}

const names = (projects: readonly KnownProject[]): string =>
  projects.length === 0 ? '(none registered)' : projects.map(project => project.name).join(', ');

/**
 * The project a work folder belongs to, by the one resolver Projects publishes: the project that holds it (its folder, a repository
 * from elsewhere, or its worktree folder; the deepest wins). Tools reads no Git, so a work tree standing outside every project
 * folder is not matched here.
 */
export async function projectOfFolder(directory: ProjectDirectory, folder: string): Promise<KnownProject | undefined> {
  return projectOwningFolder((await directory()) ?? [], folder, undefined);
}

/** The registered projects, for a caller that needs to name the ones a file belongs to. */
export const knownProjects = async (directory: ProjectDirectory): Promise<readonly KnownProject[]> =>
  (await directory()) ?? [];
