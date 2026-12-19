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

/** The project a work folder belongs to: the registered project whose folder holds it (the deepest wins), if any. */
export async function projectOfFolder(directory: ProjectDirectory, folder: string): Promise<KnownProject | undefined> {
  const projects = (await directory()) ?? [];
  let best: KnownProject | undefined;
  for (const project of projects) {
    const inside =
      folder === project.path || folder.startsWith(project.path.endsWith('/') ? project.path : `${project.path}/`);
    if (inside && (best === undefined || project.path.length > best.path.length)) best = project;
  }
  return best;
}

/** The registered projects, for a caller that needs to name the ones a file belongs to. */
export const knownProjects = async (directory: ProjectDirectory): Promise<readonly KnownProject[]> =>
  (await directory()) ?? [];
